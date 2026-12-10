/** 029 storage. Only a fixed signed parent may attest the upstream barriers. */
import { types as utilTypes } from 'node:util';
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import { jobOccurrenceId } from '../jobs/model';
import { jobSourceScheduleId } from '../jobs/source-model';
import type { Row } from '../sync/types';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import type { CalendarOwnerRecord } from './owner-schema';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_RECOVERY_TABLES as recovery } from './realm-series-horizon-recovery-migration';
import { CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES as t } from './realm-series-horizon-settlement-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { calendarSeriesHorizonEnrollmentRunId, normalizeCalendarSeriesHorizonRegistration,
  type CalendarSeriesHorizonEnrollment } from './series-horizon-enrollment-store';
import { CALENDAR_SERIES_HORIZON_MAX_SLICES as SLICES, calendarSeriesHorizonCreateKey, calendarSeriesHorizonSourceIdentity,
  type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import type { CalendarSeriesHorizonStopQueueItem } from './series-horizon-stop-queue';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, CALENDAR_SERIES_HORIZON_STOP_RECOVERY_QUERY } from './series-native-transport';
import { calendarHash, calendarInteger, calendarKey, calendarRecord } from './validation';
import { CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY, CALENDAR_SERIES_HORIZON_REDRIVE_STATE_TABLE as redriveState,
  calendarSeriesHorizonAttemptOrdinal } from './series-horizon-attempt-lineage';

type LocalSettlement = 'not-started' | 'aborted';
type SliceBase = Readonly<{ slice: number; createKey: string }>;
type CancelledSlice = SliceBase & Readonly<{ scheduleId: string; cancelKey: string; occurrenceId: string }>;
export type CalendarSeriesHorizonStopSliceFact =
  | (SliceBase & Readonly<{ kind: 'create-missing' }>)
  | (CancelledSlice & Readonly<{ kind: 'cancelled-no-start' }>)
  | (CancelledSlice & Readonly<{ kind: 'cancelled-settled'; instanceId: string }>);
export interface CalendarSeriesHorizonStopSettlementEvidence {
  readonly seriesId: string;
  readonly runId: string;
  readonly receiptId: string;
  readonly calendar: LocalSettlement;
  readonly slices: readonly CalendarSeriesHorizonStopSliceFact[];
}
interface Counts {
  readonly createMissing: number;
  readonly cancelledNoStart: number;
  readonly cancelledSettled: number;
}
export interface CalendarSeriesHorizonStopSettlement {
  readonly seriesId: string;
  readonly runId: string;
  readonly receiptId: string;
  readonly calendar: LocalSettlement;
  readonly certificateDigest: string;
  readonly acceptedAtMs: number;
  readonly counts: Counts;
  readonly physicalSettlement: 'settled';
  readonly retry: 'not-approved';
}

type Get = (table: string, id: string) => Row | null;
const MAX_TIME = 8_640_000_000_000_000;
const PROOF_DOMAIN = 'calendar-series-horizon-stop-settlement-v1';
function invalid(): never { throw new CalendarError('CALENDAR_INPUT_INVALID'); }
function inconsistent(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function unsettled(): never { throw new CalendarError('CALENDAR_REVISION_CONFLICT'); }
function conflict(): never { throw new CalendarError('CALENDAR_INTENT_CONFLICT'); }
function time(value: unknown): number { return calendarInteger(value, 0, MAX_TIME); }
function hex(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return invalid();
  return value;
}
function checkLocal(value: unknown): LocalSettlement {
  if (value !== 'not-started' && value !== 'aborted') return invalid();
  return value;
}
function exact(value: unknown, keys: readonly string[]) {
  const row = calendarRecord(value, keys);
  if (Object.keys(row).length !== keys.length) return invalid();
  return row;
}
function address(value: unknown, type: 'job' | 'occ'): string {
  if (typeof value !== 'string' || value.length !== 68 || !value.startsWith(type + '_')) return invalid();
  hex(value.slice(4));
  return value;
}
function requireOwner(get: Get, owner: CalendarOwnerRecord): string {
  if (get(t.state, 'application')?.version !== 29 || get(recovery.state, 'application')?.version !== 28
    || get(cutoff.state, 'application')?.version !== 27) throw new CalendarError('CALENDAR_NOT_READY');
  const row = get('_calendar_owner', 'application');
  if (owner.established !== 1 || owner.id !== 'calendar:' + calendarHash(owner.scope_id)
    || row?.scope_id !== owner.scope_id || row.owner_id !== owner.owner_id) throw new CalendarError('CALENDAR_FORBIDDEN');
  return calendarHash([PROOF_DOMAIN, 'owner', owner.id, owner.owner_id, owner.scope_id, owner.root_hash, owner.realm_fingerprint]);
}
export function calendarSeriesHorizonStopCancelKey(receiptId: string, runId: string, slice: number): string {
  return calendarHash(['calendar-operator-stop-jobs-v1', hex(receiptId), hex(runId), calendarInteger(slice, 0, SLICES - 1)]);
}

function orderedEvidence(value: unknown): CalendarSeriesHorizonStopSettlementEvidence {
  const r = exact(value, ['seriesId', 'runId', 'receiptId', 'calendar', 'slices']);
  const list = r.slices;
  if (!Array.isArray(list) || utilTypes.isProxy(list) || Object.getPrototypeOf(list) !== Array.prototype
    || list.length !== SLICES || Reflect.ownKeys(list).length !== SLICES + 1) return invalid();
  const slices: CalendarSeriesHorizonStopSliceFact[] = [], instances = new Set<string>();
  const baseKeys = ['slice', 'kind', 'createKey'], cancelledKeys = [...baseKeys, 'scheduleId', 'cancelKey', 'occurrenceId'];
  for (let slice = 0; slice < SLICES; slice++) {
    const desc = Object.getOwnPropertyDescriptor(list, String(slice));
    if (!desc?.enumerable || !('value' in desc)) return invalid();
    const kind = calendarRecord(desc.value).kind;
    if (kind !== 'create-missing' && kind !== 'cancelled-no-start' && kind !== 'cancelled-settled') return invalid();
    const fact = exact(desc.value, kind === 'create-missing' ? baseKeys : kind === 'cancelled-no-start' ? cancelledKeys : [...cancelledKeys, 'instanceId']);
    if (fact.slice !== slice || Object.is(fact.slice, -0)) return invalid();
    const createKey = hex(fact.createKey);
    if (kind === 'create-missing') { slices.push({ kind, slice, createKey }); continue; }
    const cancelled = { slice, createKey, scheduleId: address(fact.scheduleId, 'job'), cancelKey: hex(fact.cancelKey),
      occurrenceId: address(fact.occurrenceId, 'occ') };
    if (kind === 'cancelled-no-start') { slices.push({ kind, ...cancelled }); continue; }
    // Torrent vends random UUIDs. The calling parent must bind the UUID to
    // the exact sealed occurrence and prove its physical barrier before signing.
    const instanceId = fact.instanceId;
    if (typeof instanceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(instanceId)
      || instances.has(instanceId)) return invalid();
    instances.add(instanceId);
    slices.push({ kind, ...cancelled, instanceId });
  }
  return { seriesId: calendarKey(r.seriesId), runId: hex(r.runId), receiptId: hex(r.receiptId), calendar: checkLocal(r.calendar), slices };
}

function verifyUpstreamAddresses(owner: CalendarOwnerRecord, retained: CalendarSeriesHorizonEnrollment,
  evidence: CalendarSeriesHorizonStopSettlementEvidence): Counts {
  const source = calendarSeriesHorizonSourceIdentity(owner);
  let createMissing = 0, cancelledNoStart = 0, cancelledSettled = 0;
  for (const fact of evidence.slices) {
    const input = { ...retained.input, slice: fact.slice };
    const createKey = calendarSeriesHorizonCreateKey(input);
    if (fact.createKey !== createKey) return conflict();
    if (fact.kind === 'create-missing') {
      if (fact.slice === 0 && retained.state === 'scheduled') return conflict();
      createMissing++;
      continue;
    }
    const scheduleId = jobSourceScheduleId(source, createKey);
    if (fact.scheduleId !== scheduleId || fact.occurrenceId !== jobOccurrenceId(scheduleId, 1, input.dueAtMs)
      || fact.cancelKey !== calendarSeriesHorizonStopCancelKey(evidence.receiptId, evidence.runId, fact.slice)
      || fact.slice === 0 && retained.state === 'scheduled' && retained.scheduleId !== scheduleId) return conflict();
    if (fact.kind === 'cancelled-no-start') cancelledNoStart++;
    else cancelledSettled++;
  }
  return { createMissing, cancelledNoStart, cancelledSettled };
}

function proveLocalSettlement(context: DatabaseWriteCommandContext, owner: CalendarOwnerRecord, input: CalendarSeriesHorizonJobInput,
  receipt: Row, series: Row, calendar: LocalSettlement): void {
  const { seriesId, window } = input, runId = window.runId;
  const found = calendarRecord(context.query('calendar.series.run', { ownerId: owner.owner_id, scopeId: owner.scope_id, seriesId, runId }));
  // The selected query proves canonical hidden work. A second, exact PK
  // lookup prevents a run in a mismatched scope/series or a lone state row
  // from appearing locally absent, even if the scoped native query found nothing.
  const run = context.db.get(native.runs, runId), state = context.db.get(native.runState, runId);
  if (calendar === 'not-started') {
    if (found.status !== 'unknown' || run || state || receipt.run_revision !== null) return unsettled();
    return;
  }
  if (found.status !== 'known' || found.cleanupPending !== false || calendarRecord(found.state).state !== 'aborted'
    || !run || !state || state.state !== 'aborted' || state.publication_id !== null || receipt.run_revision === null
    || calendarInteger(state.revision, 1) <= calendarInteger(receipt.run_revision, 1)
    || run.id !== runId || run.scope_id !== owner.scope_id || state.scope_id !== owner.scope_id
    || run.series_id !== seriesId || run.owner_id !== owner.owner_id || run.source_id !== series.source_id
    || run.realm_fingerprint !== owner.realm_fingerprint || run.root_hash !== owner.root_hash
    || run.kind !== 'horizon' || run.source_preparation_id !== null || run.source_publication_id !== window.sourcePublicationId
    || run.base_source_publication_id !== window.sourcePublicationId || run.window_from_ms !== window.windowFromMs
    || run.window_until_ms !== window.windowUntilMs || run.nominal_from !== window.nominalFrom || run.nominal_until !== window.nominalUntil
    || run.expires_ms !== input.expiresAtMs || run.initial_progress_digest !== input.frontier.progressDigest) return unsettled();
}

function view(row: Row): CalendarSeriesHorizonStopSettlement {
  const counts = Object.freeze({ createMissing: calendarInteger(row.create_missing, 0, SLICES),
    cancelledNoStart: calendarInteger(row.cancelled_no_start, 0, SLICES), cancelledSettled: calendarInteger(row.cancelled_settled, 0, SLICES) });
  if (counts.createMissing + counts.cancelledNoStart + counts.cancelledSettled !== SLICES) return inconsistent();
  return Object.freeze({ seriesId: calendarKey(row.series_id), runId: hex(row.id), receiptId: hex(row.receipt_id), calendar: checkLocal(row.calendar_state),
    certificateDigest: hex(row.certificate_digest), acceptedAtMs: time(row.accepted_ms), counts, physicalSettlement: 'settled', retry: 'not-approved' });
}

/** Owner-scoped as well as keyed by the one original run; no scan or raw evidence. */
export function readCalendarSeriesHorizonStopSettlement(context: DatabaseReadQueryContext, owner: CalendarOwnerRecord,
  request: unknown): CalendarSeriesHorizonStopSettlement | null {
  const db = context.database, get: Get = (table, id) => db.query<Row>(`SELECT * FROM main.${table} WHERE id=? LIMIT 1`).get(id);
  const ownerDigest = requireOwner(get, owner), r = exact(request, ['seriesId', 'runId']);
  const row = db.query<Row>(`SELECT * FROM main.${t.certificates}
    WHERE id=? AND scope_id=? AND series_id=? AND owner_id=? AND owner_digest=? LIMIT 1`)
    .get(hex(r.runId), owner.scope_id, calendarKey(r.seriesId), owner.owner_id, ownerDigest);
  return row ? view(row) : null;
}

/** Called only after signed-parent verification in the tracked writer transaction.
 * Never waits for upstream systems and never changes the cutoff or recovery row. */
export function certifyCalendarSeriesHorizonStopSettlementOnWriter(context: DatabaseWriteCommandContext, owner: CalendarOwnerRecord,
  payload: unknown): CalendarSeriesHorizonStopSettlement {
  const db = context.db, get: Get = (table, id) => db.get(table, id), ownerDigest = requireOwner(get, owner);
  const evidence = orderedEvidence(payload), { seriesId, runId, receiptId, calendar } = evidence;
  const stop = get(cutoff.stops, runId);
  if (!stop || stop.scope_id !== owner.scope_id || stop.series_id !== seriesId) throw new CalendarError('CALENDAR_NOT_FOUND');
  if (stop.receipt_id !== receiptId) return conflict();
  const receipt = get(cutoff.requests, receiptId), series = get('calendar_series', seriesId);
  if (!series || series.scope_id !== owner.scope_id || series.owner_id !== owner.owner_id
    || !receipt || receipt.scope_id !== owner.scope_id || receipt.owner_id !== owner.owner_id || receipt.series_id !== seriesId || receipt.run_id !== runId) return inconsistent();
  const retained = context.query(CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, {
    owner: { ...owner }, request: { kind: 'intent', runId },
  }) as unknown as CalendarSeriesHorizonEnrollment | null;
  const queue = context.query(CALENDAR_SERIES_HORIZON_STOP_RECOVERY_QUERY, {
    owner: { ...owner }, request: { kind: 'item', runId },
  }) as unknown as CalendarSeriesHorizonStopQueueItem | null;
  if (!retained || retained.input.window.runId !== runId || retained.input.seriesId !== seriesId || retained.input.slice !== 0
    || retained.cutoff?.receiptId !== receiptId || retained.cutoff.acceptedAtMs !== receipt.accepted_ms
    || !queue || queue.runId !== runId || queue.seriesId !== seriesId || queue.receiptId !== receiptId) return inconsistent();
  const frontier = { seriesId, ...retained.input.frontier };
  calendarSeriesHorizonAttemptOrdinal(owner, frontier, runId, calendarSeriesHorizonEnrollmentRunId(owner, frontier), () =>
    db.hasTable(redriveState)
      ? context.query(CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY, { owner: { ...owner }, runId }) as Row | null : null);
  if ((queue.calendar === 'not-started' || queue.calendar === 'aborted') && queue.calendar !== calendar
    || queue.calendar === 'cleanup-pending' && calendar !== 'aborted') return unsettled();
  const registration = normalizeCalendarSeriesHorizonRegistration(retained.registration, owner);
  const counts = verifyUpstreamAddresses(owner, retained, evidence), inputDigest = calendarHash(retained.input);
  const certificateDigest = calendarHash([PROOF_DOMAIN, ownerDigest, registration.id, registration.generation, registration.policyHash, inputDigest, evidence]);
  const prior = get(t.certificates, runId);
  if (prior) {
    if (prior.scope_id !== owner.scope_id || prior.owner_id !== owner.owner_id || prior.owner_digest !== ownerDigest
      || prior.series_id !== seriesId || prior.receipt_id !== receiptId || prior.source_id !== registration.id
      || prior.policy_generation !== registration.generation || prior.policy_hash !== registration.policyHash || prior.input_digest !== inputDigest) return inconsistent();
    if (prior.certificate_digest !== certificateDigest) return conflict();
    return view(prior);
  }
  proveLocalSettlement(context, owner, retained.input, receipt, series, calendar);
  const row: Row = { id: runId, scope_id: owner.scope_id, owner_id: owner.owner_id, owner_digest: ownerDigest, series_id: seriesId, receipt_id: receiptId,
    queue_revision: queue.revision, source_id: registration.id, policy_generation: registration.generation,
    policy_hash: registration.policyHash, input_digest: inputDigest, calendar_state: calendar, certificate_digest: certificateDigest,
    accepted_ms: time(calendarNow()), create_missing: counts.createMissing, cancelled_no_start: counts.cancelledNoStart, cancelled_settled: counts.cancelledSettled };
  if (!db.createStrict(t.certificates, row)) return inconsistent();
  return view(row);
}
