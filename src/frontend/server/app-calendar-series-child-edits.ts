/** Internal managed request composition. Not mounted on normal Calendar
 * routes or projected from request services until selection/coverage is released. */
import { admitCalendarRequest, type CalendarAuthority } from '../../calendar/authority';
import type { ResolvedCalendarConfig } from '../../calendar/config';
import { CalendarError } from '../../calendar/error';
import type { CalendarRuntime } from '../../calendar/runtime';
import type { LoggingRuntime } from '../../logging/logging-runtime';
import type { ZeroAppRuntime } from '../../runtime/zero-app-runtime';
import { createManagedCalendarOperatorAuthority, runManagedCalendarOperatorAcceptance } from './app-calendar-operator-authority';

export function createManagedCalendarSeriesChildEdits(app: ZeroAppRuntime, calendar: CalendarRuntime,
  config: ResolvedCalendarConfig, rawRequest: CalendarAuthority, loggingOwner: LoggingRuntime | null, closing: AbortSignal) {
  const request = createManagedCalendarOperatorAuthority(app, rawRequest, loggingOwner);
  const bind = async (signal?: AbortSignal) => {
    const authority = await admitCalendarRequest(request, config, closing, signal);
    const owner = calendar.integrationOwnerForScope(authority.scope);
    if (!owner) throw new CalendarError('CALENDAR_NOT_FOUND');
    const broker = await calendar.forSeriesChildEdits(owner);
    await authority.confirm();
    return { authority, broker };
  };
  return Object.freeze({
    async editOne(key: string, intent: unknown, signal?: AbortSignal) {
      const { authority, broker } = await bind(signal);
      return runManagedCalendarOperatorAcceptance(loggingOwner, request, authority, () => broker.editOne(authority, key, intent));
    },
    async reconcile(key: string, intent: unknown, signal?: AbortSignal) {
      const { authority, broker } = await bind(signal);
      return broker.reconcile(authority, key, intent);
    },
  });
}
