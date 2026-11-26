/** Private native composition over the existing Calendar owner pass, single
 * Jobs hydrator and fixed Torrent graph. Never an app callback or new timer. */
import { serviceDataScopeKey } from '../auth/service-data-scope';
import { JobsError } from '../jobs/error';
import type { JobAdmission } from '../jobs/model';
import type { JobsService } from '../jobs/service';
import type { SourceJobs } from '../jobs/source-service';
import { createTrustedJobSource } from '../jobs/source-authority';
import { jobSourceId, jobSourcePrincipal, type JobSourceRegistration } from '../jobs/source-model';
import { workflowDeferredStarts } from '../workflows/workflow-deferred-start-bridge';
import type { WorkflowService } from '../workflows/workflow-service';
import type { StepContext } from '../workflows/types';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import type { CalendarSeriesHorizonCoordinatorLane } from './integration-coordinator';
import type { CalendarIntegrationOwner } from './integration-runtime';
import type { CalendarRuntime } from './runtime';
import { calendarSeriesHorizonSourceIdentity, normalizeCalendarSeriesHorizonJobInput, type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { CALENDAR_SERIES_HORIZON_JOB, CALENDAR_SERIES_HORIZON_WORKFLOW, calendarSeriesHorizonSourceContract,
  executeCalendarSeriesHorizonJob } from './series-horizon-jobs';
import { normalizeCalendarSeriesHorizonPlanningPolicy, runCalendarSeriesHorizonEnrollmentTurn,
  type CalendarSeriesHorizonPlanningPolicy } from './series-horizon-enrollment';
import type { CalendarSeriesHorizonEnrollment, CalendarSeriesHorizonEnrollmentOptions } from './series-horizon-enrollment-store';
import { calendarHash, calendarJson } from './validation';

interface Dependencies {
  runtime(): Pick<CalendarRuntime, 'forSeriesHorizonEnrollment' | 'forSeriesOwner' | 'readSeriesForwardSource' | 'runSeriesHorizonSlice'>;
  readonly jobs: Pick<JobsService, 'forSource'>;
  readonly workflows: WorkflowService;
  readonly policy: CalendarSeriesHorizonPlanningPolicy;
  readonly policyGeneration: string;
  readonly signal: AbortSignal;
  now?(): number;
}
const pinInput = normalizeCalendarSeriesHorizonJobInput({
  kind: 'calendar-series-horizon-v1', seriesId: 'calendar-horizon-pin', slice: 0, createdAtMs: 0, dueAtMs: 0, expiresAtMs: 1,
  frontier: { headId: 'horizon-pin-head', headRevision: 1, progressDigest: '0'.repeat(64),
    viewId: 'horizon-pin-view', pointerRevision: 1, contentRevision: 1, exceptionRevision: 0 },
  window: { runId: 'horizon-pin-run', sourcePublicationId: 'horizon-pin-publication', nominalFrom: '1970-01-02',
    nominalUntil: '1970-01-03', windowFromMs: 86_400_000, windowUntilMs: 2 * 86_400_000 },
});
function equal(left: unknown, right: unknown) { return calendarJson(left) === calendarJson(right); }
function notReady(): never { throw new JobsError('JOBS_NOT_READY'); }

export function createCalendarSeriesHorizonIntegration(deps: Dependencies) {
  const policy = normalizeCalendarSeriesHorizonPlanningPolicy(deps.policy), clock = deps.now ?? calendarNow;
  if (!/^[a-f0-9]{64}$/.test(deps.policyGeneration) || !(deps.signal instanceof AbortSignal)) throw new CalendarError('CALENDAR_CONFIG_INVALID');
  const bridge = workflowDeferredStarts(deps.workflows);
  const policyVersion = calendarHash(['calendar-native-horizon-policy-v1', deps.policyGeneration, policy]);
  const contract = (owner: CalendarIntegrationOwner) => {
    const sourceId = jobSourceId(calendarSeriesHorizonSourceIdentity(owner.owner));
    const pin = bridge.pinRegistered(bridge.system({ principal: jobSourcePrincipal(sourceId), scope: owner.scope,
      reason: 'Fixed native Calendar horizon graph' }), CALENDAR_SERIES_HORIZON_WORKFLOW, pinInput, 1);
    return calendarSeriesHorizonSourceContract(owner.owner, policyVersion, pin);
  };
  const inspect: CalendarSeriesHorizonCoordinatorLane['inspect'] = async (owner, selection, admitted) => {
    const runtime = deps.runtime(), store = runtime.forSeriesHorizonEnrollment(owner.owner);
    const signal = AbortSignal.any([owner.signal, admitted.signal, deps.signal]);
    const current = () => { signal.throwIfAborted(); owner.assertCurrent(); admitted.assertCurrent(); signal.throwIfAborted(); };
    const confirm = async () => { current(); await admitted.confirmCurrent(); current(); };
    const noFresh = (): never => { throw new CalendarError('CALENDAR_FORBIDDEN'); };
    current();
    const { inspectCalendarSeriesHorizon } = await import('./series-horizon-review');
    current();
    return inspectCalendarSeriesHorizon({ store, openNativeEvidence: () => runtime.forSeriesOwner(owner.owner, {
      signal, assertCurrent: current, assertFresh: noFresh,
    }), async inspectJobs(retained) {
      current();
      const { inspectCalendarSeriesHorizonJobs } = await import('./series-horizon-review-jobs');
      current();
      const source = contract(owner);
      // A cold, request-bound handle can only read original evidence. It is
      // not attached to the Jobs hydrator or exposed to the investigator.
      const jobs = deps.jobs.forSource(createTrustedJobSource({ ...source, definition: CALENDAR_SERIES_HORIZON_JOB, scope: owner.scope, signal,
        assertOwnerCurrent: current, async confirmOwnerCurrent() { await owner.verify({ signal, assertCurrent: current }); await confirm(); },
        assertEligible: noFresh, confirmEligible: noFresh }));
      return inspectCalendarSeriesHorizonJobs({ jobs, source, scope: owner.scope,
        inspectInstance: (id, scope) => deps.workflows.getInstance(id, scope) }, retained, { signal, assertCurrent: current });
    } }, selection, { signal, assertCurrent: current, confirmCurrent: confirm });
  };
  const bind = (owner: CalendarIntegrationOwner, state: {
    readonly signal: AbortSignal; assertCurrent(): void; assertFresh(): void;
  }) => {
    const runtime = deps.runtime(), store = runtime.forSeriesHorizonEnrollment(owner.owner);
    const lifetime = AbortSignal.any([owner.signal, state.signal, deps.signal]), identity = calendarSeriesHorizonSourceIdentity(owner.owner), sourceId = jobSourceId(identity);
    const current = () => { lifetime.throwIfAborted(); owner.assertCurrent(); state.assertCurrent(); store.assertCurrent(); lifetime.throwIfAborted(); };
    const fresh = () => { current(); state.assertFresh(); current(); };
    current();
    const source = contract(owner), pin = source.workflow;
    const activationKey = calendarHash(['calendar-horizon-activate-v1', sourceId, calendarHash(source)]);
    const handle = deps.jobs.forSource(createTrustedJobSource({ ...source, definition: CALENDAR_SERIES_HORIZON_JOB, scope: owner.scope, signal: lifetime,
      assertOwnerCurrent: current, async confirmOwnerCurrent() { await owner.verify({ signal: lifetime, assertCurrent: current }); current(); },
      assertEligible: fresh, async confirmEligible() { fresh(); } }));
    const options = (signal: AbortSignal, guard: () => void = current): CalendarSeriesHorizonEnrollmentOptions => {
      const combined = AbortSignal.any([lifetime, signal]);
      return { signal: combined, assertCurrent() { combined.throwIfAborted(); guard(); combined.throwIfAborted(); } };
    };
    const policyHash = calendarHash(source);
    const requireRegistration = (registration: JobSourceRegistration | null): JobSourceRegistration => {
      if (!registration || registration.state !== 'active' || registration.id !== sourceId || registration.policyHash !== policyHash) {
        throw new JobsError('JOBS_AUTHORITY_RETIRED');
      }
      return registration;
    };
    const attach = async (registration: JobSourceRegistration, admitted: CalendarSeriesHorizonEnrollmentOptions) => {
      admitted.assertCurrent();
      const hydration = handle.hydration;
      if (!hydration) return notReady();
      if (!hydration.inspect().attached) await hydration.attach({ originalActivateKey: activationKey, expectedRegistration: registration, pinInput, signal: admitted.signal });
      admitted.assertCurrent();
    };
    const ensure = async (admitted: CalendarSeriesHorizonEnrollmentOptions) => {
      admitted.assertCurrent();
      let retained = await handle.registration.get();
      admitted.assertCurrent();
      if (!retained) {
        // Exact fixed CAS key. Recovery may reconcile an already accepted
        // activation; it must not create a new generation for the same source.
        try { retained = await handle.registration.activate({ expectedRevision: 0, idempotencyKey: activationKey, pinInput, signal: admitted.signal }); }
        catch (error) {
          admitted.assertCurrent();
          if (!(error instanceof JobsError) || error.code !== 'JOBS_OUTCOME_UNKNOWN') throw error;
          retained = await handle.registration.reconcile(activationKey, { signal: admitted.signal });
          if (!retained) throw error;
        }
        admitted.assertCurrent();
      }
      await attach(requireRegistration(retained), admitted);
    };
    const proveIntent = async (work: CalendarSeriesHorizonJobInput, admitted: CalendarSeriesHorizonEnrollmentOptions) => {
      admitted.assertCurrent();
      const original = await store.read<CalendarSeriesHorizonEnrollment | null>({ kind: 'intent', runId: work.window.runId }, admitted);
      admitted.assertCurrent();
      if (!original || !equal(original.input, { ...work, slice: 0 }) || original.registration.id !== sourceId
        || original.registration.policyHash !== policyHash) return notReady();
      return original;
    };
    return Object.freeze({
      sourceId, jobs: handle,
      async run(signal: AbortSignal) {
        const admitted = options(signal, fresh);
        admitted.assertCurrent();
        const next = await store.read<number | null>({ kind: 'next', leadMs: policy.leadMs }, admitted);
        admitted.assertCurrent();
        if (next === null || next > clock()) return;
        await ensure(admitted);
        return runCalendarSeriesHorizonEnrollmentTurn({ store, jobs: handle, policy, now: clock,
          readForward: (window, opts) => runtime.readSeriesForwardSource(owner.owner, window, opts),
        }, { signal: admitted.signal });
      },
      async hydrate(admission: JobAdmission, signal: AbortSignal) {
        const admitted = options(signal, fresh);
        admitted.assertCurrent();
        if (admission.scopeId !== serviceDataScopeKey(owner.scope) || admission.definition !== CALENDAR_SERIES_HORIZON_JOB.name
          || admission.definitionVersion !== CALENDAR_SERIES_HORIZON_JOB.version || admission.definitionHash !== CALENDAR_SERIES_HORIZON_JOB.fingerprint
          || admission.source?.id !== sourceId || admission.source.policyHash !== policyHash || !equal(admission.workflow, pin)) return notReady();
        const work = normalizeCalendarSeriesHorizonJobInput(admission.input), retained = await proveIntent(work, admitted);
        const currentRegistration = requireRegistration(await handle.registration.get());
        admitted.assertCurrent();
        if (!equal(currentRegistration, retained.registration) || currentRegistration.generation !== admission.source.generation
          || admission.timing.kind !== 'once' || Date.parse(admission.timing.at) !== work.dueAtMs
          || admission.timing.maxLatenessMs !== work.expiresAtMs - work.dueAtMs - 1) return notReady();
        // Hydration holds a Jobs dispatch gate. Only attach the known original
        // registration; never activate, enroll or schedule on this lane.
        await attach(currentRegistration, admitted);
        return true;
      },
      execute(context: StepContext) {
        const signal = context.signal;
        if (!(signal instanceof AbortSignal)) throw new CalendarError('CALENDAR_FORBIDDEN');
        const schedules: SourceJobs['schedules'] = { ...handle.schedules, async create(...args) {
          const admitted = options(signal, fresh);
          admitted.assertCurrent();
          // A recovered Torrent instance can outlive the old resident cell.
          // Only attach the immutable original registration on this same
          // cell handle; a workflow must never activate a replacement source.
          if (!handle.hydration?.inspect().attached) await attach(requireRegistration(await handle.registration.get()), admitted);
          admitted.assertCurrent();
          return handle.schedules.create(...args);
        } };
        return executeCalendarSeriesHorizonJob({ source, jobs: { ...handle, schedules }, inspect: (id, scope) => deps.workflows.getInstance(id, scope),
          assertCurrent: current, assertFresh: fresh, now: clock, async run(work, attempt) {
            await proveIntent(work, options(attempt.signal, attempt.assertCurrent));
            return runtime.runSeriesHorizonSlice(owner.owner, work, attempt);
          },
        }, context);
      },
    });
  };
  return Object.freeze({
    policyVersion,
    lane: Object.freeze({ leadMs: policy.leadMs, bind, inspect } satisfies CalendarSeriesHorizonCoordinatorLane),
  });
}
