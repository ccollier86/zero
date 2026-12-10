/** Join physical evidence only for the original cutoff and fixed Jobs keys. */
import { jobOccurrenceId } from '../jobs/model';
import type { SourceJobs } from '../jobs/source-service';
import { jobSourceScheduleId } from '../jobs/source-model';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import type { CalendarSeriesHorizonEnrollment, CalendarSeriesHorizonEnrollmentOptions } from './series-horizon-enrollment-store';
import { CALENDAR_SERIES_HORIZON_MAX_SLICES, calendarSeriesHorizonCreateKey, calendarSeriesHorizonSourceIdentity } from './series-horizon-job-input';
import { calendarSeriesHorizonStopCancelKey, type CalendarSeriesHorizonStopSettlementEvidence,
  type CalendarSeriesHorizonStopSliceFact } from './series-horizon-stop-settlement-store';

export async function attestCalendarSeriesHorizonStop(jobs: Pick<SourceJobs, 'schedules'>, owner: CalendarOwnerRecord,
  retained: CalendarSeriesHorizonEnrollment, calendar: CalendarSeriesHorizonStopSettlementEvidence['calendar'],
  options: CalendarSeriesHorizonEnrollmentOptions): Promise<CalendarSeriesHorizonStopSettlementEvidence | null> {
  const inspect = jobs.schedules.inspectStoppedCreate?.bind(jobs.schedules);
  if (!inspect || !retained.cutoff) throw new CalendarError('CALENDAR_NOT_READY');
  const { input: original, cutoff, registration } = retained, { seriesId } = original, { runId } = original.window;
  const current = () => { options.signal.throwIfAborted(); options.assertCurrent(); options.signal.throwIfAborted(); };
  const facts: CalendarSeriesHorizonStopSliceFact[] = [], instances = new Set<string>(), source = calendarSeriesHorizonSourceIdentity(owner);
  for (let slice = 0; slice < CALENDAR_SERIES_HORIZON_MAX_SLICES; slice++) {
    current();
    const input = slice === 0 ? original : Object.freeze({ ...original, slice });
    const createKey = calendarSeriesHorizonCreateKey(input), cancelKey = calendarSeriesHorizonStopCancelKey(cutoff.receiptId, runId, slice);
    const checked = await inspect(createKey, { signal: options.signal, expectedRegistration: registration, expectedCancelKey: cancelKey,
      expectedInput: { input, at: new Date(input.dueAtMs).toISOString(), maxLatenessMs: input.expiresAtMs - input.dueAtMs - 1 } });
    current();
    if (checked.state === 'create-missing') { facts.push(Object.freeze({ slice, kind: 'create-missing', createKey })); continue; }
    if (checked.state !== 'admission-closed') return null;
    const { receipt, execution } = checked, scheduleId = jobSourceScheduleId(source, createKey);
    if (receipt.id !== scheduleId || receipt.control !== 'cancelled' || receipt.revision !== 2
      || receipt.generation !== 1 || receipt.sourceId !== registration.id || receipt.policyGeneration !== registration.generation) {
      throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    }
    const occurrenceId = jobOccurrenceId(scheduleId, 1, input.dueAtMs);
    if (!execution) { facts.push(Object.freeze({ slice, kind: 'cancelled-no-start', createKey, cancelKey, scheduleId, occurrenceId })); continue; }
    if (execution.scheduleId !== scheduleId || execution.occurrenceId !== occurrenceId || execution.generation !== 1
      || execution.scheduledAt !== input.dueAtMs || execution.sourceId !== registration.id || execution.policyGeneration !== registration.generation
      || execution.policyHash !== registration.policyHash || instances.has(execution.instanceId)) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    if (execution.physicalSettlement !== 'settled' || !['completed', 'failed', 'cancelled'].includes(execution.status)) return null;
    instances.add(execution.instanceId);
    facts.push(Object.freeze({ slice, kind: 'cancelled-settled', createKey, cancelKey, scheduleId, occurrenceId, instanceId: execution.instanceId }));
  }
  current();
  return Object.freeze({ seriesId, runId, receiptId: cutoff.receiptId, calendar, slices: Object.freeze(facts) });
}
