/** Guardian-owned local acceptance. Does not cancel downstream work or retry. */
import { appendDatabaseCommandSourceAudit } from '../databases/database-command-source-audit';
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { Row } from '../sync/types';
import { CalendarError, calendarCommand } from './error';
import { calendarNow } from './hold-time';
import { calendarHumanRequestId, readCalendarHumanKeyClaim } from './human-request-key';
import { calendarActor, calendarBudget } from './realm-model';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as t } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as e } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { calendarSeriesHorizonEnrollmentRunId } from './series-horizon-enrollment-store';
import { CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY, CALENDAR_SERIES_HORIZON_REDRIVE_STATE_TABLE as redriveState,
  calendarSeriesHorizonAttemptOrdinal } from './series-horizon-attempt-lineage';
import { normalizeCalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { calendarSeriesHorizonControlOwner } from './series-native-transport';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord } from './validation';

export const CALENDAR_SERIES_HORIZON_STOP_COMMAND = 'calendar.series.horizon.stop';
export const CALENDAR_SERIES_HORIZON_STOP_RECEIPT_QUERY = 'calendar.series.horizon.stop.receipt';

export interface CalendarSeriesHorizonStopReceipt {
  readonly receiptId: string;
  readonly seriesId: string;
  readonly runId: string;
  readonly enrollmentRevision: number;
  readonly runRevision: number | null;
  readonly acceptedAtMs: number;
  readonly state: 'stop-requested';
}

function ownerOf(row: Row | null, scopeId: string, expectedOwnerId: string): void {
  if (row?.scope_id !== scopeId || row.owner_id !== expectedOwnerId) throw new CalendarError('CALENDAR_FORBIDDEN');
}
function view(row: Row, stop: Row | null): CalendarSeriesHorizonStopReceipt {
  if (!stop || stop.id !== row.run_id || stop.scope_id !== row.scope_id || stop.series_id !== row.series_id || stop.receipt_id !== row.id) {
    throw new CalendarError('CALENDAR_STATE_INVALID');
  }
  return Object.freeze({ receiptId: calendarKey(row.id), seriesId: calendarKey(row.series_id), runId: calendarKey(row.run_id),
    enrollmentRevision: calendarInteger(row.enrollment_revision, 1), runRevision: row.run_revision === null ? null : calendarInteger(row.run_revision, 1),
    acceptedAtMs: calendarInteger(row.accepted_ms, 0, 8_640_000_000_000_000), state: 'stop-requested' });
}

export function acceptCalendarSeriesHorizonStop(context: DatabaseWriteCommandContext, input: unknown, realmFingerprint: string) {
  return calendarCommand(() => context.db.transaction(() => {
    const r = calendarRecord(input, ['actor', 'expectedOwnerId', 'requestId', 'seriesId', 'runId', 'expectedEnrollmentRevision', 'expectedRunRevision']);
    const actor = calendarActor(r.actor);
    if (!actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
    const ownerId = calendarKey(r.expectedOwnerId), requestId = calendarKey(r.requestId), seriesId = calendarKey(r.seriesId), runId = calendarKey(r.runId);
    const enrollmentRevision = calendarInteger(r.expectedEnrollmentRevision, 1),
      runRevision = r.expectedRunRevision === null ? null : calendarInteger(r.expectedRunRevision, 1);
    const digest = calendarHash(['calendar.series.horizon.stop.v1', seriesId, runId, enrollmentRevision, runRevision]);
    const get = (table: string, id: string) => context.db.get(table, id);
    ownerOf(get('_calendar_owner', 'application'), actor.scopeId, ownerId);
    if (get(t.state, 'application')?.version !== 27) throw new CalendarError('CALENDAR_NOT_READY');
    const claim = readCalendarHumanKeyClaim(context.db, actor.scopeId, actor.principal, requestId);
    if (claim) {
      if (claim.family !== 'series-horizon-stop' || claim.row.digest !== digest || claim.row.owner_id !== ownerId || claim.row.user_id !== actor.userId) {
        throw new CalendarError('CALENDAR_INTENT_CONFLICT');
      }
      return view(claim.row, get(t.stops, runId));
    }
    const policy = calendarRecord(context.writerPolicy);
    const owner = calendarSeriesHorizonControlOwner({ id: 'calendar:' + calendarHash(actor.scopeId), scope_id: actor.scopeId, owner_id: ownerId,
      realm_fingerprint: policy.realmFingerprint, root_hash: policy.rootHash, established: 1 }, realmFingerprint);
    const series = get('calendar_series', seriesId), intent = get(e.intents, runId), dispatch = get(e.dispatch, runId);
    if (!series || series.scope_id !== owner.scope_id || series.owner_id !== ownerId || !intent || intent.scope_id !== owner.scope_id
      || intent.series_id !== seriesId) throw new CalendarError('CALENDAR_NOT_FOUND');
    if (!dispatch || dispatch.scope_id !== owner.scope_id || dispatch.series_id !== seriesId) throw new CalendarError('CALENDAR_STATE_INVALID');
    if (dispatch.revision !== enrollmentRevision || get(t.stops, runId)) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    const work = normalizeCalendarSeriesHorizonJobInput(JSON.parse(String(intent.input_json)));
    if (calendarJson(work) !== intent.input_json || work.window.runId !== runId || work.seriesId !== seriesId || work.slice !== 0
      || intent.head_id !== work.frontier.headId || intent.head_revision !== work.frontier.headRevision
      || intent.exception_revision !== work.frontier.exceptionRevision) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    const frontier = { seriesId, ...work.frontier }, original = calendarSeriesHorizonEnrollmentRunId(owner, frontier);
    calendarSeriesHorizonAttemptOrdinal(owner, frontier, runId, original, () => context.db.hasTable(redriveState)
      ? context.query(CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY, { owner: { ...owner }, runId }) as Row | null : null);
    const run = get(native.runs, runId), head = get(native.runState, runId);
    if (run === null || head === null) {
      if (run !== null || head !== null) throw new CalendarError('CALENDAR_STATE_INVALID');
      if (runRevision !== null) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    } else {
      const window = work.window;
      if (run.scope_id !== actor.scopeId || run.series_id !== seriesId || run.owner_id !== ownerId || run.source_id !== series.source_id
        || run.realm_fingerprint !== realmFingerprint || run.root_hash !== owner.root_hash || run.kind !== 'horizon' || run.source_preparation_id !== null
        || run.source_publication_id !== window.sourcePublicationId || run.base_source_publication_id !== window.sourcePublicationId
        || run.window_from_ms !== window.windowFromMs || run.window_until_ms !== window.windowUntilMs || run.nominal_from !== window.nominalFrom
        || run.nominal_until !== window.nominalUntil || run.expires_ms !== work.expiresAtMs || run.initial_progress_digest !== work.frontier.progressDigest
        || calendarRecord(JSON.parse(String(run.source_binding_json))).exceptionRevision !== work.frontier.exceptionRevision || head.scope_id !== actor.scopeId) {
        throw new CalendarError('CALENDAR_STATE_INVALID');
      }
      if (head.revision !== runRevision || head.state !== 'preparing' && head.state !== 'blocked' && head.state !== 'sealed') {
        throw new CalendarError('CALENDAR_REVISION_CONFLICT');
      }
    }
    calendarBudget(context, 'receipts');
    const at = calendarInteger(calendarNow(), 0, 8_640_000_000_000_000), id = calendarHumanRequestId(actor.scopeId, actor.principal, requestId);
    const receipt: Row = { id, scope_id: actor.scopeId, owner_id: ownerId, principal: actor.principal, user_id: actor.userId, request_id: requestId,
      digest, series_id: seriesId, run_id: runId, enrollment_revision: enrollmentRevision, run_revision: runRevision, accepted_ms: at };
    const stop: Row = { id: runId, scope_id: actor.scopeId, series_id: seriesId, receipt_id: id };
    if (!context.db.createStrict(t.requests, receipt)) throw new CalendarError('CALENDAR_STATE_INVALID');
    const change = context.db.createStrict(t.stops, stop);
    if (!change) throw new CalendarError('CALENDAR_STATE_INVALID');
    // Silence the existing indexed dispatch queue in the same source
    // transaction. Scheduled history and its Jobs receipt remain intact.
    if (dispatch.state === 'pending' && !context.db.updateIfCurrent(e.dispatch, runId, {
      state: 'review', revision: enrollmentRevision + 1, next_at_ms: null, review_code: 'operator-stop', schedule_id: null,
    }, dispatch)) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    appendDatabaseCommandSourceAudit(context, { id: 'calendar-horizon-stop:' + id, family: 'workflow',
      action: 'calendar.series.horizon.stop-requested', outcome: 'succeeded', occurredAt: at, target: { type: 'calendar.series', id: seriesId },
      metadata: { sequence: change.seq, requestRef: id, runRef: runId, enrollmentRevision, ...(runRevision === null ? {} : { runRevision }) } });
    return view(receipt, stop);
  }));
}

export function readCalendarSeriesHorizonStopReceipt(context: DatabaseReadQueryContext, input: unknown): CalendarSeriesHorizonStopReceipt | null {
  const r = calendarRecord(input, ['actor', 'expectedOwnerId', 'requestId']), actor = calendarActor(r.actor);
  if (!actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
  const ownerId = calendarKey(r.expectedOwnerId), requestId = calendarKey(r.requestId);
  ownerOf(context.database.query<Row>("SELECT scope_id,owner_id FROM main._calendar_owner WHERE id='application'").get(), actor.scopeId, ownerId);
  const receipt = context.database.query<Row>(`SELECT * FROM main.${t.requests} WHERE id=? AND scope_id=? AND owner_id=? AND principal=? AND user_id=?`)
    .get(calendarHumanRequestId(actor.scopeId, actor.principal, requestId), actor.scopeId, ownerId, actor.principal, actor.userId);
  return receipt ? view(receipt, context.database.query<Row>(`SELECT * FROM main.${t.stops} WHERE id=?`).get(calendarKey(receipt.run_id))) : null;
}
