/** Fixed-026 private source storage. No Jobs wait or timezone work runs in a
 * Calendar read/write transaction. Due positions are not coverage proofs. */
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import { jobSourceId, jobSourceScheduleId, type JobSourceRegistration } from '../jobs/source-model';
import type { Row } from '../sync/types';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import type { CalendarOwnerRecord } from './owner-schema';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as t } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoffTables } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarSeriesHorizonCreateKey, calendarSeriesHorizonSourceIdentity, normalizeCalendarSeriesHorizonJobInput,
  type CalendarSeriesHorizonFrontier, type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord } from './validation';
import { CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_TABLE as redriveReceipt, CALENDAR_SERIES_HORIZON_REDRIVE_STATE_TABLE as redriveState,
  calendarSeriesHorizonAttemptOrdinal } from './series-horizon-attempt-lineage';
import type { CalendarSeriesHorizonStopSettlement, CalendarSeriesHorizonStopSettlementEvidence } from './series-horizon-stop-settlement-store';

export const CALENDAR_SERIES_HORIZON_ENROLLMENT_LIMIT = 16;
const MAX_TIME = 8_640_000_000_000_000;
const DAY_MS = 86_400_000;
const REVIEW = ['expired', 'stale-policy', 'jobs-admission', 'stale-frontier', 'time-rules-unavailable', 'ineligible', 'operator-stop', 'superseded'] as const;
export type CalendarSeriesHorizonReviewCode = typeof REVIEW[number];
export interface CalendarSeriesHorizonDueCandidate extends CalendarSeriesHorizonFrontier {
  readonly seriesId: string;
  readonly sourcePublicationId: string;
  readonly windowUntilMs: number;
  readonly nominalUntil: string;
}
type DuePosition = Pick<CalendarSeriesHorizonDueCandidate, 'seriesId' | 'headId' | 'headRevision' | 'progressDigest' | 'windowUntilMs'>;
export type CalendarSeriesHorizonDueItem = CalendarSeriesHorizonDueCandidate | Readonly<DuePosition & { reviewOnly: true }>;
export interface CalendarSeriesHorizonFrontierReview {
  readonly seriesId: string;
  readonly headId: string;
  readonly headRevision: number;
  /** Exclusive civil endpoint, not a local-time or coverage interpretation. */
  readonly nominalThrough: string | null;
  /** Published native window endpoint, not a UTC availability certificate. */
  readonly windowUntilMs: number;
  readonly state: 'open' | 'enrolled' | 'exhausted' | 'review';
  readonly reviewCode: CalendarSeriesHorizonReviewCode | null;
  readonly runId: string | null;
}
export interface CalendarSeriesHorizonEnrollment {
  readonly input: CalendarSeriesHorizonJobInput;
  readonly registration: JobSourceRegistration;
  readonly state: 'pending' | 'scheduled' | 'review';
  readonly revision: number;
  readonly nextAtMs: number | null;
  readonly scheduleId: string | null;
  readonly reviewCode: CalendarSeriesHorizonReviewCode | null;
  readonly cutoff?: Readonly<{ receiptId: string; acceptedAtMs: number }>;
  readonly attemptOrdinal?: number;
}
export interface CalendarSeriesHorizonPage<T> { readonly items: readonly T[]; readonly more: boolean }
export interface CalendarSeriesHorizonEnrollmentOptions { readonly signal: AbortSignal; assertCurrent(): void }
export interface CalendarSeriesHorizonEnrollmentStore {
  readonly stopRecovery?: {
    read<T>(input: unknown, options: CalendarSeriesHorizonEnrollmentOptions): Promise<T>;
    settle<T>(input: unknown, options: CalendarSeriesHorizonEnrollmentOptions): Promise<T>;
  };
  readonly stopSettlement?: {
    read(selection: { readonly seriesId: string; readonly runId: string }, options: CalendarSeriesHorizonEnrollmentOptions): Promise<CalendarSeriesHorizonStopSettlement | null>;
    certify(evidence: CalendarSeriesHorizonStopSettlementEvidence, options: CalendarSeriesHorizonEnrollmentOptions): Promise<CalendarSeriesHorizonStopSettlement>;
  };
  readonly owner: CalendarOwnerRecord;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  read<T>(request: unknown, opts: CalendarSeriesHorizonEnrollmentOptions): Promise<T>;
  enroll<T>(input: unknown, opts: CalendarSeriesHorizonEnrollmentOptions): Promise<T>;
  settleDispatch<T>(input: unknown, opts: CalendarSeriesHorizonEnrollmentOptions): Promise<T>;
}

type PointReader = (table: string, id: string) => Row | null;
function fail(code: 'CALENDAR_STATE_INVALID' | 'CALENDAR_NOT_READY' | 'CALENDAR_FORBIDDEN' | 'CALENDAR_INPUT_INVALID'
  | 'CALENDAR_REVISION_CONFLICT' | 'CALENDAR_INTENT_CONFLICT' = 'CALENDAR_STATE_INVALID'): never { throw new CalendarError(code); }
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return fail();
  return value;
}
function time(value: unknown): number { return calendarInteger(value, 0, MAX_TIME); }
function position(value: unknown): number { return calendarInteger(value, -MAX_TIME, MAX_TIME); }
function reviewCode(value: unknown): CalendarSeriesHorizonReviewCode {
  if (!(REVIEW as readonly unknown[]).includes(value)) return fail('CALENDAR_INPUT_INVALID');
  return value as CalendarSeriesHorizonReviewCode;
}
function intakeReviewCode(value: unknown): CalendarSeriesHorizonReviewCode {
  if (value === 'operator-stop' || value === 'superseded') return fail('CALENDAR_INPUT_INVALID');
  return reviewCode(value);
}
function fromJson(value: unknown): unknown {
  if (typeof value !== 'string') return fail();
  try { return JSON.parse(value); }
  catch { return fail(); }
}
function checkOwner(get: PointReader, owner: CalendarOwnerRecord) {
  const row = get('_calendar_owner', 'application');
  if (get(t.state, 'application')?.version !== 26) return fail('CALENDAR_NOT_READY');
  if (owner.established !== 1 || owner.id !== 'calendar:' + calendarHash(owner.scope_id)
    || row?.scope_id !== owner.scope_id || row.owner_id !== owner.owner_id) return fail('CALENDAR_FORBIDDEN');
}
function scoped(value: Row | null, owner: CalendarOwnerRecord): Row {
  if (!value || value.scope_id !== owner.scope_id) return fail();
  return value;
}
export function calendarSeriesHorizonEnrollmentRunId(owner: CalendarOwnerRecord,
  candidate: Pick<CalendarSeriesHorizonDueCandidate, 'seriesId' | 'headId' | 'headRevision'>): string {
  // The original source frontier, not the current wall clock or retry number.
  return calendarHash(['calendar-series-horizon-enrollment-v1', owner.id, owner.owner_id, owner.root_hash, owner.realm_fingerprint,
    candidate.seriesId, candidate.headId, candidate.headRevision]);
}
export function normalizeCalendarSeriesHorizonRegistration(value: unknown, owner: CalendarOwnerRecord): JobSourceRegistration {
  const r = calendarRecord(value, ['id', 'generation', 'revision', 'state', 'policyHash']);
  if (r.state !== 'active' || r.id !== jobSourceId(calendarSeriesHorizonSourceIdentity(owner))) return fail('CALENDAR_FORBIDDEN');
  return Object.freeze({ id: r.id as string, generation: calendarInteger(r.generation, 1), revision: calendarInteger(r.revision, 1),
    state: r.state, policyHash: digest(r.policyHash) });
}
export function currentCalendarSeriesHorizonCandidate(get: PointReader, owner: CalendarOwnerRecord, projected: Row,
  policyGeneration?: string, expectedState: 'open' | 'enrolled' = 'open'): CalendarSeriesHorizonDueCandidate {
  scoped(projected, owner);
  const seriesId = calendarKey(projected.id), headId = calendarKey(projected.head_id);
  const series = scoped(get('calendar_series', seriesId), owner), head = scoped(get(n.continuationHeads, headId), owner);
  const pointer = scoped(get(c.current, seriesId), owner), view = scoped(get(c.views, calendarKey(pointer.current_view_id)), owner);
  const run = scoped(get(n.runs, calendarKey(head.run_id)), owner), progress = scoped(get(n.progress, calendarKey(head.progress_id)), owner);
  const state = scoped(get(n.runState, calendarKey(run.id)), owner);
  if (projected.state !== expectedState || series.owner_id !== owner.owner_id || series.lifecycle !== 'active' || series.active_preparation_id !== null
    || series.published_publication_id !== head.source_publication_id || series.published_generation_id !== head.generation_id
    || series.current_grant_id !== head.grant_id || series.grant_epoch !== head.grant_epoch || head.series_id !== seriesId
    || head.revision !== projected.head_revision || progress.after_digest !== projected.progress_digest || progress.run_id !== run.id
    || progress.completion !== 'nominal-range-complete' || state.state !== 'published' || state.phase !== 'current'
    || state.progress_id !== progress.id || run.series_id !== seriesId || run.owner_id !== owner.owner_id || run.source_id !== series.source_id
    || run.source_publication_id !== head.source_publication_id || run.root_hash !== owner.root_hash || run.realm_fingerprint !== owner.realm_fingerprint
    || run.window_until_ms !== projected.window_until_ms || pointer.owner_id !== owner.owner_id
    || view.phase !== 'current' || view.series_id !== seriesId || view.owner_id !== owner.owner_id || view.root_hash !== owner.root_hash
    || view.realm_fingerprint !== owner.realm_fingerprint || view.source_publication_id !== head.source_publication_id) return fail('CALENDAR_REVISION_CONFLICT');
  if (policyGeneration !== undefined) {
    const grant = scoped(get('_calendar_series_grants', calendarKey(head.grant_id)), owner);
    if (run.policy_generation !== policyGeneration || grant.authority_digest !== calendarHash(['calendar.series.authority.v1', owner, policyGeneration])) {
      return fail('CALENDAR_FORBIDDEN');
    }
  }
  const nominalUntil = run.nominal_until;
  if (typeof nominalUntil !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(nominalUntil)) return fail();
  return Object.freeze({ seriesId, sourcePublicationId: calendarKey(head.source_publication_id), headId,
    headRevision: calendarInteger(projected.head_revision, 1), progressDigest: digest(projected.progress_digest),
    windowUntilMs: position(projected.window_until_ms), nominalUntil, viewId: calendarKey(view.id),
    pointerRevision: calendarInteger(pointer.pointer_revision, 1), contentRevision: calendarInteger(pointer.content_revision, 1),
    exceptionRevision: calendarInteger(pointer.exception_revision) });
}
const candidate = currentCalendarSeriesHorizonCandidate;
function duePosition(row: Row): DuePosition {
  return { seriesId: calendarKey(row.id), headId: calendarKey(row.head_id), headRevision: calendarInteger(row.head_revision, 1),
    progressDigest: digest(row.progress_digest), windowUntilMs: position(row.window_until_ms) };
}
function enrollment(owner: CalendarOwnerRecord, raw: Row | null, settlement: Row | null): CalendarSeriesHorizonEnrollment {
  const row = scoped(raw, owner), dispatch = scoped(settlement, owner);
  const input = normalizeCalendarSeriesHorizonJobInput(fromJson(row.input_json)),
    registration = normalizeCalendarSeriesHorizonRegistration(fromJson(row.registration_json), owner);
  if (dispatch.id !== row.id || dispatch.series_id !== row.series_id || input.window.runId !== row.id || input.seriesId !== row.series_id
    || calendarJson(input) !== row.input_json || calendarJson(registration) !== row.registration_json
    || row.head_id !== input.frontier.headId || row.head_revision !== input.frontier.headRevision || row.exception_revision !== input.frontier.exceptionRevision
    || input.slice !== 0 || (dispatch.state !== 'pending' && dispatch.state !== 'scheduled' && dispatch.state !== 'review')) return fail();
  return Object.freeze({ input, registration, state: dispatch.state, revision: calendarInteger(dispatch.revision, 1),
    nextAtMs: dispatch.next_at_ms === null ? null : time(dispatch.next_at_ms),
    scheduleId: dispatch.schedule_id === null ? null : calendarKey(dispatch.schedule_id),
    reviewCode: dispatch.review_code === null ? null : reviewCode(dispatch.review_code) });
}
function readEnvelope<T>(rows: Row[], limit: number, project: (row: Row) => T): CalendarSeriesHorizonPage<T> {
  return Object.freeze({ items: Object.freeze(rows.slice(0, limit).map(project)), more: rows.length > limit });
}

function safeNominalThrough(value: unknown): string | null {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ordinal = Date.parse(value + 'T00:00:00.000Z');
  return Number.isFinite(ordinal) && new Date(ordinal).toISOString().slice(0, 10) === value ? value : null;
}
function attemptOrdinal(context: DatabaseReadQueryContext, owner: CalendarOwnerRecord,
  frontier: Pick<CalendarSeriesHorizonDueCandidate, 'seriesId' | 'headId' | 'headRevision'>, runId: string): number {
  return calendarSeriesHorizonAttemptOrdinal(owner, frontier, runId, calendarSeriesHorizonEnrollmentRunId(owner, frontier), () => {
    if (!context.database.query("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(redriveReceipt)) return null;
    return context.database.query<Row>(`SELECT scope_id,owner_id,series_id,head_id,head_revision,previous_run_id,replacement_run_id,ordinal
      FROM main.${redriveReceipt} WHERE replacement_run_id=? AND scope_id=? AND owner_id=?`).get(runId, owner.scope_id, owner.owner_id);
  });
}

function frontierReview(context: DatabaseReadQueryContext, owner: CalendarOwnerRecord, seriesId: string): CalendarSeriesHorizonFrontierReview | null {
  // Point lookup even when the selected source is no longer eligible for
  // writes. Follow the retained publication, not the latest apparent run, and
  // do not read the committed intent payload or Jobs registration at all.
  const row = context.database.query<Row>(`SELECT d.id,d.head_id,d.head_revision,d.window_until_ms,d.state,d.review_code,d.intent_id,
    r.nominal_until,p.completion,i.id AS matched_intent_id
    FROM main.${t.due} d
    LEFT JOIN main.calendar_series s ON s.id=d.id AND s.scope_id=d.scope_id AND s.owner_id=?
    LEFT JOIN main.${n.continuationHeads} h ON h.id=d.head_id AND h.scope_id=s.scope_id AND h.series_id=s.id AND h.revision=d.head_revision
    LEFT JOIN main.${n.runs} r ON r.id=h.run_id AND r.scope_id=h.scope_id AND r.series_id=h.series_id AND r.owner_id=s.owner_id AND r.source_id=s.source_id
      AND r.root_hash=? AND r.realm_fingerprint=? AND r.generation_id=h.generation_id AND r.source_publication_id=h.source_publication_id
      AND r.grant_id=h.grant_id AND r.grant_epoch=h.grant_epoch AND r.engine_generation=h.engine_generation AND r.window_until_ms=d.window_until_ms
    LEFT JOIN main.${n.runState} q ON q.id=r.id AND q.scope_id=r.scope_id AND q.state='published' AND q.phase='current' AND q.progress_id=h.progress_id
    LEFT JOIN main.${n.progress} p ON p.id=q.progress_id AND p.scope_id=q.scope_id AND p.run_id=q.id AND p.after_digest=d.progress_digest
    LEFT JOIN main.${t.intents} i ON i.id=d.intent_id AND i.scope_id=d.scope_id AND i.series_id=d.id AND i.head_id=d.head_id AND i.head_revision=d.head_revision
    WHERE d.id=? AND d.scope_id=? LIMIT 1`).get(owner.owner_id, owner.root_hash, owner.realm_fingerprint, seriesId, owner.scope_id);
  if (!row) return null;
  const state = row.state;
  if (row.id !== seriesId || state !== 'open' && state !== 'enrolled' && state !== 'exhausted' && state !== 'review'
    || row.completion !== (state === 'exhausted' ? 'nominal-source-complete' : 'nominal-range-complete')) return fail();
  const headId = calendarKey(row.head_id), headRevision = calendarInteger(row.head_revision, 1);
  const runId = state === 'enrolled' ? calendarKey(row.intent_id) : null;
  if (row.intent_id !== runId || row.matched_intent_id !== runId) return fail();
  if (runId !== null) attemptOrdinal(context, owner, { seriesId, headId, headRevision }, runId);
  const review = REVIEW.find(code => code === row.review_code);
  if (state === 'review' ? !review : row.review_code !== null) return fail();
  return Object.freeze({ seriesId, headId, headRevision, nominalThrough: safeNominalThrough(row.nominal_until),
    windowUntilMs: position(row.window_until_ms), state, reviewCode: review ?? null, runId });
}

/** Indexed due and dispatch queues. Paging first bounds all point proof work. */
export function readCalendarSeriesHorizonEnrollment(context: DatabaseReadQueryContext, owner: CalendarOwnerRecord, input: unknown, cutoff = false) {
  const db = context.database;
  const get: PointReader = (table, id) => db.query<Row>(`SELECT * FROM main.${table} WHERE id=? LIMIT 1`).get(id);
  checkOwner(get, owner);
  const kind = calendarRecord(input).kind, scope = owner.scope_id;
  if (kind === 'frontier') {
    const r = calendarRecord(input, ['kind', 'seriesId']);
    return frontierReview(context, owner, calendarKey(r.seriesId));
  }
  if (kind === 'intent' || kind === 'redrive-intent') {
    const r = calendarRecord(input, ['kind', 'runId']), id = calendarKey(r.runId), retained = get(t.intents, id);
    if (!retained) return null;
    let selected = enrollment(owner, retained, get(t.dispatch, id));
    if (kind === 'redrive-intent') {
      if (!context.database.query("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(redriveState)
        || get(redriveState, 'application')?.version !== 30) return fail('CALENDAR_NOT_READY');
      selected = Object.freeze({ ...selected, attemptOrdinal: attemptOrdinal(context, owner, { seriesId: selected.input.seriesId, ...selected.input.frontier }, id) });
    }
    if (!cutoff) return selected;
    const stop = get(cutoffTables.stops, id);
    if (!stop) {
      if (selected.reviewCode === 'operator-stop') return fail();
      return selected;
    }
    const receiptId = calendarKey(stop.receipt_id), receipt = get(cutoffTables.requests, receiptId);
    if (stop.series_id !== selected.input.seriesId || stop.scope_id !== owner.scope_id || !receipt || receipt.run_id !== id
      || receipt.series_id !== stop.series_id || receipt.scope_id !== owner.scope_id || receipt.owner_id !== owner.owner_id || selected.state === 'pending') return fail();
    return Object.freeze({ ...selected, cutoff: Object.freeze({ receiptId, acceptedAtMs: time(receipt.accepted_ms) }) });
  }
  if (kind === 'next') {
    const r = calendarRecord(input, ['kind', 'leadMs']), lead = calendarInteger(r.leadMs, 0, 31 * DAY_MS);
    const due = db.query<Row>(`SELECT window_until_ms FROM main.${t.due} INDEXED BY calendar_series_horizon_due_open
      WHERE scope_id=? AND state='open' ORDER BY window_until_ms,id LIMIT 1`).get(scope);
    const pending = db.query<Row>(`SELECT next_at_ms FROM main.${t.dispatch} INDEXED BY calendar_series_horizon_dispatch_pending
      WHERE scope_id=? AND state='pending' ORDER BY next_at_ms,id LIMIT 1`).get(scope);
    const value = Math.min(due ? Math.max(0, position(due.window_until_ms) - lead) : Infinity, pending ? time(pending.next_at_ms) : Infinity);
    return Number.isFinite(value) ? value : null;
  }
  if (kind !== 'due' && kind !== 'pending') return fail('CALENDAR_INPUT_INVALID');
  const r = calendarRecord(input, ['kind', 'throughMs', 'limit']), through = time(r.throughMs), limit = calendarInteger(r.limit, 1, CALENDAR_SERIES_HORIZON_ENROLLMENT_LIMIT);
  if (kind === 'due') {
    const page = db.query<Row>(`SELECT * FROM main.${t.due} INDEXED BY calendar_series_horizon_due_open
      WHERE scope_id=? AND state='open' AND window_until_ms<=? ORDER BY window_until_ms,id LIMIT ?`).all(scope, through, limit + 1);
    return readEnvelope<CalendarSeriesHorizonDueItem>(page, limit, row => {
      try { return candidate(get, owner, row); }
      catch (error) {
        if (error instanceof CalendarError && error.code === 'CALENDAR_REVISION_CONFLICT') return Object.freeze({ ...duePosition(row), reviewOnly: true });
        throw error;
      }
    });
  }
  const page = db.query<Row>(`SELECT * FROM main.${t.dispatch} INDEXED BY calendar_series_horizon_dispatch_pending
    WHERE scope_id=? AND state='pending' AND next_at_ms<=? ORDER BY next_at_ms,id LIMIT ?`).all(scope, through, limit + 1);
  return readEnvelope(page, limit, row => enrollment(owner, get(t.intents, calendarKey(row.id)), row));
}

/** Runs only behind the fixed signed runtime/actor command, in one tracked writer turn. */
export function enrollCalendarSeriesHorizonOnWriter(context: DatabaseWriteCommandContext, owner: CalendarOwnerRecord, raw: unknown) {
  const db = context.db, get = (table: string, id: string) => db.get(table, id);
  checkOwner(get, owner);
  const policyGeneration = digest(calendarRecord(context.writerPolicy).policyGeneration);
  if (calendarRecord(raw).kind === 'review-due') {
    const r = calendarRecord(raw, ['kind', 'candidate', 'reviewCode']), desired = calendarRecord(r.candidate), code = intakeReviewCode(r.reviewCode);
    const row = scoped(get(t.due, calendarKey(desired.seriesId)), owner);
    if (row.state === 'review' && row.review_code === code && row.head_id === desired.headId && row.head_revision === desired.headRevision
      && row.progress_digest === desired.progressDigest && row.window_until_ms === desired.windowUntilMs) return null;
    if (row.state !== 'open') return fail('CALENDAR_REVISION_CONFLICT');
    if (desired.reviewOnly === true) {
      if (code !== 'ineligible' || calendarJson({ ...duePosition(row), reviewOnly: true }) !== calendarJson(desired)) return fail('CALENDAR_REVISION_CONFLICT');
      let noLongerEligible = false;
      try { candidate(get, owner, row); }
      catch (error) {
        if (!(error instanceof CalendarError) || error.code !== 'CALENDAR_REVISION_CONFLICT') throw error;
        noLongerEligible = true;
      }
      if (!noLongerEligible) return fail('CALENDAR_REVISION_CONFLICT');
    } else if (calendarJson(candidate(get, owner, row)) !== calendarJson(desired)) return fail('CALENDAR_REVISION_CONFLICT');
    if (!db.updateIfCurrent(t.due, String(row.id), { state: 'review', review_code: code }, row)) return fail('CALENDAR_REVISION_CONFLICT');
    return null;
  }
  const r = calendarRecord(raw, ['input', 'registration']), input = normalizeCalendarSeriesHorizonJobInput(r.input),
    registration = normalizeCalendarSeriesHorizonRegistration(r.registration, owner), id = input.window.runId;
  if (input.slice !== 0) return fail('CALENDAR_INPUT_INVALID');
  const inputJson = calendarJson(input), registrationJson = calendarJson(registration), retained = get(t.intents, id);
  if (retained) {
    if (retained.scope_id !== owner.scope_id || retained.series_id !== input.seriesId
      || retained.input_json !== inputJson || retained.registration_json !== registrationJson) return fail('CALENDAR_INTENT_CONFLICT');
    return enrollment(owner, retained, get(t.dispatch, id));
  }
  const now = calendarNow(), row = scoped(get(t.due, input.seriesId), owner),
    current = candidate(get, owner, row, policyGeneration), f = input.frontier;
  if (input.createdAtMs > now || input.expiresAtMs <= now || id !== calendarSeriesHorizonEnrollmentRunId(owner, current)
    || current.sourcePublicationId !== input.window.sourcePublicationId || current.windowUntilMs !== input.window.windowFromMs || current.nominalUntil !== input.window.nominalFrom
    || current.headId !== f.headId || current.headRevision !== f.headRevision || current.progressDigest !== f.progressDigest
    || current.viewId !== f.viewId || current.pointerRevision !== f.pointerRevision || current.contentRevision !== f.contentRevision
    || current.exceptionRevision !== f.exceptionRevision) return fail('CALENDAR_REVISION_CONFLICT');
  const intent: Row = { id, scope_id: owner.scope_id, series_id: input.seriesId, head_id: current.headId, head_revision: current.headRevision,
    exception_revision: f.exceptionRevision, input_json: inputJson, registration_json: registrationJson };
  const dispatch: Row = { id, scope_id: owner.scope_id, series_id: input.seriesId, state: 'pending', revision: 1,
    next_at_ms: input.createdAtMs, schedule_id: null, review_code: null };
  db.createStrict(t.intents, intent);
  db.createStrict(t.dispatch, dispatch);
  if (!db.updateIfCurrent(t.due, input.seriesId, { state: 'enrolled', intent_id: id }, row)) return fail('CALENDAR_REVISION_CONFLICT');
  return enrollment(owner, intent, dispatch);
}

/** Cross-file acknowledgment attaches a known original schedule; replay never
 * allocates another intent or reopens a manual-review disposition. */
export function settleCalendarSeriesHorizonDispatchOnWriter(context: DatabaseWriteCommandContext, owner: CalendarOwnerRecord, raw: unknown) {
  const db = context.db, get = (table: string, id: string) => db.get(table, id);
  checkOwner(get, owner);
  const basis = ['intentId', 'expectedRevision', 'outcome'], action = calendarRecord(raw).outcome;
  const additional = action === 'scheduled' ? 'scheduleId' : action === 'retry' ? 'nextAtMs' : action === 'review' ? 'reviewCode' : fail('CALENDAR_INPUT_INVALID');
  const r = calendarRecord(raw, [...basis, additional]), id = calendarKey(r.intentId), revision = calendarInteger(r.expectedRevision, 1);
  const intent = scoped(get(t.intents, id), owner), dispatch = scoped(get(t.dispatch, id), owner), previous = enrollment(owner, intent, dispatch);
  const next = action === 'scheduled' ? { state: 'scheduled', schedule_id: calendarKey(r.scheduleId), review_code: null, next_at_ms: null }
    : action === 'retry' ? { state: 'pending', next_at_ms: time(r.nextAtMs), schedule_id: null, review_code: null }
      : { state: 'review', review_code: intakeReviewCode(r.reviewCode), next_at_ms: null, schedule_id: null };
  if (action === 'scheduled' && next.schedule_id !== jobSourceScheduleId(calendarSeriesHorizonSourceIdentity(owner), calendarSeriesHorizonCreateKey(previous.input))) {
    return fail('CALENDAR_INTENT_CONFLICT');
  }
  if (dispatch.revision === revision + 1 && Object.entries(next).every(([key, value]) => dispatch[key] === value)) return previous;
  if (dispatch.state !== 'pending' || dispatch.revision !== revision || action === 'retry'
    && (Number(next.next_at_ms) <= Number(dispatch.next_at_ms) || Number(next.next_at_ms) > previous.input.expiresAtMs)) return fail('CALENDAR_REVISION_CONFLICT');
  const updated = { ...next, revision: revision + 1 };
  if (!db.updateIfCurrent(t.dispatch, id, updated, dispatch)) return fail('CALENDAR_REVISION_CONFLICT');
  return enrollment(owner, intent, { ...dispatch, ...updated });
}
