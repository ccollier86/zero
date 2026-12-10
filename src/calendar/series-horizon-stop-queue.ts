/** Private 028 recovery progress. An observed Jobs response never proves a
 * physical Torrent barrier, and no queue state permits attempt replacement. */
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { Row } from '../sync/types';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_RECOVERY_DUE_INDEX as due, CALENDAR_SERIES_HORIZON_RECOVERY_TABLES as t,
  CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT } from './realm-series-horizon-recovery-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { calendarHash, calendarInteger, calendarKey, calendarRecord } from './validation';

export const CALENDAR_SERIES_HORIZON_STOP_RECOVERY_LIMIT = 16;
export { CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT };
const MAX_TIME = 8_640_000_000_000_000;
const CALENDAR = ['unobserved', 'not-started', 'aborted', 'cleanup-pending'] as const;
const JOBS = ['unobserved', 'observed'] as const;
const REVIEW_REASONS = ['physical-unverified', 'attempt-limit'] as const;

export type CalendarSeriesHorizonStopCalendarObservation = typeof CALENDAR[number];
export type CalendarSeriesHorizonStopJobsObservation = typeof JOBS[number];
export interface CalendarSeriesHorizonStopQueueItem {
  readonly seriesId: string;
  readonly runId: string;
  readonly receiptId: string;
  readonly state: 'pending' | 'review';
  readonly revision: number;
  readonly nextAtMs: number | null;
  readonly attempts: number;
  readonly calendar: CalendarSeriesHorizonStopCalendarObservation;
  readonly jobs: CalendarSeriesHorizonStopJobsObservation;
  readonly reviewReason: typeof REVIEW_REASONS[number] | null;
  readonly physicalSettlement: 'unverified';
  readonly retry: 'not-approved';
}
export interface CalendarSeriesHorizonStopQueuePage { readonly items: readonly CalendarSeriesHorizonStopQueueItem[]; readonly more: boolean }

type Get = (table: string, id: string) => Row | null;
function invalid(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function revisionConflict(): never { throw new CalendarError('CALENDAR_REVISION_CONFLICT'); }
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return value;
}
function time(value: unknown): number { return calendarInteger(value, 0, MAX_TIME); }
function observation<T extends string>(value: unknown, allowed: readonly T[]): T {
  const found = allowed.find(entry => entry === value);
  if (!found) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return found;
}
function settled(calendar: CalendarSeriesHorizonStopCalendarObservation) {
  return calendar === 'not-started' || calendar === 'aborted';
}
function requireOwner(get: Get, owner: CalendarOwnerRecord): void {
  if (get(t.state, 'application')?.version !== 28) throw new CalendarError('CALENDAR_NOT_READY');
  const local = get('_calendar_owner', 'application');
  if (owner.established !== 1 || owner.id !== 'calendar:' + calendarHash(owner.scope_id)
    || local?.owner_id !== owner.owner_id || local.scope_id !== owner.scope_id) throw new CalendarError('CALENDAR_FORBIDDEN');
}
function item(get: Get, owner: CalendarOwnerRecord, row: Row): CalendarSeriesHorizonStopQueueItem {
  const runId = digest(row.id), receiptId = digest(row.receipt_id), seriesId = calendarKey(row.series_id);
  const stop = get(cutoff.stops, runId), receipt = get(cutoff.requests, receiptId);
  if (row.owner_id !== owner.owner_id || row.scope_id !== owner.scope_id || !stop || !receipt
    || stop.series_id !== seriesId || stop.scope_id !== owner.scope_id || stop.receipt_id !== receiptId
    || receipt.scope_id !== owner.scope_id || receipt.owner_id !== owner.owner_id || receipt.series_id !== seriesId || receipt.run_id !== runId) return invalid();
  const calendar = observation(row.calendar_state, CALENDAR), jobs = observation(row.jobs_state, JOBS);
  const revision = calendarInteger(row.revision, 1), attempts = calendarInteger(row.attempts);
  const nextAtMs = row.next_at_ms === null ? null : time(row.next_at_ms), state = row.state;
  const reviewReason = row.review_reason === null ? null : observation(row.review_reason, REVIEW_REASONS);
  const complete = settled(calendar) && jobs === 'observed';
  if (revision !== attempts + 1 || state !== 'pending' && state !== 'review' || (state === 'pending') !== (nextAtMs !== null)
    || (state === 'review') !== (reviewReason !== null) || reviewReason === 'physical-unverified' && !complete
    || reviewReason === 'attempt-limit' && attempts < CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT
    || attempts === 0 && (calendar !== 'unobserved' || jobs !== 'unobserved' || nextAtMs !== time(receipt.accepted_ms))) return invalid();
  return Object.freeze({ seriesId, runId, receiptId, state, revision, nextAtMs, attempts, calendar, jobs, reviewReason,
    physicalSettlement: 'unverified', retry: 'not-approved' });
}

/** Discovery is a bounded ordered pending-index scan, never a stop-history scan. */
export function readCalendarSeriesHorizonStopQueue(context: DatabaseReadQueryContext, owner: CalendarOwnerRecord, raw: unknown):
  number | CalendarSeriesHorizonStopQueueItem | CalendarSeriesHorizonStopQueuePage | null {
  const db = context.database, get: Get = (table, id) => db.query<Row>(`SELECT * FROM main.${table} WHERE id=? LIMIT 1`).get(id);
  requireOwner(get, owner);
  switch (calendarRecord(raw).kind) {
    case 'item': {
      const r = calendarRecord(raw, ['kind', 'runId']), row = get(t.queue, digest(r.runId));
      return row ? item(get, owner, row) : null;
    }
    case 'next': {
      calendarRecord(raw, ['kind']);
      const row = db.query<Row>(`SELECT * FROM main.${t.queue} INDEXED BY ${due}
        WHERE scope_id=? AND state='pending' ORDER BY next_at_ms,id LIMIT 1`).get(owner.scope_id);
      return row ? item(get, owner, row).nextAtMs : null;
    }
    case 'due': {
      const r = calendarRecord(raw, ['kind', 'throughMs', 'limit']);
      const through = time(r.throughMs), limit = calendarInteger(r.limit, 1, CALENDAR_SERIES_HORIZON_STOP_RECOVERY_LIMIT);
      const rows = db.query<Row>(`SELECT * FROM main.${t.queue} INDEXED BY ${due}
        WHERE scope_id=? AND state='pending' AND next_at_ms<=? ORDER BY next_at_ms,id LIMIT ?`).all(owner.scope_id, through, limit + 1);
      return Object.freeze({ items: Object.freeze(rows.slice(0, limit).map(row => item(get, owner, row))), more: rows.length > limit });
    }
    default: throw new CalendarError('CALENDAR_INPUT_INVALID');
  }
}

/** The signed realm command calls this within the existing tracked writer
 * transaction. A separate native query verifies Calendar's local evidence;
 * no Jobs or Torrent await occurs under this lease. */
export function settleCalendarSeriesHorizonStopQueueOnWriter(context: DatabaseWriteCommandContext, owner: CalendarOwnerRecord,
  raw: unknown): CalendarSeriesHorizonStopQueueItem {
  const db = context.db, get: Get = (table, id) => db.get(table, id);
  requireOwner(get, owner);
  const r = calendarRecord(raw, ['runId', 'receiptId', 'expectedRevision', 'calendar', 'jobs', 'nextAtMs', 'reviewReason']);
  const runId = digest(r.runId), receiptId = digest(r.receiptId), expected = calendarInteger(r.expectedRevision, 1, Number.MAX_SAFE_INTEGER - 1);
  const incomingCalendar = observation(r.calendar, CALENDAR), incomingJobs = observation(r.jobs, JOBS);
  const nextAtMs = r.nextAtMs === null ? null : time(r.nextAtMs);
  const row = get(t.queue, runId);
  if (!row) throw new CalendarError('CALENDAR_NOT_FOUND');
  const previous = item(get, owner, row);
  if (previous.receiptId !== receiptId) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
  const calendar = incomingCalendar === 'unobserved' ? previous.calendar : incomingCalendar;
  const jobs = incomingJobs === 'unobserved' ? previous.jobs : incomingJobs;
  const complete = settled(calendar) && jobs === 'observed';
  const suppliedReason = r.reviewReason === undefined ? null : observation(r.reviewReason, REVIEW_REASONS);
  const reviewReason = nextAtMs === null ? suppliedReason ?? (complete ? 'physical-unverified' : null) : null;
  if (nextAtMs !== null && suppliedReason !== null) throw new CalendarError('CALENDAR_INPUT_INVALID');
  // This row is not an append-only action receipt. Only the exact current
  // projection may reconcile its immediately preceding accepted progress CAS.
  if (previous.revision === expected + 1 && previous.nextAtMs === nextAtMs && previous.calendar === calendar && previous.jobs === jobs
    && previous.reviewReason === reviewReason) return previous;
  if (previous.revision !== expected || previous.state !== 'pending' || previous.nextAtMs === null
    || nextAtMs !== null && nextAtMs <= previous.nextAtMs
    || nextAtMs === null && (reviewReason === null || reviewReason === 'physical-unverified' && !complete
      || reviewReason === 'attempt-limit' && previous.attempts + 1 < CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT)
    || settled(previous.calendar) && previous.calendar !== calendar
    || previous.calendar === 'cleanup-pending' && calendar !== 'cleanup-pending' && calendar !== 'aborted') return revisionConflict();

  if (incomingCalendar === 'not-started') {
    if (get(native.runs, runId) || get(native.runState, runId)) return revisionConflict();
  } else if (incomingCalendar !== 'unobserved') {
    // Use the canonical selected-calendar query's exact definition of hidden
    // work, not a row count or a claim-expiration approximation.
    const found = calendarRecord(context.query('calendar.series.run', {
      ownerId: owner.owner_id, scopeId: owner.scope_id, seriesId: previous.seriesId, runId,
    }));
    if (found.status !== 'known' || calendarRecord(found.state).state !== 'aborted'
      || found.cleanupPending !== (incomingCalendar === 'cleanup-pending')) return revisionConflict();
  }
  const patch = { state: nextAtMs === null ? 'review' : 'pending', revision: expected + 1, next_at_ms: nextAtMs, attempts: previous.attempts + 1,
    calendar_state: calendar, jobs_state: jobs, review_reason: reviewReason };
  if (!db.updateIfCurrent(t.queue, runId, patch, row)) return revisionConflict();
  return item(get, owner, { ...row, ...patch });
}
