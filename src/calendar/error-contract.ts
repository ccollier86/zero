/** Browser and server share the same rejection codes and error identity, without importing Fabric. */
export const CALENDAR_REJECTIONS = [
  'CALENDAR_INPUT_INVALID', 'CALENDAR_FORBIDDEN', 'CALENDAR_NOT_FOUND',
  'CALENDAR_REVISION_CONFLICT', 'CALENDAR_BOOKING_CONFLICT', 'CALENDAR_INTENT_CONFLICT',
  'CALENDAR_CAPACITY', 'CALENDAR_STATE_INVALID',
  'CALENDAR_AVAILABILITY_CONFLICT',
  'CALENDAR_HOLD_EXPIRED', 'CALENDAR_HOLD_STALE',
  'CALENDAR_TYPE_STALE', 'CALENDAR_TYPE_CONFLICT',
  'CALENDAR_TRANSITION_INVALID', 'CALENDAR_REASON_REQUIRED', 'CALENDAR_POLICY_STALE',
  'CALENDAR_VISIT_CONFLICT', 'CALENDAR_VISIT_STALE',
  'CALENDAR_AVAILABILITY_COVERAGE_REQUIRED', 'CALENDAR_AVAILABILITY_FORMAT_UNSUPPORTED', 'CALENDAR_TIME_RULES_UNAVAILABLE',
  'CALENDAR_LOCATION_FORMAT_UNSUPPORTED',
  'CALENDAR_OVERRIDE_STALE', 'CALENDAR_OVERRIDE_NOT_ALLOWED',
  // Append only: actor transport domainCode ordinals are retained evidence.
  'CALENDAR_SERIES_ACTION_REQUIRED',
  'CALENDAR_NOT_READY',
  'CALENDAR_SERIES_CHECKING',
] as const;
export type CalendarErrorCode = typeof CALENDAR_REJECTIONS[number]
  | 'CALENDAR_CONFIG_INVALID' | 'CALENDAR_OUTCOME_UNKNOWN';

export class CalendarError extends Error {
  readonly status: number;
  readonly outcome: 'not-started' | 'not-committed' | 'unknown';
  constructor(readonly code: CalendarErrorCode, outcome: 'not-started' | 'not-committed' | 'unknown' = 'not-started') {
    super(code === 'CALENDAR_OUTCOME_UNKNOWN'
      ? 'Calendar operation outcome is unknown; reconcile the original request before retrying.'
      : 'Calendar operation could not be admitted.');
    this.name = 'CalendarError';
    this.outcome = code === 'CALENDAR_OUTCOME_UNKNOWN' ? 'unknown' : outcome;
    this.status = code === 'CALENDAR_INPUT_INVALID' ? 400 : code === 'CALENDAR_FORBIDDEN' ? 403
      : code === 'CALENDAR_NOT_FOUND' ? 404 : code === 'CALENDAR_CONFIG_INVALID' || code === 'CALENDAR_STATE_INVALID' ? 500
      : code === 'CALENDAR_NOT_READY' || code === 'CALENDAR_OUTCOME_UNKNOWN' || code === 'CALENDAR_TIME_RULES_UNAVAILABLE' ? 503 : 409;
  }
}
