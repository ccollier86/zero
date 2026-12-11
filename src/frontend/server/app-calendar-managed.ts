/** One native Calendar/Jobs attachment per recovered Torrent owner. Never
 * republish routes or resolve an activity against a retired generation. */
import { canonicalDatabaseRootIdentity } from '../../databases/database-file';
import { defaultCalendarHorizonPolicy } from '../../calendar/config';
import { CalendarError } from '../../calendar/error';
import { registerCalendarObservationWorkflow, registerCalendarReminderWorkflow } from '../../calendar/integration-catalog';
import { managedCalendarRealm } from '../../calendar/managed-realm';
import { registerCalendarSeriesHorizonWorkflow } from '../../calendar/series-horizon-jobs';
import { createCalendarSeriesNativeTransport } from '../../calendar/series-native-transport';
import { calendarHash } from '../../calendar/validation';
import type { SchedulerService } from '../../scheduler/scheduler-service';
import type { WorkflowRegistry } from '../../workflows/workflow-registry';
import type { WorkflowService } from '../../workflows/workflow-service';
import type { ManagedCalendarInput } from './app-calendar';
import { prepareManagedCalendarIntegration, withManagedCalendarHorizonJobs, withManagedCalendarReminderJobs,
  type ManagedCalendarIntegrationOwner } from './app-calendar-integration';
import { prepareManagedJobs, type ManagedJobsOwner } from './app-jobs';

export function managedCalendarLifecycle(input: ManagedCalendarInput, scheduler: SchedulerService, stop: () => Promise<void>) {
  const calendar = input.config.calendar, jobs = input.config.jobs;
  if (!calendar || !jobs) throw new CalendarError('CALENDAR_CONFIG_INVALID');
  const config = { ...input.config, jobs: withManagedCalendarHorizonJobs(withManagedCalendarReminderJobs(jobs)) };
  const policy = calendar.recurrence || defaultCalendarHorizonPolicy;
  const policyGeneration = calendarHash(['calendar.recurrence.v1', calendar.recurrence, calendar.timezone,
    calendar.manage, calendar.createOwn, calendar.participants]);
  let active: { workflow: WorkflowService; jobs: ManagedJobsOwner; calendar: ManagedCalendarIntegrationOwner } | null = null;
  let routesMounted = false;
  function current() {
    if (!active) throw new CalendarError('CALENDAR_NOT_READY');
    return active.calendar;
  }
  return {
    register(registry: WorkflowRegistry) {
      registerCalendarObservationWorkflow(registry, current);
      registerCalendarReminderWorkflow(registry, current);
      registerCalendarSeriesHorizonWorkflow(registry, context => {
        const handler = current().executeHorizon;
        if (!handler) throw new CalendarError('CALENDAR_NOT_READY');
        return handler(context);
      });
    },
    async prepare(workflow: WorkflowService, { signal }: { signal: AbortSignal }) {
      signal.throwIfAborted();
      if (active) throw new CalendarError('CALENDAR_NOT_READY');
      const transport = createCalendarSeriesNativeTransport({
        rootHash: calendarHash(canonicalDatabaseRootIdentity(calendar.rootDirectory)),
        realmFingerprint: managedCalendarRealm.fingerprint, policyGeneration,
      });
      let owner: ManagedJobsOwner | null = null;
      try {
        owner = await prepareManagedJobs(input.app, input.runtime, config, workflow, stop, routesMounted);
        if (!owner) throw new CalendarError('CALENDAR_NOT_READY');
        const prepared = await prepareManagedCalendarIntegration({ ...input, routesMounted, config, signal,
          workflows: workflow, jobs: owner, rules: [], nativeHorizons: { policy, series: {
            profile: 'managed-v1', transport,
            assertSeriesPolicyCurrent(_scope, generation) {
              signal.throwIfAborted();
              if (!calendar.recurrence || generation !== policyGeneration) throw new CalendarError('CALENDAR_FORBIDDEN');
            },
          } },
        });
        signal.throwIfAborted();
        if (!prepared) throw new CalendarError('CALENDAR_NOT_READY');
        owner.sealDependencies();
        active = { workflow, jobs: owner, calendar: prepared };
        routesMounted = true;
      } catch (error) {
        try { await owner?.retire(); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Calendar owner preparation and retirement failed.'); }
        finally { transport.close(); }
        throw error;
      }
    },
    async start(workflow: WorkflowService) {
      const owner = active;
      if (owner?.workflow !== workflow) throw new CalendarError('CALENDAR_NOT_READY');
      await owner.calendar.start(scheduler);
      if (owner !== active) throw new CalendarError('CALENDAR_NOT_READY');
      owner.jobs.start(scheduler);
    },
    async retire(workflow: WorkflowService) {
      if (active?.workflow !== workflow) return;
      const owner = active;
      active = null;
      await owner.jobs.retire();
    },
  };
}
