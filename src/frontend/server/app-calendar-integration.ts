/** Native composition only. No request-accessible provider bag. */
import { CalendarError } from '../../calendar/error';
import { CALENDAR_OBSERVATION_JOB, CALENDAR_OBSERVATION_WORKFLOW, CALENDAR_OBSERVATION_WORKFLOW_VERSION,
  CALENDAR_OBSERVATION_SEMANTICS, calendarObservationPinInput, type CalendarObservationExecution, type CalendarObservationRule,
  CALENDAR_REMINDER_JOB, CALENDAR_REMINDER_WORKFLOW, calendarReminderPinInput, type CalendarReminderExecution } from '../../calendar/integration-catalog';
import { createCalendarNativeReminderNoticeDestination } from '../../calendar/integration-native-reminder-notice';
import { createCalendarReminderEmail } from '../../calendar/reminder-email';
import { isEmailDeliveryReady } from '../../email/runtime';
import { assertNotificationEffectSchema } from '../../notifications/notification-effect-schema';
import { calendarRealm } from '../../calendar/realm';
import type { CalendarRuntimeOptions } from '../../calendar/runtime';
import { isCalendarSeriesHorizonCutoffProfile, isCalendarSeriesHorizonRecoveryProfile, isCalendarSeriesHorizonSettlementProfile,
  type CalendarSeriesHorizonProfile } from '../../calendar/series-native-profile';
import type { CalendarSeriesHorizonRedriveForAuthority } from '../../calendar/series-horizon-redrive-service';
import { calendarSeriesHorizonStopForAuthority, type CalendarSeriesHorizonStopForAuthority } from '../../calendar/series-horizon-stop-service';
import type { CalendarSeriesHorizonPlanningPolicy } from '../../calendar/series-horizon-enrollment';
import { CALENDAR_SERIES_HORIZON_JOB, CALENDAR_SERIES_HORIZON_WORKFLOW, type CalendarSeriesHorizonJobResult } from '../../calendar/series-horizon-jobs';
import { calendarSeriesHorizonReviewForAuthority, type CalendarSeriesHorizonReviewForAuthority } from '../../calendar/series-horizon-review-service';
import type { StepContext } from '../../workflows/types';
import { calendarHash } from '../../calendar/validation';
import { CalendarIntegrationCoordinator } from '../../calendar/integration-coordinator';
import type { CalendarAuthority } from '../../calendar/authority';
import type { CalendarIntegrationNativeOperations } from '../../calendar/integration-operator';
import { calendarIntegrationInspectionForAuthority, type CalendarIntegrationInspectionForAuthority } from '../../calendar/integration-operator-service';
import { calendarIntegrationOperatorRequestsForAuthority, type CalendarIntegrationScopedOperatorRequests } from '../../calendar/integration-operator-request-service';
import { createManagedCalendarOperatorAuthority, runManagedCalendarOperatorAcceptance } from './app-calendar-operator-authority';
import type { ResolvedJobsConfig } from '../../jobs/config';
import { JobDefinitionCatalog } from '../../jobs/definition';
import { emitPlatformEventTo } from '../../observability/sink';
import { ZERO_OBSERVABILITY_RUNTIME, ZERO_WORKFLOW_SERVICE, ZERO_SYSTEM_DB, ZERO_NOTIFICATION_SERVICE, ZERO_EMAIL_RUNTIME, ZERO_AUTH_STORE } from '../../runtime/service-keys';
import type { SchedulerService } from '../../scheduler/scheduler-service';
import { workflowDeferredStarts } from '../../workflows/workflow-deferred-start-bridge';
import type { WorkflowService } from '../../workflows/workflow-service';
import { prepareManagedCalendarCore, type ManagedCalendarCoreOwner, type ManagedCalendarInput, type ManagedCalendarProviderOwner } from './app-calendar';
import type { ManagedJobsOwner } from './app-jobs';

/** @internal Compose the exact branded source-only definition before preparing
 * Jobs. An authored same-name entry, even an equivalent clone, is a collision.
 * Reusing an already-composed native catalog is harmless and keeps its identity.
 */
export function withManagedCalendarObservationJobs(config: ResolvedJobsConfig): ResolvedJobsConfig {
  const definitions = config.catalog.list();
  if (definitions.some(definition => definition.name === CALENDAR_OBSERVATION_JOB.name && definition !== CALENDAR_OBSERVATION_JOB)) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  if (definitions.includes(CALENDAR_OBSERVATION_JOB)) return config;
  return Object.freeze({ ...config, catalog: new JobDefinitionCatalog([...definitions, CALENDAR_OBSERVATION_JOB]) });
}

/** Fixed native catalog, deliberately not installed for an ordinary app. */
export function withManagedCalendarHorizonJobs(config: ResolvedJobsConfig): ResolvedJobsConfig {
  const base = withManagedCalendarObservationJobs(config), definitions = base.catalog.list();
  if (definitions.some(definition => definition.name === CALENDAR_SERIES_HORIZON_JOB.name && definition !== CALENDAR_SERIES_HORIZON_JOB)) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  if (definitions.includes(CALENDAR_SERIES_HORIZON_JOB)) return base;
  return Object.freeze({ ...base, catalog: new JobDefinitionCatalog([...definitions, CALENDAR_SERIES_HORIZON_JOB]) });
}

export function withManagedCalendarReminderJobs(config: ResolvedJobsConfig): ResolvedJobsConfig {
  const base = withManagedCalendarObservationJobs(config), definitions = base.catalog.list();
  if (definitions.some(definition => definition.name === CALENDAR_REMINDER_JOB.name && definition !== CALENDAR_REMINDER_JOB)) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  if (definitions.includes(CALENDAR_REMINDER_JOB)) return base;
  return Object.freeze({ ...base, catalog: new JobDefinitionCatalog([...definitions, CALENDAR_REMINDER_JOB]) });
}

export interface ManagedCalendarIntegrationOwner extends CalendarObservationExecution, CalendarReminderExecution {
  /** Private branded horizon workflow handler; absent on the ordinary profile. */
  executeHorizon?(context: StepContext): Promise<CalendarSeriesHorizonJobResult>;
  /** Private, current-scope manager observation. No browser/request route. */
  horizonReviewForAuthority?(request: CalendarAuthority): CalendarSeriesHorizonReviewForAuthority;
  horizonControlsForAuthority?(request: CalendarAuthority): CalendarSeriesHorizonStopForAuthority;
  horizonRedriveForAuthority?(request: CalendarAuthority): CalendarSeriesHorizonRedriveForAuthority;
  readonly coordinator: CalendarIntegrationCoordinator;
  /** Private native controls only; NOT a request provider or public route. */
  readonly operations: CalendarIntegrationNativeOperations;
  /** Guardian-managed read-only projection; no mutating operator access. */
  inspectionForAuthority(request: CalendarAuthority): CalendarIntegrationInspectionForAuthority;
  /** Private factory behind scoped operations. Only redacted, actor-authorized facts leave the service. */
  operatorForAuthority(request: CalendarAuthority): CalendarIntegrationScopedOperatorRequests;
  /** Call after Torrent publication and BEFORE enabling Jobs automatic wakes. */
  start(scheduler: SchedulerService): Promise<void>;
  /** Exactly the Jobs owner's shared close, not an independent Calendar close. */
  close(): Promise<void>;
}

/** @internal Called only from the unsealed native beforeRecovery factory, after
 * dormant Jobs preparation. The exact unpublished Workflow owner supplies fixed
 * pins and scoped inspection; no published-service lookup or recovery wait runs.
 * Caller seals Jobs dependencies before allowing recovery, then starts this owner
 * after publication. Disabled/core Calendar composition remains independent.
 */
export async function prepareManagedCalendarIntegration(input: ManagedCalendarInput & {
  readonly workflows: WorkflowService;
  readonly jobs: ManagedJobsOwner;
  readonly rules: readonly CalendarObservationRule[];
  readonly nativeHorizons?: {
    readonly policy: CalendarSeriesHorizonPlanningPolicy;
    readonly series: NonNullable<CalendarRuntimeOptions['series']> & { readonly profile: CalendarSeriesHorizonProfile };
  };
}): Promise<ManagedCalendarIntegrationOwner | null> {
  const calendarConfig = input.config.calendar;
  if (!calendarConfig) return null;
  const { jobs, workflows, runtime } = input;
  let core: ManagedCalendarCoreOwner | null = null;
  let provider: ManagedCalendarProviderOwner | null = null;
  let preparation: Promise<ManagedCalendarCoreOwner | null> | null = null;
  let coordinator: CalendarIntegrationCoordinator | undefined;
  let removeHydrator: (() => void) | undefined;
  const construction = new AbortController();
  const horizonLifetime = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, construction.signal]) : construction.signal;
  const failuresAfter = async (label: string, operations: readonly (() => void | Promise<void>)[]) => {
    const failures: unknown[] = [];
    for (const operation of operations) try { await operation(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, label);
  };
  try {
    signal.throwIfAborted();
    if (!input.config.jobs || input.config.workflows === false) throw new CalendarError('CALENDAR_NOT_READY');
    jobs.assertDependency(workflows, CALENDAR_OBSERVATION_JOB);
    const bridge = workflowDeferredStarts(workflows);
    const horizonSetup = input.nativeHorizons;
    const reminders = calendarConfig.reminders;
    const mail = reminders && reminders.rules.some(rule => rule.channel === 'email') ? (() => {
      const system = runtime.require(ZERO_SYSTEM_DB), email = runtime.require(ZERO_EMAIL_RUNTIME);
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (runtime.get(ZERO_EMAIL_RUNTIME) !== email || runtime.get(ZERO_SYSTEM_DB) !== system
          || !isEmailDeliveryReady(email) || ['console', 'memory', 'noop'].includes(email.provider.name)) {
          throw new CalendarError('CALENDAR_NOT_READY');
        }
      };
      assertCurrent();
      return createCalendarReminderEmail({ system, email, assertCurrent,
        eligible(owner, userId) {
          if (!core?.directory) throw new CalendarError('CALENDAR_NOT_READY');
          runtime.require(ZERO_AUTH_STORE).assertCurrentUserProfilePolicy();
          return core.directory.resolve(owner.scope, [{ kind: 'guardian-user', userId }])[0]?.availability === 'available';
        },
      });
    })() : undefined;
    if (reminders) {
      if (input.rules.length || horizonSetup?.series.profile !== 'managed-v1' || reminders.mode === 'active'
        && (!calendarConfig.participants || !calendarConfig.timezone)) throw new CalendarError('CALENDAR_CONFIG_INVALID');
      jobs.assertDependency(workflows, CALENDAR_REMINDER_JOB);
      assertNotificationEffectSchema(runtime.require(ZERO_SYSTEM_DB));
      runtime.require(ZERO_NOTIFICATION_SERVICE);
    }
    const horizon = horizonSetup ? await (async () => {
      jobs.assertDependency(workflows, CALENDAR_SERIES_HORIZON_JOB);
      const { createCalendarSeriesHorizonIntegration } = await import('../../calendar/series-horizon-integration');
      signal.throwIfAborted();
      return createCalendarSeriesHorizonIntegration({ policy: horizonSetup.policy, policyGeneration: horizonSetup.series.transport.writerPolicy.policyGeneration,
        ...(isCalendarSeriesHorizonCutoffProfile(horizonSetup.series.profile) ? { cutoffs: true } : {}),
        ...(isCalendarSeriesHorizonRecoveryProfile(horizonSetup.series.profile) ? { unattendedStops: true } : {}),
        ...(isCalendarSeriesHorizonSettlementProfile(horizonSetup.series.profile) ? { attestPhysicalStops: true } : {}),
        ...(horizonSetup.series.profile === 'horizon-redrive-v1' || horizonSetup.series.profile === 'managed-v1' ? { redrive: true } : {}),
        signal: horizonLifetime.signal, jobs: jobs.service, workflows, runtime: () => {
          if (!provider) throw new CalendarError('CALENDAR_NOT_READY');
          return provider.persistence;
        },
      });
    })() : undefined;
    coordinator = new CalendarIntegrationCoordinator({ rules: input.rules,
      ...(reminders ? { reminders: {
        rules: reminders.rules.map(({ id, version, channel, dueOffsetMs, maxLatenessMs }) => ({ id, version, channel, dueOffsetMs, maxLatenessMs,
          recipientPolicyHash: calendarHash(['calendar-participants-v1', calendarConfig.participants]) })),
        pin: owner => bridge.pinRegistered(bridge.system({ principal: 'calendar:reminder:catalog',
          reason: 'Fixed native Calendar participant notice', scope: owner.scope }), CALENDAR_REMINDER_WORKFLOW, calendarReminderPinInput(), 1),
        destination(owner) {
          const system = runtime.require(ZERO_SYSTEM_DB), notifications = runtime.require(ZERO_NOTIFICATION_SERVICE);
          const notices = createCalendarNativeReminderNoticeDestination({ system, notifications, scope: owner.scope, ownerId: owner.owner.owner_id,
            assertCurrent() {
              owner.assertCurrent();
              if (runtime.get(ZERO_SYSTEM_DB) !== system || runtime.get(ZERO_NOTIFICATION_SERVICE) !== notifications) {
                throw new CalendarError('CALENDAR_NOT_READY');
              }
            },
            isRecipientCurrent(userId) {
              if (!core?.directory || reminders.mode !== 'active') throw new CalendarError('CALENDAR_NOT_READY');
              return core.directory.resolve(owner.scope, [{ kind: 'guardian-user', userId }])[0]?.availability === 'available';
            } });
          return mail ? { ...notices, email: mail.dispatch } : notices;
        },
      } } : {}),
      owner: record => {
        if (!provider) throw new CalendarError('CALENDAR_NOT_READY');
        return provider.persistence.forIntegrationOwner(record);
      },
      discover: ({ after, limit, signal }) => {
        signal.throwIfAborted();
        if (!provider) throw new CalendarError('CALENDAR_NOT_READY');
        return provider.persistence.integrationOwnerPage({ ...(after === undefined ? {} : { after }), limit });
      },
      resolveOwner: scope => {
        if (!provider) throw new CalendarError('CALENDAR_NOT_READY');
        return provider.persistence.integrationOwnerForScope(scope);
      },
      refreshWake: (record, failure, horizonLeadMs) => {
        if (!provider) throw new CalendarError('CALENDAR_NOT_READY');
        return provider.persistence.refreshIntegrationWake(record, failure, horizonLeadMs);
      },
      wakeCatalog: () => {
        if (!provider) throw new CalendarError('CALENDAR_NOT_READY');
        return provider.persistence.integrationWakeCatalog();
      },
      pin: owner => bridge.pinRegistered(bridge.system({ principal: 'calendar:observation:catalog',
        reason: 'Fixed native Calendar observation graph', scope: owner.scope }),
      CALENDAR_OBSERVATION_WORKFLOW, calendarObservationPinInput(), CALENDAR_OBSERVATION_WORKFLOW_VERSION),
      jobs: jobs.service,
      ...(horizon ? { horizons: horizon.lane } : {}),
      inspect: (id, scope) => workflows.getInstance(id, scope),
      onFailure: code => emitPlatformEventTo(runtime.require(ZERO_OBSERVABILITY_RUNTIME), {
        level: 'warn', category: 'calendar', code: 'calendar.integration.retry',
        message: 'Native Calendar integration requires reconciliation.', metadata: { failureCode: code },
      }),
    });
    const selected = coordinator;
    removeHydrator = jobs.service.bindNativeSourceHydrator((scope, admission, sourceSignal) => selected.hydrateSource(scope, admission, sourceSignal));
    jobs.attachDependency({
      quiesce() {
        // Retire the facade and construction before cancelling native intake.
        construction.abort(new CalendarError('CALENDAR_NOT_READY'));
        removeHydrator?.();
        provider?.quiesce(); selected.quiesce();
      },
      async drainIntake() {
        // A source/runtime factory can ignore cancellation. Wait for its exact
        // physical preparation before any shared provider is allowed to close.
        await preparation?.catch(() => undefined);
        await failuresAfter('Managed Calendar intake shutdown failed.', [
          () => selected.drain(), () => selected.drainPhysicalIntake(),
          async () => { await provider?.drainFacade(); },
        ]);
      },
      async drainEvidence() {
        // Torrent logical stop and physical drain happen first in the Jobs
        // owner. Join raw evidence bodies even if bounded pool close rejected.
        await failuresAfter('Managed Calendar evidence shutdown failed.', [
          () => selected.closeEvidence(), () => selected.drainPhysicalEvidence(),
          async () => { await mail?.close(); },
        ]);
      },
      async closeProvider() { horizonLifetime.abort(); await provider?.closeProvider(); },
    });
    const operatorForAuthority = (request: CalendarAuthority) => {
      if (!core) throw new CalendarError('CALENDAR_NOT_READY');
      const prepared = core, authority = createManagedCalendarOperatorAuthority(runtime, request, prepared.logging);
      return calendarIntegrationOperatorRequestsForAuthority(authority, calendarConfig, signal, {
        native: { inspect: selected.inspect.bind(selected), reactivationPolicy: selected.reactivationPolicy.bind(selected) },
        broker: prepared.persistence,
        accept: (context, operation) => runManagedCalendarOperatorAcceptance(prepared.logging, authority, context, operation),
      });
    };
    let manager: ManagedCalendarIntegrationOwner | undefined;
    preparation = prepareManagedCalendarCore({ ...input, signal }, { source: () => selected.source, closeWith: jobs.close, integrationWake: true,
      ...(horizonSetup?.series.profile === 'managed-v1' && calendarConfig.recurrence ? {
        horizons(request: CalendarAuthority) {
          const review = manager?.horizonReviewForAuthority?.(request), controls = manager?.horizonControlsForAuthority?.(request);
          const recovery = manager?.horizonRedriveForAuthority?.(request);
          if (!review || !controls?.status || !recovery) throw new CalendarError('CALENDAR_NOT_READY');
          return Object.freeze({ get: review.get, stop: controls.stop, status: controls.status, reconcile: controls.reconcile,
            stopReceipt: controls.receipts.get, redrive: recovery.accept, redriveReceipt: recovery.receipts.get });
        },
      } : {}),
      ...(reminders ? { operatorForAuthority } : {}),
      ...(horizonSetup ? { series: horizonSetup.series } : {}),
      retainProvider: owner => { provider = owner; } });
    core = await preparation;
    signal.throwIfAborted();
    if (!core) throw new CalendarError('CALENDAR_NOT_READY');
    const operations = Object.freeze<CalendarIntegrationNativeOperations>({
      inspect: (scope, options) => selected.inspect(scope, options),
      retire: (scope, options) => selected.retire(scope, options),
      reactivate: (scope, options) => selected.reactivate(scope, options),
    });
    const prepared = core;
    const redriveFacade = horizon?.prepareRedrive
      ? (await import('../../calendar/series-horizon-redrive-service')).calendarSeriesHorizonRedriveForAuthority : undefined;
    signal.throwIfAborted();
    return manager = Object.freeze({ coordinator: selected,
      operations,
      inspectionForAuthority: (request: CalendarAuthority) => calendarIntegrationInspectionForAuthority(operations,
        createManagedCalendarOperatorAuthority(runtime, request, prepared.logging), calendarConfig, signal),
      operatorForAuthority,
      execute: (context: Parameters<CalendarObservationExecution['execute']>[0]) => selected.execute(context),
      executeReminder: (context: Parameters<CalendarReminderExecution['executeReminder']>[0]) => selected.executeReminder(context),
      ...(horizon ? { executeHorizon: (context: StepContext) => selected.executeHorizon(context),
        horizonReviewForAuthority: (request: CalendarAuthority) => calendarSeriesHorizonReviewForAuthority(selected,
          createManagedCalendarOperatorAuthority(runtime, request, prepared.logging), calendarConfig, signal) } : {}),
      ...(isCalendarSeriesHorizonCutoffProfile(horizonSetup?.series.profile) ? { horizonControlsForAuthority(request: CalendarAuthority) {
        const authority = createManagedCalendarOperatorAuthority(runtime, request, prepared.logging);
        return calendarSeriesHorizonStopForAuthority(authority, calendarConfig, signal, prepared.persistence, selected.reconcileHorizonStop.bind(selected),
          (context, operation) => runManagedCalendarOperatorAcceptance(prepared.logging, authority, context, operation),
          isCalendarSeriesHorizonRecoveryProfile(horizonSetup?.series.profile));
      } } : {}),
      ...(redriveFacade && horizon?.prepareRedrive ? { horizonRedriveForAuthority(request: CalendarAuthority) {
        const authority = createManagedCalendarOperatorAuthority(runtime, request, prepared.logging);
        return redriveFacade(authority, calendarConfig, signal, prepared.persistence, horizon.prepareRedrive!,
          (context, operation) => runManagedCalendarOperatorAcceptance(prepared.logging, authority, context, operation));
      } } : {}),
      async start(scheduler: SchedulerService) {
        const assertPublished = () => {
          if (runtime.get(ZERO_WORKFLOW_SERVICE) !== workflows) throw new CalendarError('CALENDAR_NOT_READY');
          bridge.assertRuntimeCurrent();
        };
        assertPublished();
        const configurationStamp = calendarHash({ coordinator: selected.configurationStamp(),
          realm: horizonSetup?.series.transport.writerPolicy.realmFingerprint ?? calendarRealm.fingerprint,
          semantics: CALENDAR_OBSERVATION_SEMANTICS,
          graph: bridge.registeredCatalogStamp(CALENDAR_OBSERVATION_WORKFLOW, CALENDAR_OBSERVATION_WORKFLOW_VERSION),
          ...(reminders ? { reminder: bridge.registeredCatalogStamp(CALENDAR_REMINDER_WORKFLOW, 1) } : {}),
          ...(horizon ? { horizon: { policy: horizon.policyVersion, graph: bridge.registeredCatalogStamp(CALENDAR_SERIES_HORIZON_WORKFLOW, 1) } } : {}),
        });
        await prepared.persistence.prepareIntegrationWakes(configurationStamp, Date.now(), assertPublished, signal);
        assertPublished();
        await selected.start(scheduler);
        try { assertPublished(); }
        catch (error) {
          // Publication can retire while startup awaits another native writer.
          // Fence fresh eligibility, retaining original receipt/evidence paths.
          try { selected.quiesce(); }
          catch (cleanup) { throw new AggregateError([error, cleanup], 'Calendar publication retired during startup and wake cleanup failed.'); }
          throw error;
        }
      },
      close: jobs.close,
    });
  } catch (error) {
    horizonLifetime.abort();
    // This factory never seals/admit recovery itself. Cancellation is legal
    // only before the caller seals; it must not recursively stop that caller's
    // Workflow initializer. A concurrently initiated shared close still owns
    // the same physical joins; recursively awaiting it here could deadlock the
    // Workflow stop that is already joining this dependency-preparation hook.
    const failures: unknown[] = [error];
    try { removeHydrator?.(); } catch (cleanup) { failures.push(cleanup); }
    try { await jobs.cancelPreparation(); } catch (cleanup) {
      failures.push(cleanup);
      // cancelPreparation is forbidden once shared close/sealing began. Do not
      // infer that recovery was absent from the dormant Jobs runner's state.
    }
    if (failures.length > 1) throw new AggregateError(failures, 'Managed Calendar integration preparation and cleanup failed.');
    throw error;
  }
}
