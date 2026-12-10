import type { Row } from '../sync/types';
import type { CalendarOwnerRecord } from './owner-schema';
import { CalendarError } from './error';
import { calendarHash, calendarInteger, calendarKey } from './validation';

export const CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY = 'calendar.series.horizon.attempt-lineage';
export const CALENDAR_SERIES_HORIZON_REDRIVE_STATE_TABLE = '_calendar_series_horizon_redrive_state';
export const CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_TABLE = '_calendar_series_horizon_redrive_requests';

/** The first run retains its 026 ID. Only an exact immutable accepted manager
 * receipt may prove the identity of any later ordinal. */
export function calendarSeriesHorizonReplacementId(originalRunId: string, ordinal: number): string {
  return calendarHash(['calendar-series-horizon-replacement-v1', originalRunId, calendarInteger(ordinal, 2)]);
}

export function calendarSeriesHorizonAttemptOrdinal(owner: CalendarOwnerRecord, frontier: {
  readonly seriesId: string; readonly headId: string; readonly headRevision: number;
}, runId: string, originalRunId: string, lookup: () => Row | null): number {
  if (runId === originalRunId) return 1;
  const row = lookup();
  if (!row || row.scope_id !== owner.scope_id || row.owner_id !== owner.owner_id || row.series_id !== frontier.seriesId
    || row.head_id !== frontier.headId || row.head_revision !== frontier.headRevision || row.replacement_run_id !== runId
    || calendarKey(row.previous_run_id) === runId) throw new CalendarError('CALENDAR_STATE_INVALID');
  const ordinal = calendarInteger(row.ordinal, 2);
  if (calendarSeriesHorizonReplacementId(originalRunId, ordinal) !== runId) throw new CalendarError('CALENDAR_STATE_INVALID');
  return ordinal;
}
