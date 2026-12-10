/** Private manager admission. The caller plans outside the writer; the
 * canonical source transaction owns replay, all fences, lineage and audit. */
import { appendDatabaseCommandSourceAudit } from '../databases/database-command-source-audit';
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { JobSourceRegistration } from '../jobs/source-model';
import type { Row } from '../sync/types';
import { CalendarError, calendarCommand } from './error';
import { calendarNow } from './hold-time';
import { calendarHumanRequestId, readCalendarHumanKeyClaim } from './human-request-key';
import { calendarActor, calendarBudget } from './realm-model';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as enrollment } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_HORIZON_REDRIVE_TABLES as t } from './realm-series-horizon-redrive-migration';
import { CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES as settlement } from './realm-series-horizon-settlement-migration';
import { CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY, calendarSeriesHorizonAttemptOrdinal, calendarSeriesHorizonReplacementId } from './series-horizon-attempt-lineage';
import { calendarSeriesHorizonEnrollmentRunId, currentCalendarSeriesHorizonCandidate, normalizeCalendarSeriesHorizonRegistration,
  type CalendarSeriesHorizonEnrollment } from './series-horizon-enrollment-store';
import { normalizeCalendarSeriesHorizonJobInput, type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_QUERY, calendarSeriesHorizonControlOwner } from './series-native-transport';
import type { CalendarSeriesHorizonStopSettlement } from './series-horizon-stop-settlement-store';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord } from './validation';

export const CALENDAR_SERIES_HORIZON_REDRIVE_COMMAND = 'calendar.series.horizon.redrive';
export const CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_QUERY = 'calendar.series.horizon.redrive.receipt';
const MAX_TIME = 8_640_000_000_000_000, PLAN_AGE_MS = 60_000;
export interface CalendarSeriesHorizonRedriveIntent {
  readonly seriesId: string;
  readonly previousRunId: string;
  readonly expectedEnrollmentRevision: number;
  readonly certificateDigest: string;
}
export interface CalendarSeriesHorizonRedriveReceipt extends CalendarSeriesHorizonRedriveIntent {
  readonly receiptId: string;
  readonly replacementRunId: string;
  readonly ordinal: number;
  readonly stopReceiptId: string;
  readonly acceptedAtMs: number;
  readonly state: 'accepted-for-dispatch';
}
export interface CalendarSeriesHorizonRedrivePreparation {
  readonly plannedInput: CalendarSeriesHorizonJobInput;
  readonly registration: JobSourceRegistration;
}
export function normalizeCalendarSeriesHorizonRedriveIntent(value: unknown): CalendarSeriesHorizonRedriveIntent {
  const r = calendarRecord(value, ['seriesId', 'previousRunId', 'expectedEnrollmentRevision', 'certificateDigest']);
  return Object.freeze({ seriesId: calendarKey(r.seriesId), previousRunId: hex(r.previousRunId),
    expectedEnrollmentRevision: calendarInteger(r.expectedEnrollmentRevision, 1), certificateDigest: hex(r.certificateDigest) });
}
function hex(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return value;
}
function view(row: Row): CalendarSeriesHorizonRedriveReceipt {
  return Object.freeze({ receiptId: hex(row.id), seriesId: calendarKey(row.series_id), previousRunId: hex(row.previous_run_id),
    replacementRunId: hex(row.replacement_run_id), ordinal: calendarInteger(row.ordinal, 2),
    expectedEnrollmentRevision: calendarInteger(row.expected_enrollment_revision, 1), stopReceiptId: hex(row.stop_receipt_id),
    certificateDigest: hex(row.certificate_digest), acceptedAtMs: calendarInteger(row.accepted_ms, 0, MAX_TIME), state: 'accepted-for-dispatch' });
}
function manager(actorInput: unknown, expectedOwnerId: unknown, owner: Row | null) {
  const actor = calendarActor(actorInput), ownerId = calendarKey(expectedOwnerId);
  if (!actor.manageAll || owner?.scope_id !== actor.scopeId || owner.owner_id !== ownerId) throw new CalendarError('CALENDAR_FORBIDDEN');
  return { actor, ownerId };
}
function changed(): never { throw new CalendarError('CALENDAR_REVISION_CONFLICT'); }
function marker(row: Row | null): void {
  if (row?.version !== 30) throw new CalendarError('CALENDAR_NOT_READY');
}
export function readCalendarSeriesHorizonRedriveReceipt(context: DatabaseReadQueryContext, raw: unknown): CalendarSeriesHorizonRedriveReceipt | null {
  const db = context.database, r = calendarRecord(raw, ['actor', 'expectedOwnerId', 'requestId']);
  marker(db.query<Row>(`SELECT version FROM main.${t.state} WHERE id='application'`).get());
  const { actor, ownerId } = manager(r.actor, r.expectedOwnerId, db.query<Row>("SELECT scope_id,owner_id FROM main._calendar_owner WHERE id='application'").get());
  const row = db.query<Row>(`SELECT * FROM main.${t.requests} WHERE id=? AND scope_id=? AND owner_id=? AND principal=? AND user_id=?`)
    .get(calendarHumanRequestId(actor.scopeId, actor.principal, calendarKey(r.requestId)), actor.scopeId, ownerId, actor.principal, actor.userId);
  return row ? view(row) : null;
}
export function readCalendarSeriesHorizonAttempt(context: DatabaseReadQueryContext, raw: unknown, realmFingerprint: string): Row | null {
  const db = context.database, r = calendarRecord(raw, ['owner', 'runId']);
  marker(db.query<Row>(`SELECT version FROM main.${t.state} WHERE id='application'`).get());
  const owner = calendarSeriesHorizonControlOwner(r.owner, realmFingerprint);
  const local = db.query<Row>("SELECT scope_id,owner_id FROM main._calendar_owner WHERE id='application'").get();
  if (local?.scope_id !== owner.scope_id || local.owner_id !== owner.owner_id) throw new CalendarError('CALENDAR_FORBIDDEN');
  // No raw intent, request, or actor data escapes on internal attempt lookup.
  return db.query<Row>(`SELECT scope_id,owner_id,series_id,head_id,head_revision,previous_run_id,replacement_run_id,ordinal
    FROM main.${t.requests} WHERE replacement_run_id=? AND scope_id=? AND owner_id=?`)
    .get(hex(r.runId), owner.scope_id, owner.owner_id);
}

export function acceptCalendarSeriesHorizonRedrive(context: DatabaseWriteCommandContext, raw: unknown, realmFingerprint: string) {
  return calendarCommand(() => context.db.transaction(() => {
    const db = context.db, get = (table: string, id: string) => db.get(table, id);
    const r = calendarRecord(raw, ['actor', 'expectedOwnerId', 'requestId', 'intent', 'plannedInput', 'registration']);
    marker(get(t.state, 'application'));
    const { actor, ownerId } = manager(r.actor, r.expectedOwnerId, get('_calendar_owner', 'application'));
    const requestId = calendarKey(r.requestId), intent = normalizeCalendarSeriesHorizonRedriveIntent(r.intent);
    const { seriesId, previousRunId, certificateDigest, expectedEnrollmentRevision } = intent;
    const digest = calendarHash(['calendar.series.horizon.redrive.v1', intent]);
    const claim = readCalendarHumanKeyClaim(db, actor.scopeId, actor.principal, requestId);
    if (claim) {
      if (claim.family !== 'series-horizon-redrive' || claim.row.owner_id !== ownerId || claim.row.user_id !== actor.userId || claim.row.digest !== digest) {
        throw new CalendarError('CALENDAR_INTENT_CONFLICT');
      }
      return view(claim.row);
    }
    const policy = calendarRecord(context.writerPolicy);
    const owner = calendarSeriesHorizonControlOwner({ id: 'calendar:' + calendarHash(actor.scopeId), scope_id: actor.scopeId, owner_id: ownerId,
      realm_fingerprint: policy.realmFingerprint, root_hash: policy.rootHash, established: 1 }, realmFingerprint);
    const retained = context.query(CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, {
      owner: { ...owner }, request: { kind: 'intent', runId: previousRunId },
    }) as unknown as CalendarSeriesHorizonEnrollment | null;
    if (!retained || retained.input.seriesId !== seriesId) throw new CalendarError('CALENDAR_NOT_FOUND');
    if (!retained.cutoff || retained.revision !== expectedEnrollmentRevision || retained.state === 'pending') return changed();
    const proof = context.query(CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_QUERY, {
      owner: { ...owner }, request: { seriesId, runId: previousRunId },
    }) as unknown as CalendarSeriesHorizonStopSettlement | null;
    const storedProof = get(settlement.certificates, previousRunId), stop = get(cutoff.stops, previousRunId);
    if (!proof || proof.certificateDigest !== certificateDigest || proof.receiptId !== retained.cutoff.receiptId
      || stop?.receipt_id !== proof.receiptId || storedProof?.input_digest !== calendarHash(retained.input)
      || storedProof.source_id !== retained.registration.id || storedProof.policy_generation !== retained.registration.generation
      || storedProof.policy_hash !== retained.registration.policyHash) return changed();
    const row = get(enrollment.due, seriesId);
    if (!row || row.state !== 'enrolled' || row.intent_id !== previousRunId) return changed();
    const candidate = currentCalendarSeriesHorizonCandidate(get, owner, row, hex(policy.policyGeneration), 'enrolled');
    const original = calendarSeriesHorizonEnrollmentRunId(owner, candidate);
    const ordinal = calendarSeriesHorizonAttemptOrdinal(owner, candidate, previousRunId, original, () =>
      context.query(CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY, { owner: { ...owner }, runId: previousRunId }) as Row | null) + 1;
    const replacementRunId = calendarSeriesHorizonReplacementId(original, ordinal);
    const input = normalizeCalendarSeriesHorizonJobInput(r.plannedInput), registration = normalizeCalendarSeriesHorizonRegistration(r.registration, owner);
    const now = calendarInteger(calendarNow(), 0, MAX_TIME), before = retained.input;
    const { seriesId: _series, sourcePublicationId, windowUntilMs, nominalUntil, ...frontier } = candidate;
    if (windowUntilMs <= now || input.createdAtMs > now || now - input.createdAtMs > PLAN_AGE_MS
      || input.dueAtMs !== input.createdAtMs || input.expiresAtMs <= now || input.expiresAtMs > windowUntilMs
      || input.seriesId !== seriesId || input.slice !== 0 || input.window.sourcePublicationId !== sourcePublicationId
      || input.window.windowFromMs !== windowUntilMs || input.window.nominalFrom !== nominalUntil
      || calendarJson(input.frontier) !== calendarJson(frontier) || calendarJson(input.frontier) !== calendarJson(before.frontier)
      || calendarJson(input.window) !== calendarJson({ ...before.window, runId: replacementRunId })
      || calendarJson(registration) !== calendarJson(retained.registration)) return changed();
    calendarBudget(context, 'receipts');
    const id = calendarHumanRequestId(actor.scopeId, actor.principal, requestId);
    const receipt: Row = { id, scope_id: actor.scopeId, owner_id: ownerId, principal: actor.principal, user_id: actor.userId, request_id: requestId, digest,
      series_id: seriesId, previous_run_id: previousRunId, replacement_run_id: replacementRunId, ordinal, head_id: candidate.headId,
      head_revision: candidate.headRevision, expected_enrollment_revision: expectedEnrollmentRevision, stop_receipt_id: proof.receiptId,
      certificate_digest: certificateDigest, accepted_ms: now };
    const change = db.createStrict(t.requests, receipt);
    db.createStrict(enrollment.intents, { id: replacementRunId, scope_id: actor.scopeId, series_id: seriesId,
      head_id: candidate.headId, head_revision: candidate.headRevision, exception_revision: candidate.exceptionRevision,
      input_json: calendarJson(input), registration_json: calendarJson(registration) });
    db.createStrict(enrollment.dispatch, { id: replacementRunId, scope_id: actor.scopeId, series_id: seriesId,
      state: 'pending', revision: 1, next_at_ms: input.createdAtMs, schedule_id: null, review_code: null });
    if (!db.updateIfCurrent(enrollment.due, seriesId, { intent_id: replacementRunId }, row)) return changed();
    appendDatabaseCommandSourceAudit(context, { id: 'calendar-horizon-redrive:' + id, family: 'workflow',
      action: 'calendar.series.horizon.redrive-accepted', outcome: 'succeeded', occurredAt: now, target: { type: 'calendar.series', id: seriesId },
      metadata: { sequence: change.seq, requestRef: id, previousRunRef: previousRunId, runRef: replacementRunId, ordinal, stopRef: proof.receiptId } });
    return view(receipt);
  }));
}
