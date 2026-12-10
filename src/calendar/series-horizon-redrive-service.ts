import { admitCalendarRequest, type CalendarAuthority, type CalendarRequestAuthority } from './authority';
import type { ResolvedCalendarConfig } from './config';
import { CalendarError } from './error';
import type { CalendarRuntime } from './runtime';
import { normalizeCalendarSeriesHorizonRedriveIntent, type CalendarSeriesHorizonRedriveIntent, type CalendarSeriesHorizonRedriveReceipt } from './series-horizon-redrive-store';
import { calendarKey, calendarRecord } from './validation';

interface RedriveOptions { readonly idempotencyKey: string; readonly signal?: AbortSignal }
export interface CalendarSeriesHorizonRedriveForAuthority {
  readonly receipts: { get(key: string, options?: { readonly signal?: AbortSignal }): Promise<CalendarSeriesHorizonRedriveReceipt | null> };
  accept(intent: CalendarSeriesHorizonRedriveIntent, options: RedriveOptions): Promise<CalendarSeriesHorizonRedriveReceipt>;
}
function signalOf(signal: unknown): AbortSignal | undefined {
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return signal as AbortSignal | undefined;
}
export function calendarSeriesHorizonRedriveForAuthority(request: CalendarAuthority, config: Pick<ResolvedCalendarConfig, 'createOwn' | 'manage'>,
  closing: AbortSignal, native: Pick<CalendarRuntime, 'horizonRedriveReceipt' | 'horizonRedriveRequest'>,
  prepare: Parameters<CalendarRuntime['horizonRedriveRequest']>[4],
  accept: (authority: CalendarRequestAuthority, operation: () => Promise<CalendarSeriesHorizonRedriveReceipt>) => Promise<CalendarSeriesHorizonRedriveReceipt>,
): CalendarSeriesHorizonRedriveForAuthority {
  const admit = async (signal?: AbortSignal) => {
    const authority = await admitCalendarRequest(request, config, closing, signal);
    if (!authority.actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
    authority.guard(); return authority;
  };
  return Object.freeze({
    receipts: Object.freeze({ async get(key, options) {
      const requestId = calendarKey(key), controls = calendarRecord(options ?? {}, ['signal']);
      const authority = await admit(signalOf(controls.signal));
      const receipt = await native.horizonRedriveReceipt(authority.scope, { requestId, actor: authority.actor }, authority.guard, authority.signal);
      await authority.confirm(); authority.guard();
      return receipt;
    } } satisfies CalendarSeriesHorizonRedriveForAuthority['receipts']),
    async accept(value, options) {
      const intent = normalizeCalendarSeriesHorizonRedriveIntent(value), controls = calendarRecord(options, ['idempotencyKey', 'signal']);
      const requestId = calendarKey(controls.idempotencyKey), authority = await admit(signalOf(controls.signal));
      let invoked = false, returned = false;
      try {
        const receipt = await accept(authority, async () => {
          authority.guard(); invoked = true;
          const result = await native.horizonRedriveRequest(authority.scope, { requestId, intent, actor: authority.actor },
            authority.guard, authority.signal, prepare);
          returned = true;
          return result;
        });
        await authority.confirm(); authority.guard(); return receipt;
      } catch (error) {
        if (returned || invoked && authority.signal.aborted && !(error instanceof CalendarError && error.outcome !== 'unknown')) {
          throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
        }
        throw error;
      }
    },
  } satisfies CalendarSeriesHorizonRedriveForAuthority);
}
