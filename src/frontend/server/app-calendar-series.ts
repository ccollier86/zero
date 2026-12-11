import { admitCalendarRequest, type CalendarAuthority } from '../../calendar/authority';
import type { ResolvedCalendarConfig } from '../../calendar/config';
import { CalendarError } from '../../calendar/error';
import type { CalendarRuntime } from '../../calendar/runtime';
import type { CalendarSeries, CalendarSeriesChangeReview, CalendarSeriesPlanStatus, CalendarTimedSeriesSourceView } from '../../calendar/series-api';
import { normalizeSelection, normalizeSeriesChange } from '../../calendar/series-change';
import { calendarKey, calendarRecord, calendarValue } from '../../calendar/validation';
import type { LoggingRuntime } from '../../logging/logging-runtime';
import type { ZeroAppRuntime } from '../../runtime/zero-app-runtime';
import { createManagedCalendarOperatorAuthority, runManagedCalendarOperatorAcceptance } from './app-calendar-operator-authority';
import { createManagedCalendarSeriesChildEdits } from './app-calendar-series-child-edits';

export function createManagedCalendarSeries(app: ZeroAppRuntime, persistence: CalendarRuntime, config: ResolvedCalendarConfig,
  raw: CalendarAuthority, logging: LoggingRuntime | null, closing: AbortSignal, horizons?: CalendarSeries['horizons']): CalendarSeries {
  const request = createManagedCalendarOperatorAuthority(app, raw, logging);
  const edits = createManagedCalendarSeriesChildEdits(app, persistence, config, raw, logging, closing);
  async function admit(signal?: AbortSignal) {
    const auth = await admitCalendarRequest(request, config, closing, signal);
    if (!auth.actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
    return auth;
  }
  async function project<T>(name: string, input: object, signal?: AbortSignal): Promise<T> {
    const auth = await admit(signal);
    if (!persistence.integrationOwnerForScope(auth.scope)) {
      if (name === 'calendar.series.plan') return null as T;
      throw new CalendarError('CALENDAR_NOT_FOUND');
    }
    const value = await persistence.read<T>(auth.scope, name, { ...input, actor: auth.actor }, auth.guard, auth.signal);
    await auth.confirm();
    return value;
  }
  return Object.freeze<CalendarSeries>({
    ...(horizons ? { horizons } : {}),
    async create(input, options) {
      const captured = calendarValue(input);
      const opts = calendarRecord(options, ['idempotencyKey', 'signal']), key = calendarKey(opts.idempotencyKey);
      const auth = await admit(opts.signal as AbortSignal | undefined);
      return runManagedCalendarOperatorAcceptance(logging, request, auth, () => persistence.createSeries(auth, captured, key));
    },
    async reviewChange(input, options) {
      const selection = normalizeSelection(input);
      const opts = calendarRecord(options === undefined ? {} : options, ['signal']);
      return project<CalendarSeriesChangeReview>('calendar.series.reviewChange', { selection }, opts.signal as AbortSignal | undefined);
    },
    async change(input, series, options) {
      // Detach before the first authority wait. A missing or malformed review
      // must never become the optional, ordinary createSeries argument.
      const review = normalizeSeriesChange(input), captured = calendarValue(series);
      const opts = calendarRecord(options, ['idempotencyKey', 'signal']), key = calendarKey(opts.idempotencyKey);
      const auth = await admit(opts.signal as AbortSignal | undefined);
      return runManagedCalendarOperatorAcceptance(logging, request, auth, () => persistence.createSeries(auth, captured, key, review));
    },
    receipt(key, options) {
      return project<CalendarSeriesPlanStatus | null>('calendar.series.plan', { requestId: calendarKey(key) }, options?.signal);
    },
    get(id, options) {
      return project<CalendarTimedSeriesSourceView>('calendar.series.source', { id: calendarKey(id) }, options?.signal);
    },
    editOne(intent, options) { return edits.editOne(calendarKey(options.idempotencyKey), calendarValue(intent), options.signal); },
    reconcile(intent, options) { return edits.reconcile(calendarKey(options.idempotencyKey), calendarValue(intent), options.signal); },
  });
}
