/** Private Guardian facade. Acceptance and native recovery are separate calls. */
import type { ServiceDataScope } from '../auth/service-data-scope';
import { admitCalendarRequest, type CalendarAuthority, type CalendarRequestAuthority } from './authority';
import type { ResolvedCalendarConfig } from './config';
import type { CalendarActor } from './contracts';
import { CalendarError } from './error';
import type { CalendarIntegrationOperatorReadOptions } from './integration-operator';
import type { CalendarSeriesHorizonStopReceipt } from './series-horizon-cutoff';
import type { CalendarSeriesHorizonStopQueueItem } from './series-horizon-stop-queue';
import type { CalendarSeriesHorizonStopSettlement } from './series-horizon-stop-settlement-store';
import { calendarInteger, calendarKey, calendarRecord } from './validation';

interface Selection { readonly seriesId: string; readonly runId: string }
interface Revision {
  readonly expectedEnrollmentRevision: number;
  readonly expectedRunRevision: number | null;
}
interface ReceiptKey { readonly actor: CalendarActor; readonly requestId: string }
export type CalendarSeriesHorizonStopStatus = CalendarSeriesHorizonStopQueueItem
  | (Omit<CalendarSeriesHorizonStopQueueItem, 'calendar' | 'jobs' | 'state' | 'nextAtMs' | 'reviewReason' | 'physicalSettlement'> & Readonly<{
    calendar: CalendarSeriesHorizonStopSettlement['calendar']; jobs: 'observed'; state: 'review'; nextAtMs: null;
    reviewReason: 'physical-settlement-recorded'; physicalSettlement: 'settled'; settlement: CalendarSeriesHorizonStopSettlement;
  }>);
export interface CalendarSeriesHorizonStopNative {
  horizonStopReceipt(scope: ServiceDataScope, input: ReceiptKey, guard: () => void, signal: AbortSignal): Promise<CalendarSeriesHorizonStopReceipt | null>;
  horizonStopRequest(scope: ServiceDataScope, input: ReceiptKey & Selection & Revision, guard: () => void, signal: AbortSignal): Promise<CalendarSeriesHorizonStopReceipt>;
  horizonStopProgress?(scope: ServiceDataScope, input: Selection & { readonly actor: CalendarActor },
    guard: () => void, signal: AbortSignal): Promise<CalendarSeriesHorizonStopStatus | null>;
}
export interface CalendarSeriesHorizonStopRecovery {
  readonly seriesId: string;
  readonly runId: string;
  /** No-run is source-local truth after the durable begin fence. */
  readonly calendar: 'not-started' | 'aborted' | 'cleanup-pending';
  /** Schedule cancellation is admission control, not physical workflow drain. */
  readonly jobs: Readonly<{ observed: number; cancelled: number; started: number; logicalUnsettled: number; physicalSettlement: 'unverified' | 'settled' }>;
  readonly retry: 'not-approved';
}
export interface CalendarSeriesHorizonStopForAuthority {
  readonly receipts: { get(key: string, options?: { readonly signal?: AbortSignal }): Promise<CalendarSeriesHorizonStopReceipt | null> };
  stop(seriesId: string, runId: string, input: Revision & { readonly idempotencyKey: string; readonly signal?: AbortSignal }): Promise<CalendarSeriesHorizonStopReceipt>;
  reconcile(seriesId: string, runId: string, options?: { readonly signal?: AbortSignal }): Promise<CalendarSeriesHorizonStopRecovery>;
  /** Recovery profiles only. Reads retained progress even when Jobs/Torrent is unavailable. */
  status?(seriesId: string, runId: string, options?: { readonly signal?: AbortSignal }): Promise<CalendarSeriesHorizonStopStatus | null>;
}
function signalOf(input: unknown): AbortSignal | undefined {
  if (input !== undefined && !(input instanceof AbortSignal)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return input as AbortSignal | undefined;
}

export function calendarSeriesHorizonStopForAuthority(request: CalendarAuthority, config: Pick<ResolvedCalendarConfig, 'createOwn' | 'manage'>,
  closing: AbortSignal, native: CalendarSeriesHorizonStopNative, recover: (scope: ServiceDataScope, selection: Selection,
    options: CalendarIntegrationOperatorReadOptions) => Promise<CalendarSeriesHorizonStopRecovery>,
  accept: (authority: CalendarRequestAuthority, operation: () => Promise<CalendarSeriesHorizonStopReceipt>) => Promise<CalendarSeriesHorizonStopReceipt>,
  supportsProgress = false,
): CalendarSeriesHorizonStopForAuthority {
  const admission = async (signal?: AbortSignal) => {
    const authority = await admitCalendarRequest(request, config, closing, signal);
    if (!authority.actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
    authority.guard(); return authority;
  };
  const progress = supportsProgress && native.horizonStopProgress?.bind(native);
  if (supportsProgress && !progress) throw new CalendarError('CALENDAR_NOT_READY');
  return Object.freeze({
    receipts: Object.freeze({ async get(key, options) {
      const requestId = calendarKey(key), control = calendarRecord(options === undefined ? {} : options, ['signal']);
      const authority = await admission(signalOf(control.signal));
      const receipt = await native.horizonStopReceipt(authority.scope, { actor: authority.actor, requestId }, authority.guard, authority.signal);
      await authority.confirm(); authority.guard(); return receipt;
    } } satisfies CalendarSeriesHorizonStopForAuthority['receipts']),
    ...(progress ? { async status(seriesId: string, runId: string, options?: { readonly signal?: AbortSignal }) {
      const selection = { seriesId: calendarKey(seriesId), runId: calendarKey(runId) },
        control = calendarRecord(options === undefined ? {} : options, ['signal']);
      const authority = await admission(signalOf(control.signal));
      const result = await progress(authority.scope, { ...selection, actor: authority.actor }, authority.guard, authority.signal);
      await authority.confirm(); authority.guard(); return result;
    } } : {}),
    async stop(seriesId, runId, input) {
      const selection = { seriesId: calendarKey(seriesId), runId: calendarKey(runId) },
        controls = calendarRecord(input, ['idempotencyKey', 'expectedEnrollmentRevision', 'expectedRunRevision', 'signal']);
      const requestId = calendarKey(controls.idempotencyKey), expectedEnrollmentRevision = calendarInteger(controls.expectedEnrollmentRevision, 1),
        expectedRunRevision = controls.expectedRunRevision === null ? null : calendarInteger(controls.expectedRunRevision, 1);
      const authority = await admission(signalOf(controls.signal));
      const command = { ...selection, requestId, expectedEnrollmentRevision, expectedRunRevision, actor: authority.actor };
      let invoked = false, accepted = false;
      try {
        const receipt = await accept(authority, async () => {
          authority.guard(); invoked = true;
          const result = await native.horizonStopRequest(authority.scope, command, authority.guard, authority.signal);
          accepted = true; return result;
        });
        await authority.confirm(); authority.guard(); return receipt;
      } catch (error) {
        if (accepted || invoked && authority.signal.aborted && !(error instanceof CalendarError && error.outcome !== 'unknown')) {
          throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
        }
        throw error;
      }
    },
    async reconcile(seriesId, runId, options) {
      const selection = { seriesId: calendarKey(seriesId), runId: calendarKey(runId) },
        controls = calendarRecord(options === undefined ? {} : options, ['signal']);
      const authority = await admission(signalOf(controls.signal));
      let returned = false;
      try {
        const result = await recover(authority.scope, selection, { signal: authority.signal, assertCurrent: authority.guard, confirmCurrent: authority.confirm });
        returned = true;
        await authority.confirm(); authority.guard(); return result;
      } catch (error) {
        if (returned) throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
        // A local cleanup or Jobs cancellation may already have committed
        // before the next Guardian check. Never turn that into a known denial.
        try { authority.guard(); } catch { throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN'); }
        throw error;
      }
    },
  } satisfies CalendarSeriesHorizonStopForAuthority);
}
