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
import { WorkflowError } from '../workflows/workflow-error';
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
import { normalizeCalendarSeriesHorizonPlanningPolicy, planCalendarSeriesHorizon, runCalendarSeriesHorizonEnrollmentTurn, verifyCalendarSeriesHorizonPlanningSource,
  type CalendarSeriesHorizonPlanningPolicy } from './series-horizon-enrollment';
import { calendarSeriesHorizonEnrollmentRunId, type CalendarSeriesHorizonEnrollment, type CalendarSeriesHorizonEnrollmentOptions } from './series-horizon-enrollment-store';
import { calendarSeriesHorizonReplacementId } from './series-horizon-attempt-lineage';
import type { CalendarSeriesHorizonRedriveIntent, CalendarSeriesHorizonRedrivePreparation } from './series-horizon-redrive-store';
import { CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT, type CalendarSeriesHorizonStopQueueItem } from './series-horizon-stop-queue';
import type { CalendarSeriesHorizonStopRecovery } from './series-horizon-stop-service';
import { calendarHash, calendarInteger, calendarJson } from './validation';

interface Dependencies {
  runtime(): Pick<CalendarRuntime, 'forSeriesHorizonEnrollment' | 'forSeriesOwner' | 'readSeriesForwardSource' | 'runSeriesHorizonSlice'>;
  readonly jobs: Pick<JobsService, 'forSource'>;
  readonly workflows: WorkflowService;
  readonly policy: CalendarSeriesHorizonPlanningPolicy;
  readonly policyGeneration: string;
  readonly signal: AbortSignal;
  /** A closed managed 027 profile, not an authored Jobs option. */
  readonly cutoffs?: true;
  /** Private 028 includes durable recovery; older owners retain manual repair. */
  readonly unattendedStops?: true;
  /** Fixed 029 realm with durable physical stop certificates. */
  readonly attestPhysicalStops?: true;
  readonly redrive?: true;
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
const STOP_TURN_LIMIT = 2, STOP_WORKFLOW_GRACE_MS = 60_000, MAX_INSTANT = 8_640_000_000_000_000;

export function createCalendarSeriesHorizonIntegration(deps: Dependencies) {
  const policy = normalizeCalendarSeriesHorizonPlanningPolicy(deps.policy), clock = deps.now ?? calendarNow;
  if (!/^[a-f0-9]{64}$/.test(deps.policyGeneration) || !(deps.signal instanceof AbortSignal) || deps.unattendedStops && !deps.cutoffs
    || deps.attestPhysicalStops && !deps.unattendedStops || deps.redrive && !deps.attestPhysicalStops) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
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
  const recoverOriginal = async (
    owner: CalendarIntegrationOwner, selection: { readonly seriesId: string; readonly runId: string },
    admitted: Parameters<NonNullable<CalendarSeriesHorizonCoordinatorLane['recover']>>[2],
    expectedReceiptId?: string,
    onCalendarObserved?: (state: CalendarSeriesHorizonStopRecovery['calendar']) => void,
  ): Promise<Readonly<{ result: CalendarSeriesHorizonStopRecovery; expiresAtMs: number }>> => {
    if (!deps.cutoffs) throw new CalendarError('CALENDAR_NOT_READY');
    const runtime = deps.runtime(), store = runtime.forSeriesHorizonEnrollment(owner.owner), { signal } = admitted;
    const confirm = async () => { admitted.assertCurrent(); await admitted.confirmCurrent(); admitted.assertCurrent(); };
    const noFresh = (): never => { throw new CalendarError('CALENDAR_FORBIDDEN'); };
    const retained = await store.read<CalendarSeriesHorizonEnrollment | null>({ kind: 'intent', runId: selection.runId }, admitted);
    await confirm();
    if (!retained || retained.input.seriesId !== selection.seriesId) throw new CalendarError('CALENDAR_NOT_FOUND');
    if (!retained.cutoff || retained.input.window.runId !== selection.runId) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    if (expectedReceiptId !== undefined && retained.cutoff.receiptId !== expectedReceiptId) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    const settlement = store.stopSettlement;
    if (deps.attestPhysicalStops) {
      if (!settlement) throw new CalendarError('CALENDAR_NOT_READY');
      const prior = await settlement.read(selection, admitted); await confirm();
      if (prior) {
        if (prior.receiptId !== retained.cutoff.receiptId) throw new CalendarError('CALENDAR_STATE_INVALID');
        onCalendarObserved?.(prior.calendar);
        const cancelled = prior.counts.cancelledNoStart + prior.counts.cancelledSettled;
        return Object.freeze({ result: Object.freeze({ ...selection, calendar: prior.calendar, jobs: Object.freeze({ observed: cancelled,
          cancelled, started: prior.counts.cancelledSettled, logicalUnsettled: 0, physicalSettlement: 'settled' as const }), retry: 'not-approved' as const }),
          expiresAtMs: retained.input.expiresAtMs });
      }
    }
    const { settleStoppedCalendarSeriesHorizon } = await import('./series-horizon-task');
    const source = contract(owner), { inspectCalendarSeriesHorizonJobs } = await import('./series-horizon-review-jobs');
    await confirm();
    if (retained.registration.id !== jobSourceId(source.identity) || retained.registration.policyHash !== calendarHash(source)) {
      throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    }
    const native = runtime.forSeriesOwner(owner.owner, { signal, assertCurrent: admitted.assertCurrent, assertFresh: noFresh });
    let calendar;
    try { calendar = await settleStoppedCalendarSeriesHorizon(native, retained.input); }
    finally { native.close(); }
    await confirm();
    onCalendarObserved?.(calendar);
    const jobs = deps.jobs.forSource(createTrustedJobSource({ ...source, definition: CALENDAR_SERIES_HORIZON_JOB, scope: owner.scope, signal,
      assertOwnerCurrent: admitted.assertCurrent,
      async confirmOwnerCurrent() { await owner.verify({ signal, assertCurrent: admitted.assertCurrent }); await confirm(); },
      assertEligible: noFresh, confirmEligible: noFresh }));
    const observe = () => inspectCalendarSeriesHorizonJobs({ jobs, source, scope: owner.scope,
      inspectInstance: (id, scope) => deps.workflows.getInstance(id, scope) }, retained, admitted,
    deps.unattendedStops ? { walk: 'all-original-keys' } : undefined);
    const before = await observe(); await confirm();
    let changed = false;
    for (const slice of before) {
      if (!slice.createAccepted || slice.scheduleControl !== 'active') continue;
      changed = true;
      try {
        const receipt = await jobs.schedules.cancel(slice.scheduleId, { expectedRevision: 1, signal,
          idempotencyKey: calendarHash(['calendar-operator-stop-jobs-v1', retained.cutoff.receiptId, selection.runId, slice.slice]) });
        if (receipt.id !== slice.scheduleId || receipt.control !== 'cancelled' || receipt.revision !== 2
          || receipt.sourceId !== retained.registration.id || receipt.policyGeneration !== retained.registration.generation || receipt.generation !== 1) {
          throw new CalendarError('CALENDAR_INTENT_CONFLICT');
        }
      } catch (error) {
        await confirm();
        if (!(error instanceof JobsError) || error.code !== 'JOBS_REVISION_CONFLICT' && error.code !== 'JOBS_OUTCOME_UNKNOWN') throw error;
        const observed = (await observe()).find(value => value.slice === slice.slice); await confirm();
        if (!observed?.createAccepted || observed.scheduleId !== slice.scheduleId || observed.scheduleControl !== 'cancelled') {
          throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
        }
      }
      await confirm();
    }
    const after = changed ? await observe() : before; await confirm();
    const schedules = after.filter(slice => slice.createAccepted), started = schedules.filter(slice => slice.instanceId);
    if (deps.attestPhysicalStops && settlement && calendar !== 'cleanup-pending') {
      const { attestCalendarSeriesHorizonStop } = await import('./series-horizon-stop-evidence');
      await confirm();
      const proof = await attestCalendarSeriesHorizonStop(jobs, owner.owner, retained, calendar, admitted);
      await confirm();
      if (proof) {
        const certified = await settlement.certify(proof, admitted); await confirm();
        if (certified.runId !== selection.runId || certified.seriesId !== selection.seriesId || certified.receiptId !== retained.cutoff.receiptId
          || certified.calendar !== calendar || certified.physicalSettlement !== 'settled') throw new CalendarError('CALENDAR_STATE_INVALID');
        const cancelled = certified.counts.cancelledNoStart + certified.counts.cancelledSettled;
        return Object.freeze({ result: Object.freeze({ ...selection, calendar, jobs: Object.freeze({ observed: cancelled, cancelled,
          started: certified.counts.cancelledSettled, logicalUnsettled: 0, physicalSettlement: 'settled' as const }), retry: 'not-approved' as const }),
          expiresAtMs: retained.input.expiresAtMs });
      }
    }
    const result = Object.freeze({ ...selection, calendar, jobs: Object.freeze({ observed: schedules.length,
      cancelled: schedules.filter(slice => slice.scheduleControl === 'cancelled').length, started: started.length,
      logicalUnsettled: started.filter(slice => slice.workflowStatus !== 'completed' && slice.workflowStatus !== 'cancelled' && slice.workflowStatus !== 'failed').length,
      physicalSettlement: 'unverified' as const }),
      retry: 'not-approved' as const });
    return Object.freeze({ result, expiresAtMs: retained.input.expiresAtMs });
  };
  const recover: NonNullable<CalendarSeriesHorizonCoordinatorLane['recover']> = async (owner, selection, admitted) =>
    (await recoverOriginal(owner, selection, admitted)).result;
  const prepareRedrive = async (owner: CalendarIntegrationOwner, intent: CalendarSeriesHorizonRedriveIntent,
    admitted: CalendarSeriesHorizonEnrollmentOptions): Promise<CalendarSeriesHorizonRedrivePreparation> => {
    if (!deps.redrive) throw new CalendarError('CALENDAR_NOT_READY');
    const runtime = deps.runtime(), store = runtime.forSeriesHorizonEnrollment(owner.owner);
    const { seriesId, previousRunId } = intent, signal = AbortSignal.any([owner.signal, admitted.signal, deps.signal]);
    const current = () => { signal.throwIfAborted(); owner.assertCurrent(); admitted.assertCurrent(); signal.throwIfAborted(); };
    const options = { signal, assertCurrent: current };
    current();
    const retained = await store.read<CalendarSeriesHorizonEnrollment | null>({ kind: 'redrive-intent', runId: previousRunId }, options);
    current();
    if (!retained || retained.input.seriesId !== seriesId) throw new CalendarError('CALENDAR_NOT_FOUND');
    if (!retained.cutoff || retained.revision !== intent.expectedEnrollmentRevision || retained.attemptOrdinal === undefined || !store.stopSettlement) {
      throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    }
    const certificate = await store.stopSettlement.read({ seriesId, runId: previousRunId }, options);
    current();
    if (!certificate || certificate.receiptId !== retained.cutoff.receiptId || certificate.certificateDigest !== intent.certificateDigest) {
      throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    }
    const source = contract(owner), noFresh = (): never => { throw new CalendarError('CALENDAR_FORBIDDEN'); };
    const readJobs = deps.jobs.forSource(createTrustedJobSource({ ...source, definition: CALENDAR_SERIES_HORIZON_JOB, scope: owner.scope, signal,
      assertOwnerCurrent: current, async confirmOwnerCurrent() { await owner.verify(options); current(); },
      assertEligible: noFresh, confirmEligible: noFresh }));
    const registration = await readJobs.registration.get();
    current();
    if (!registration || registration.state !== 'active' || registration.policyHash !== calendarHash(source)
      || !equal(registration, retained.registration)) throw new CalendarError('CALENDAR_POLICY_STALE');
    const { input } = retained, candidate = { seriesId, ...input.frontier, sourcePublicationId: input.window.sourcePublicationId,
      windowUntilMs: input.window.windowFromMs, nominalUntil: input.window.nominalFrom };
    const now = calendarInteger(clock(), 0, MAX_INSTANT), expiresAtMs = Math.min(now + policy.ttlMs, candidate.windowUntilMs);
    if (expiresAtMs <= now) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    const ordinal = retained.attemptOrdinal + 1;
    const window = { seriesId, sourcePublicationId: candidate.sourcePublicationId, createdAtMs: now, expiresAtMs,
      runId: calendarSeriesHorizonReplacementId(calendarSeriesHorizonEnrollmentRunId(owner.owner, candidate), ordinal) };
    const sourceSnapshot = await runtime.readSeriesForwardSource(owner.owner, window, options);
    current();
    verifyCalendarSeriesHorizonPlanningSource(owner.owner, window, candidate, sourceSnapshot);
    const plannedInput = planCalendarSeriesHorizon(candidate, window, policy.windowDays, sourceSnapshot);
    if (!equal(plannedInput.window, { ...retained.input.window, runId: window.runId })) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    return Object.freeze({ plannedInput, registration });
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
    const stopAwareSchedules: SourceJobs['schedules'] = !deps.cutoffs ? handle.schedules : { ...handle.schedules, async create(input, controls) {
      const admitted = options(controls.signal ?? lifetime, fresh);
      const work = normalizeCalendarSeriesHorizonJobInput(input.input);
      const retained = await proveIntent(work, admitted);
      if (retained.cutoff) throw new CalendarError('CALENDAR_POLICY_STALE');
      admitted.assertCurrent();
      // The first read avoids unnecessary queue work. The 029 proof depends
      // on the second read under the exact Jobs create gate. An already
      // admitted writer may finish; the observer must join that same gate.
      return handle.schedules.create(input, deps.attestPhysicalStops ? { ...controls, async confirmFreshAdmission(signal) {
        const gated = options(signal, fresh);
        const latest = await proveIntent(work, gated);
        if (latest.cutoff) throw new CalendarError('CALENDAR_POLICY_STALE');
        gated.assertCurrent();
      } } : controls);
    } };
    const workerStop = async (work: CalendarSeriesHorizonJobInput, attempt: Parameters<CalendarRuntime['runSeriesHorizonSlice']>[2]) => {
      const { settleStoppedCalendarSeriesHorizon } = await import('./series-horizon-task');
      const native = runtime.forSeriesOwner(owner.owner, { ...attempt, assertFresh: () => { throw new CalendarError('CALENDAR_POLICY_STALE'); } });
      try {
        const result = await settleStoppedCalendarSeriesHorizon(native, work);
        return { state: 'needs-review' as const, reason: 'operator-stop' as const, ...(result === 'cleanup-pending' ? { cleanupPending: true as const } : {}) };
      } finally { native.close(); }
    };
    const recoverDue: NonNullable<ReturnType<CalendarSeriesHorizonCoordinatorLane['bind']>['recoverDue']> = async (signal, withEvidence) => {
      const queue = store.stopRecovery;
      if (!queue) throw new CalendarError('CALENDAR_NOT_READY');
      const admitted = options(signal), now = () => calendarInteger(clock(), 0, MAX_INSTANT);
      const due = await queue.read<{ readonly items: readonly CalendarSeriesHorizonStopQueueItem[] }>({
        kind: 'due', throughMs: now(), limit: STOP_TURN_LIMIT,
      }, admitted);
      admitted.assertCurrent();
      for (const item of due.items) {
        const { runId, receiptId, seriesId, revision: expectedRevision } = item;
        await withEvidence(runId, async evidenceSignal => {
          const evidence = options(evidenceSignal, admitted.assertCurrent);
          const confirmCurrent = async () => { evidence.assertCurrent(); };
          let progress: { calendar: CalendarSeriesHorizonStopQueueItem['calendar']; jobs: CalendarSeriesHorizonStopQueueItem['jobs'];
            nextAtMs: number | null; reviewReason?: 'attempt-limit' };
          const delay = Math.min(60_000, Math.max(1000, policy.retryMs) * 2 ** Math.min(6, item.attempts));
          const retryAt = () => Math.min(MAX_INSTANT, Math.max(item.nextAtMs ?? 0, now()) + delay);
          const atLimit = item.attempts + 1 >= CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT;
          const deferred = () => atLimit ? { nextAtMs: null, reviewReason: 'attempt-limit' as const } : { nextAtMs: retryAt() };
          let calendar: CalendarSeriesHorizonStopQueueItem['calendar'] = 'unobserved';
          try {
            await confirmCurrent();
            const { result, expiresAtMs } = await recoverOriginal(owner, { runId, seriesId }, { ...evidence, confirmCurrent }, receiptId,
              state => { calendar = state; });
            const at = now(), lastSweepAt = Math.min(MAX_INSTANT, expiresAtMs + STOP_WORKFLOW_GRACE_MS);
            const clean = result.calendar !== 'cleanup-pending' && result.jobs.cancelled === result.jobs.observed && !result.jobs.logicalUnsettled;
            // Even a clean sweep cannot prove a cross-file absence or a
            // physically drained Torrent body. Sweep again after expiry;
            // that final observation still creates review, never a retry.
            progress = { calendar: result.calendar, jobs: 'observed', ...(deps.attestPhysicalStops
              ? result.jobs.physicalSettlement === 'settled' ? { nextAtMs: null } : deferred()
              : clean ? { nextAtMs: at >= lastSweepAt ? null : lastSweepAt } : deferred()) };
          } catch (error) {
            evidence.assertCurrent();
            if (!(error instanceof JobsError || error instanceof CalendarError || error instanceof WorkflowError)) throw error;
            // The failed turn adds no positive evidence. Keep the last
            // verified observations, and defer this record independently.
            progress = { calendar, jobs: 'unobserved', ...deferred() };
          }
          evidence.assertCurrent();
          await queue.settle({ runId, receiptId, expectedRevision, ...progress }, evidence);
          evidence.assertCurrent();
        });
      }
    };
    return Object.freeze({
      sourceId, jobs: handle,
      ...(deps.unattendedStops ? { recoverDue } : {}),
      async run(signal: AbortSignal) {
        const admitted = options(signal, fresh);
        admitted.assertCurrent();
        const next = await store.read<number | null>({ kind: 'next', leadMs: policy.leadMs }, admitted);
        admitted.assertCurrent();
        if (next === null || next > clock()) return;
        await ensure(admitted);
        return runCalendarSeriesHorizonEnrollmentTurn({ store, jobs: { ...handle, schedules: stopAwareSchedules }, policy, now: clock,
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
        if (retained.cutoff) return false;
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
          return stopAwareSchedules.create(...args);
        } };
        return executeCalendarSeriesHorizonJob({ source, jobs: { ...handle, schedules }, inspect: (id, scope) => deps.workflows.getInstance(id, scope),
          ...(deps.cutoffs ? { isStopped: async (work: CalendarSeriesHorizonJobInput, signal: AbortSignal) =>
            (await proveIntent(work, options(signal))).cutoff !== undefined } : {}),
          assertCurrent: current, assertFresh: fresh, now: clock, async run(work, attempt) {
            const admitted = options(attempt.signal, attempt.assertCurrent);
            if ((await proveIntent(work, admitted)).cutoff) return workerStop(work, attempt);
            try { return await runtime.runSeriesHorizonSlice(owner.owner, work, attempt); }
            catch (error) {
              if (error instanceof CalendarError && error.code === 'CALENDAR_POLICY_STALE' && deps.cutoffs
                && (await proveIntent(work, admitted)).cutoff) return workerStop(work, attempt);
              throw error;
            }
          },
        }, context);
      },
    });
  };
  return Object.freeze({
    policyVersion,
    ...(deps.redrive ? { prepareRedrive } : {}),
    lane: Object.freeze({ leadMs: policy.leadMs, bind, inspect, ...(deps.cutoffs ? { recover } : {}) } satisfies CalendarSeriesHorizonCoordinatorLane),
  });
}
