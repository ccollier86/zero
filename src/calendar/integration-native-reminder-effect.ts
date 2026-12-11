/** Native Calendar source ledger. No scheduling, network work,
 * provider execution, or authority from a request/body/transport receipt. */
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import { jobOccurrenceId } from '../jobs/model';
import { jobSourceScheduleId, normalizeJobSourceIdentity, type JobSourceIdentity } from '../jobs/source-model';
import type { Row } from '../sync/types';
import { CALENDAR_NATIVE_REMINDER_NOTICE_MAX_CANDIDATES, calendarNativeReminderNoticeEffectId } from './integration-native-reminder-notice';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import { effectiveCalendarAppointmentStatus, isCalendarLifecycleTerminal } from './lifecycle-model';
import { CALENDAR_NATIVE_REMINDER_EFFECT_TABLES as t } from './realm-native-reminder-effect-migration';
import type { CalendarAppointmentRow } from './realm-model';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord, calendarScope, calendarValue } from './validation';

const DOMAIN = 'calendar-native-reminder-effect-v1';
const LIMIT_MS = 31 * 86_400_000;
const MAX_DUE_MS = 253_402_300_799_999;
const MAX_INTENTS = 100_000;
const USAGE_KEY = 'nativeReminderEffectIntents';
type Get = (table: string, id: string) => Row | null;

export interface CalendarNativeReminderRuleBinding {
  readonly id: string;
  readonly channel?: 'email';
  readonly version: string;
  readonly epoch: number;
  readonly source: JobSourceIdentity;
  /** Capture may precede the Jobs activation acknowledgement. Then the original
   * registration for this exact epoch must supply the generation at cutoff. */
  readonly sourceGeneration: number | null;
  readonly policyHash: string;
  readonly workflowHash: string;
  readonly dueOffsetMs: number;
  readonly maxLatenessMs: number;
}
export interface CalendarNativeReminderEffectIntent {
  readonly intentId: string;
  readonly scopeId: string;
  readonly ownerId: string;
  readonly sourceEffectId: string;
  readonly appointmentId: string;
  readonly appointmentRevision: number;
  readonly rule: CalendarNativeReminderRuleBinding;
  readonly candidateUserIds: readonly string[];
  readonly dueAtMs: number;
  readonly expiresAtMs: number;
}
export interface CalendarNativeReminderExecution {
  readonly instanceId: string;
  readonly scheduleId: string;
  readonly occurrenceId: string;
  readonly sourceGeneration: number;
  readonly policyHash: string;
  readonly workflowHash: string;
}
interface NativeReminderOwner {
  readonly scopeId: string;
  readonly ownerId: string;
  /** Established physical owner and signed actor command context, not fresh policy. */
  assertCurrent(): void;
}
/** Passed by the eventual fixed trusted actor composition, never decoded from
 * caller input. These guards must prove the signed action and the fixed current
 * rule, exact sealed execution or receipt-only destination evidence respectively.
 * A guard may only check trusted local state/preverified sealed evidence inside SQL. */
export interface CalendarNativeReminderSourceAuthority extends NativeReminderOwner {
  /** Verify the still-current rule and actual canonical mutation on this writer turn, not arbitrary historical backfill. */
  assertCaptureCurrent(intent: CalendarNativeReminderEffectIntent): void;
  /** Verify the current rule and exact sealed Jobs/Torrent execution, including the fixed workflow input. */
  assertExecutionCurrent(intent: CalendarNativeReminderEffectIntent, execution: CalendarNativeReminderExecution): void;
  /** Verify the actual exact destination receipt, including the original target and candidate/notice request digest. */
  assertDestinationEvidence(intent: CalendarNativeReminderEffectIntent, execution: CalendarNativeReminderExecution,
    evidence: CalendarNativeReminderAcceptedFact): void;
}
export type CalendarNativeReminderAcceptedFact = Readonly<{ effectId: string } & (
  | { acceptance: 'native-notice'; notificationId: string }
  | { acceptance: 'email-accepted' | 'email-rejected' | 'email-partial' | 'email-suppressed'; notificationId: null }
  | { acceptance: 'empty-audience'; notificationId: null })>;
type Admission = Readonly<{ nonce: string; admittedAtMs: number; execution: CalendarNativeReminderExecution }>;
export type CalendarNativeReminderEffectView = Readonly<{ intent: CalendarNativeReminderEffectIntent } & (
  | { state: 'awaiting-execution' }
  | { state: 'outcome-unknown'; admission: Admission }
  | { state: 'accepted'; admission: Admission; receipt: CalendarNativeReminderAcceptedFact; acceptedAtMs: number })>;

function invalid(): never { throw new CalendarError('CALENDAR_INPUT_INVALID'); }
function conflict(): never { throw new CalendarError('CALENDAR_INTENT_CONFLICT'); }
function inconsistent(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function stale(): never { throw new CalendarError('CALENDAR_POLICY_STALE'); }
function clock(value: unknown = calendarNow()): number { return calendarInteger(value, 0, 8_640_000_000_000_000); }
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return invalid();
  return value;
}
function exact(value: unknown, fields: readonly string[]) {
  const row = calendarRecord(value, fields);
  if (Object.keys(row).length !== fields.length) return invalid();
  return row;
}
function synchronous(check: () => unknown): void {
  if (invokeSynchronousAuthCallback(check, { component: 'calendar', invariant: 'native-reminder-source-authority-is-synchronous',
    message: 'Calendar native reminder source authority must not yield.' }) !== undefined) throw new CalendarError('CALENDAR_CONFIG_INVALID');
}
function owner(get: Get, authority: NativeReminderOwner) {
  synchronous(() => authority.assertCurrent());
  if (get(t.marker, 'application')?.version !== 32) throw new CalendarError('CALENDAR_NOT_READY');
  const scopeId = calendarScope(authority.scopeId), ownerId = calendarKey(authority.ownerId), local = get('_calendar_owner', 'application');
  if (local?.scope_id !== scopeId || local.owner_id !== ownerId) throw new CalendarError('CALENDAR_FORBIDDEN');
  return { scopeId, ownerId };
}
function sourceRule(value: unknown, scopeId: string, ownerId: string): CalendarNativeReminderRuleBinding {
  const r = calendarRecord(value, ['id', 'version', 'epoch', 'source', 'sourceGeneration', 'policyHash', 'workflowHash', 'dueOffsetMs', 'maxLatenessMs', 'channel']);
  if (Object.hasOwn(r, 'channel') && r.channel !== 'email') return invalid();
  let source: JobSourceIdentity;
  try { source = normalizeJobSourceIdentity(r.source); } catch { return invalid(); }
  if (source.scopeId !== scopeId || source.ownerId !== ownerId || source.databaseId !== 'calendar:' + calendarHash(scopeId)) {
    throw new CalendarError('CALENDAR_FORBIDDEN');
  }
  return Object.freeze({ id: calendarKey(r.id, 64), version: calendarKey(r.version, 64), epoch: calendarInteger(r.epoch, 1), source,
    ...(r.channel === 'email' ? { channel: 'email' as const } : {}),
    sourceGeneration: r.sourceGeneration === null ? null : calendarInteger(r.sourceGeneration, 1), policyHash: digest(r.policyHash), workflowHash: digest(r.workflowHash),
    dueOffsetMs: calendarInteger(r.dueOffsetMs, -LIMIT_MS, 0), maxLatenessMs: calendarInteger(r.maxLatenessMs, 0, LIMIT_MS) });
}
function candidates(value: unknown): readonly string[] {
  const list = calendarValue(value);
  if (!Array.isArray(list) || list.length > CALENDAR_NATIVE_REMINDER_NOTICE_MAX_CANDIDATES) return invalid();
  const ids = list.map(id => calendarKey(id, 200));
  if (new Set(ids).size !== ids.length) return invalid();
  return Object.freeze(ids.sort());
}
function intentAddress(scopeId: string, ownerId: string, sourceEffectId: string, ruleId: string) {
  // Rule/epoch changes never create a new effect for the same accepted source
  // mutation and semantic rule ID; the old intent either matches or conflicts.
  return calendarHash([DOMAIN, scopeId, ownerId, sourceEffectId, ruleId]);
}
export function calendarNativeReminderJobsCreateKey(intentId: string): string { return 'cal-reminder-create:' + digest(intentId); }
function retainedIntent(row: Row, scopeId: string, ownerId: string): CalendarNativeReminderEffectIntent {
  if (row.scope_id !== scopeId || row.owner_id !== ownerId) throw new CalendarError('CALENDAR_NOT_FOUND');
  const r = exact(JSON.parse(String(row.intent_json)), ['intentId', 'scopeId', 'ownerId', 'sourceEffectId', 'appointmentId',
    'appointmentRevision', 'rule', 'candidateUserIds', 'dueAtMs', 'expiresAtMs']);
  const rule = sourceRule(r.rule, scopeId, ownerId), sourceEffectId = calendarKey(r.sourceEffectId), appointmentId = calendarKey(r.appointmentId),
    appointmentRevision = calendarInteger(r.appointmentRevision, 1), dueAtMs = calendarInteger(r.dueAtMs, 0, MAX_DUE_MS), expiresAtMs = clock(r.expiresAtMs),
    intentId = intentAddress(scopeId, ownerId, sourceEffectId, rule.id);
  const intent = Object.freeze({ intentId, scopeId, ownerId, sourceEffectId, appointmentId, appointmentRevision,
    rule, candidateUserIds: candidates(r.candidateUserIds), dueAtMs, expiresAtMs });
  if (row.id !== intentId || row.source_effect_id !== sourceEffectId || row.appointment_id !== appointmentId || row.appointment_revision !== appointmentRevision
    || row.rule_id !== rule.id || row.due_ms !== dueAtMs || row.expires_ms !== expiresAtMs || expiresAtMs !== dueAtMs + rule.maxLatenessMs
    || row.digest !== calendarHash(intent) || row.intent_json !== calendarJson(intent)) return inconsistent();
  return intent;
}
function requireIntent(get: Get, scopeId: string, ownerId: string, value: unknown) {
  const row = get(t.intents, digest(value));
  if (!row) throw new CalendarError('CALENDAR_NOT_FOUND');
  return retainedIntent(row, scopeId, ownerId);
}
function executionBinding(input: unknown, intent: CalendarNativeReminderEffectIntent): CalendarNativeReminderExecution {
  const r = exact(input, ['instanceId', 'scheduleId', 'occurrenceId', 'sourceGeneration', 'policyHash', 'workflowHash']);
  const scheduleId = jobSourceScheduleId(intent.rule.source, calendarNativeReminderJobsCreateKey(intent.intentId));
  const occurrenceId = jobOccurrenceId(scheduleId, 1, intent.dueAtMs);
  if (r.scheduleId !== scheduleId || r.occurrenceId !== occurrenceId || (intent.rule.sourceGeneration !== null && r.sourceGeneration !== intent.rule.sourceGeneration)
    || r.policyHash !== intent.rule.policyHash || r.workflowHash !== intent.rule.workflowHash) return conflict();
  return Object.freeze({ instanceId: calendarKey(r.instanceId), scheduleId, occurrenceId, sourceGeneration: calendarInteger(r.sourceGeneration, 1),
    policyHash: intent.rule.policyHash, workflowHash: intent.rule.workflowHash });
}
export function calendarReminderEmailEffectId(intent: CalendarNativeReminderEffectIntent): string {
  return 'zero.calendar.reminder.email.v1:' + calendarHash([intent.scopeId, intent.ownerId, intent.intentId]);
}
function acceptedFact(effectId: unknown, acceptance: unknown, notificationId: unknown,
  intent: CalendarNativeReminderEffectIntent): CalendarNativeReminderAcceptedFact {
  if (intent.rule.channel === 'email') {
    const expected = calendarReminderEmailEffectId(intent);
    if (effectId !== expected || notificationId !== null) return conflict();
    if (acceptance !== 'email-accepted' && acceptance !== 'email-rejected' && acceptance !== 'email-partial'
      && acceptance !== 'email-suppressed' && acceptance !== 'empty-audience') return invalid();
    return Object.freeze({ effectId: expected, acceptance, notificationId });
  }
  const expected = calendarNativeReminderNoticeEffectId(intent.scopeId, intent.ownerId, intent.intentId);
  if (effectId !== expected) return conflict();
  if (acceptance === 'empty-audience' && notificationId === null) return Object.freeze({ effectId: expected, acceptance, notificationId });
  if (acceptance !== 'native-notice' || typeof notificationId !== 'string'
    || !/^n_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(notificationId)) return invalid();
  return Object.freeze({ effectId: expected, acceptance, notificationId });
}
function selectedView(get: Get, intent: CalendarNativeReminderEffectIntent): CalendarNativeReminderEffectView {
  const row = get(t.admissions, intent.intentId), accepted = get(t.accepted, intent.intentId);
  if (!row) {
    if (accepted) return inconsistent();
    return Object.freeze({ state: 'awaiting-execution', intent });
  }
  const execution = executionBinding(JSON.parse(String(row.execution_json)), intent), admittedAtMs = clock(row.admitted_ms);
  if (row.scope_id !== intent.scopeId || row.owner_id !== intent.ownerId || row.execution_json !== calendarJson(execution)
    || admittedAtMs < intent.dueAtMs || admittedAtMs > intent.expiresAtMs) return inconsistent();
  const admission = Object.freeze({ nonce: calendarKey(row.nonce), admittedAtMs, execution });
  // An admission is already potentially sent, even if the process died before
  // the first destination call or before reporting an unknown result.
  if (!accepted) return Object.freeze({ state: 'outcome-unknown', intent, admission });
  if (accepted.scope_id !== intent.scopeId || accepted.owner_id !== intent.ownerId || accepted.nonce !== admission.nonce) return inconsistent();
  const receipt = acceptedFact(accepted.effect_id, accepted.acceptance, accepted.notification_id, intent);
  return Object.freeze({ state: 'accepted', intent, admission, receipt, acceptedAtMs: clock(accepted.accepted_ms) });
}
function currentAppointment(context: DatabaseWriteCommandContext, intent: Pick<CalendarNativeReminderEffectIntent, 'appointmentId' | 'appointmentRevision' | 'scopeId'>) {
  const row = context.db.get('calendar_appointments', intent.appointmentId) as CalendarAppointmentRow | null;
  if (!row || row.scope_id !== intent.scopeId || row.revision !== intent.appointmentRevision
    || isCalendarLifecycleTerminal(effectiveCalendarAppointmentStatus(context, row))) return stale();
  return row;
}

/** Canonical appointment mutation hook only, after its real source effect seal. */
export function captureCalendarNativeReminderEffectOnWriter(context: DatabaseWriteCommandContext, authority: NativeReminderOwner & Pick<CalendarNativeReminderSourceAuthority, 'assertCaptureCurrent'>,
  input: unknown): CalendarNativeReminderEffectIntent {
  const db = context.db, get: Get = (table, id) => db.get(table, id), { scopeId, ownerId } = owner(get, authority);
  const r = exact(input, ['sourceEffectId', 'appointmentId', 'appointmentRevision', 'rule', 'candidateUserIds']);
  const sourceEffectId = calendarKey(r.sourceEffectId), appointmentId = calendarKey(r.appointmentId), appointmentRevision = calendarInteger(r.appointmentRevision, 1),
    rule = sourceRule(r.rule, scopeId, ownerId), candidateUserIds = candidates(r.candidateUserIds), intentId = intentAddress(scopeId, ownerId, sourceEffectId, rule.id);
  const prior = get(t.intents, intentId);
  if (prior) {
    const retained = retainedIntent(prior, scopeId, ownerId);
    if (retained.appointmentId !== appointmentId || retained.appointmentRevision !== appointmentRevision
      || calendarHash(retained.rule) !== calendarHash(rule) || calendarHash(retained.candidateUserIds) !== calendarHash(candidateUserIds)) return conflict();
    return retained;
  }
  const effect = get('_calendar_effect_intents', sourceEffectId);
  if (effect?.scope_id !== scopeId || effect.target_kind !== 'appointment' || effect.target_id !== appointmentId || effect.revision !== appointmentRevision) return conflict();
  const appointment = currentAppointment(context, { appointmentId, appointmentRevision, scopeId });
  const dueAtMs = calendarInteger(appointment.start_ms + rule.dueOffsetMs, 0, MAX_DUE_MS), expiresAtMs = clock(dueAtMs + rule.maxLatenessMs);
  const intent = Object.freeze({ intentId, scopeId, ownerId, sourceEffectId, appointmentId, appointmentRevision, rule, candidateUserIds, dueAtMs, expiresAtMs });
  synchronous(() => authority.assertCaptureCurrent(intent));
  owner(get, authority); currentAppointment(context, intent);
  const usage = get('_calendar_usage', USAGE_KEY), count = usage ? calendarInteger(usage.count) : 0;
  if (count >= MAX_INTENTS) throw new CalendarError('CALENDAR_CAPACITY');
  if (usage) db.update('_calendar_usage', USAGE_KEY, { count: count + 1 });
  else db.createStrict('_calendar_usage', { id: USAGE_KEY, count: 1 });
  if (!db.createStrict(t.intents, { id: intentId, scope_id: scopeId, owner_id: ownerId, source_effect_id: sourceEffectId, appointment_id: appointmentId,
    appointment_revision: appointmentRevision, rule_id: rule.id, intent_json: calendarJson(intent), digest: calendarHash(intent),
    due_ms: dueAtMs, expires_ms: expiresAtMs, captured_ms: clock() })) return inconsistent();
  return intent;
}

/** Fresh source-local effect cutoff. Even an `inserted` handler result is NOT
 * a dispatch permit from a replayed transport receipt or an uncertain commit. */
export function admitCalendarNativeReminderEffectOnWriter(context: DatabaseWriteCommandContext, authority: NativeReminderOwner & Pick<CalendarNativeReminderSourceAuthority, 'assertExecutionCurrent'>,
  input: unknown): Readonly<{ transition: 'inserted' | 'retained'; view: CalendarNativeReminderEffectView }> {
  const db = context.db, get: Get = (table, id) => db.get(table, id), { scopeId, ownerId } = owner(get, authority);
  const r = exact(input, ['intentId', 'nonce', 'execution']), intent = requireIntent(get, scopeId, ownerId, r.intentId);
  const nonce = calendarKey(r.nonce), execution = executionBinding(r.execution, intent), before = selectedView(get, intent);
  if (before.state !== 'awaiting-execution') return Object.freeze({ transition: 'retained', view: before });
  currentAppointment(context, intent);
  const now = clock();
  if (now < intent.dueAtMs || now > intent.expiresAtMs) return stale();
  synchronous(() => authority.assertExecutionCurrent(intent, execution));
  owner(get, authority); currentAppointment(context, intent);
  const admitted = clock();
  if (admitted < intent.dueAtMs || admitted > intent.expiresAtMs) return stale();
  if (!db.createStrict(t.admissions, { id: intent.intentId, scope_id: scopeId, owner_id: ownerId,
    nonce, execution_json: calendarJson(execution), admitted_ms: admitted })) return inconsistent();
  return Object.freeze({ transition: 'inserted', view: selectedView(get, intent) });
}

/** Retained positive evidence only. Missing/unknown can never settle or reopen
 * an effect. No new provider call or fresh policy permission is implied. */
export function settleCalendarNativeReminderEffectOnWriter(context: DatabaseWriteCommandContext, authority: NativeReminderOwner & Pick<CalendarNativeReminderSourceAuthority, 'assertDestinationEvidence'>,
  input: unknown): CalendarNativeReminderEffectView {
  const db = context.db, get: Get = (table, id) => db.get(table, id), { scopeId, ownerId } = owner(get, authority);
  const r = exact(input, ['intentId', 'nonce', 'instanceId', 'receipt']), intent = requireIntent(get, scopeId, ownerId, r.intentId), before = selectedView(get, intent);
  if (before.state === 'awaiting-execution') return conflict();
  if (before.admission.nonce !== calendarKey(r.nonce) || before.admission.execution.instanceId !== calendarKey(r.instanceId)) return conflict();
  const receipt = exact(r.receipt, ['effectId', 'acceptance', 'notificationId']);
  const fact = acceptedFact(receipt.effectId, receipt.acceptance, receipt.notificationId, intent);
  if (before.state === 'accepted') {
    if (calendarHash(before.receipt) !== calendarHash(fact)) return conflict();
    return before;
  }
  synchronous(() => authority.assertDestinationEvidence(intent, before.admission.execution, fact));
  owner(get, authority);
  if (!db.createStrict(t.accepted, { id: intent.intentId, scope_id: scopeId, owner_id: ownerId, nonce: before.admission.nonce,
    effect_id: fact.effectId, acceptance: fact.acceptance, notification_id: fact.notificationId, accepted_ms: clock() })) return inconsistent();
  return selectedView(get, intent);
}

/** Owner-internal exact retained read suitable for reconciliation. Includes
 * the private frozen candidates and nonce; do not project it to managers or clients. */
export function readCalendarNativeReminderEffect(context: DatabaseReadQueryContext, authority: NativeReminderOwner,
  intentId: string): CalendarNativeReminderEffectView | null {
  const get: Get = (table, id) => context.database.query<Row>(`SELECT * FROM main.${table} WHERE id=? LIMIT 1`).get(id);
  const { scopeId, ownerId } = owner(get, authority), row = get(t.intents, digest(intentId));
  if (!row || row.scope_id !== scopeId || row.owner_id !== ownerId) return null;
  return selectedView(get, retainedIntent(row, scopeId, ownerId));
}
