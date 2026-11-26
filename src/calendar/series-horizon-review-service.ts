/** Private, read-only manager view. No calendar/source capabilities cross this boundary. */
import type { ServiceDataScope } from '../auth/service-data-scope';
import { admitCalendarRequest, type CalendarAuthority } from './authority';
import type { ResolvedCalendarConfig } from './config';
import { CalendarError } from './error';
import type { CalendarIntegrationOperatorReadOptions } from './integration-operator';
import type { CalendarSeriesHorizonEnrollment, CalendarSeriesHorizonFrontierReview } from './series-horizon-enrollment-store';
import type { CalendarSeriesHorizonJobSliceEvidence } from './series-horizon-review-jobs';
import { calendarKey, calendarRecord } from './validation';

export interface CalendarSeriesHorizonReview {
  readonly seriesId: string;
  readonly selection: 'current-frontier' | 'exact-run';
  readonly frontier: CalendarSeriesHorizonFrontierReview | null;
  readonly enrollment: null | {
    readonly runId: string;
    readonly state: CalendarSeriesHorizonEnrollment['state'];
    readonly revision: number;
    readonly dueAtMs: number;
    readonly expiresAtMs: number;
    readonly nextAtMs: CalendarSeriesHorizonEnrollment['nextAtMs'];
    readonly reviewCode: CalendarSeriesHorizonEnrollment['reviewCode'];
    readonly cutoff?: CalendarSeriesHorizonEnrollment['cutoff'];
  };
  readonly materialization: null | {
    /** 'not-observed' does not certify that no commit could still happen. */
    readonly state: 'not-observed' | 'active' | 'published' | 'aborted';
    readonly revision: number | null;
    /** Unknown until a native run has been observed. */
    readonly cleanupPending: boolean | null;
  };
  readonly jobs: readonly CalendarSeriesHorizonJobSliceEvidence[];
  /** Observations are independently committed; never a safe-redrive certificate. */
  readonly snapshot: 'separate-calendar-jobs-torrent-observations';
}
export interface CalendarSeriesHorizonReviewNative {
  inspectHorizon(scope: ServiceDataScope, seriesId: string, options: CalendarIntegrationOperatorReadOptions,
    runId?: string): Promise<CalendarSeriesHorizonReview | null>;
}
export interface CalendarSeriesHorizonReviewForAuthority {
  get(seriesId: string, options?: { readonly runId?: string; readonly signal?: AbortSignal }): Promise<CalendarSeriesHorizonReview | null>;
}

export function calendarSeriesHorizonReviewForAuthority(native: CalendarSeriesHorizonReviewNative, request: CalendarAuthority,
  config: Pick<ResolvedCalendarConfig, 'createOwn' | 'manage'>, closing: AbortSignal): CalendarSeriesHorizonReviewForAuthority {
  return Object.freeze({
    async get(seriesId, options) {
      const id = calendarKey(seriesId), record = calendarRecord(options === undefined ? {} : options, ['runId', 'signal']);
      const runId = record.runId === undefined ? undefined : calendarKey(record.runId);
      if (record.signal !== undefined && !(record.signal instanceof AbortSignal)) throw new CalendarError('CALENDAR_INPUT_INVALID');
      const context = await admitCalendarRequest(request, config, closing, record.signal as AbortSignal | undefined);
      if (!context.actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
      context.guard();
      const controls = { signal: context.signal, assertCurrent: context.guard, confirmCurrent: context.confirm };
      const result = await (runId === undefined ? native.inspectHorizon(context.scope, id, controls)
        : native.inspectHorizon(context.scope, id, controls, runId));
      await context.confirm(); context.guard();
      return result;
    },
  } satisfies CalendarSeriesHorizonReviewForAuthority);
}
