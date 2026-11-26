/** Code-owned, private Jobs → Torrent handoff for one retained Calendar window. */
import { trustedSystemServiceDataScope, type ServiceDataScope } from '../auth/service-data-scope';
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import { defineJob } from '../jobs/definition';
import { JobsError } from '../jobs/error';
import type { JobWorkflowPin } from '../jobs/model';
import { jobSourceId, jobSourcePrincipal, jobSourceScheduleId, normalizeJobSourceContract,
  type JobSourceContract, type JobSourceRegistration, type JobSourceScheduleReceipt } from '../jobs/source-model';
import type { SourceJobs } from '../jobs/source-service';
import { flow, step } from '../workflows/workflow-dsl';
import type { StepContext, WorkflowInstanceRecord } from '../workflows/types';
import type { WorkflowRegistry } from '../workflows/workflow-registry';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { calendarNow } from './hold-time';
import { CALENDAR_SERIES_HORIZON_MAX_SLICES, calendarSeriesHorizonCreateKey, normalizeCalendarSeriesHorizonJobInput,
  CALENDAR_SERIES_HORIZON_SOURCE_DOMAIN, calendarSeriesHorizonSourceIdentity,
  type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { calendarHash, calendarInteger, calendarJson, calendarKey } from './validation';

export const CALENDAR_SERIES_HORIZON_WORKFLOW = 'zero.calendar.series-horizon.v1';
export const CALENDAR_SERIES_HORIZON_SEMANTICS = 'calendar-series-horizon-v1';
const ACTIVITY = 'zero.calendar.series-horizon.execute', VERSION = 1;
export const CALENDAR_SERIES_HORIZON_JOB = defineJob({ name: 'zero.calendar.series-horizon', version: '1', origin: 'source', access: 'admin',
  workflow: { name: CALENDAR_SERIES_HORIZON_WORKFLOW, version: VERSION }, parseInput: normalizeCalendarSeriesHorizonJobInput });
const DEFINITION = Object.freeze({ name: CALENDAR_SERIES_HORIZON_JOB.name, version: CALENDAR_SERIES_HORIZON_JOB.version, fingerprint: CALENDAR_SERIES_HORIZON_JOB.fingerprint });

export type CalendarSeriesHorizonSliceResult =
  | Readonly<{ state: 'pending' }>
  | Readonly<{ state: 'published' | 'aborted' | 'source-complete' }>
  | Readonly<{ state: 'needs-review'; reason: 'stale' | 'expired' | 'blocked' | 'operator-stop'; cleanupPending?: true }>;
type Summary = Readonly<{ runId: string; slice: number }>;
export type CalendarSeriesHorizonJobResult = Summary & (
  | Readonly<{ state: 'advanced' | 'published' | 'aborted' | 'source-complete' }>
  | Readonly<{ state: 'needs-review'; reason: 'stale' | 'expired' | 'blocked' | 'slice-limit' | 'operator-stop'; cleanupPending?: true }>
);
export interface CalendarSeriesHorizonAttemptAuthority {
  /** Detached physical owner from the validated native Jobs source, not
   * from the workflow input or a separately resolved Calendar owner. */
  readonly owner: CalendarOwnerRecord;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  assertFresh(): void;
}
export interface CalendarSeriesHorizonJobDependencies {
  readonly source: JobSourceContract;
  readonly jobs: Pick<SourceJobs, 'executions' | 'schedules' | 'registration'>;
  inspect(instanceId: string, scope: ServiceDataScope): WorkflowInstanceRecord | null;
  /** Physical owner and lifecycle, independent of fresh source-policy retirement. */
  assertCurrent(): void;
  /** Code-owned live source gate; the async Jobs read alone is not an actual-COMMIT fence. */
  assertFresh(): void;
  isStopped?(input: CalendarSeriesHorizonJobInput, signal: AbortSignal): Promise<boolean>;
  now?(): number;
  run(input: CalendarSeriesHorizonJobInput, authority: CalendarSeriesHorizonAttemptAuthority): Promise<CalendarSeriesHorizonSliceResult>;
}

function forbidden(): never { throw new CalendarError('CALENDAR_FORBIDDEN'); }
function config(): never { throw new CalendarError('CALENDAR_CONFIG_INVALID'); }
function synchronous(callback: () => void): void {
  const value = invokeSynchronousAuthCallback(callback, { component: 'calendar-series', invariant: 'horizon-guard-is-synchronous',
    message: 'Calendar horizon guards must not yield.' });
  if (value !== undefined) return forbidden();
}
function equal(a: unknown, b: unknown): boolean { return calendarJson(a) === calendarJson(b); }
export function normalizeCalendarSeriesHorizonSourceContract(input: JobSourceContract): JobSourceContract {
  const source = normalizeJobSourceContract(input);
  if (source.identity.domain !== CALENDAR_SERIES_HORIZON_SOURCE_DOMAIN || source.identity.databaseId !== 'calendar:' + calendarHash(source.identity.scopeId)
    || source.workflow.name !== CALENDAR_SERIES_HORIZON_WORKFLOW || source.workflow.version !== VERSION
    || source.semanticsVersion !== CALENDAR_SERIES_HORIZON_SEMANTICS || !equal(source.definition, DEFINITION)) return config();
  return source;
}
export function calendarSeriesHorizonSourceContract(owner: CalendarOwnerRecord, policyVersion: string, workflow: JobWorkflowPin): JobSourceContract {
  if (owner.established !== 1) return config();
  return normalizeCalendarSeriesHorizonSourceContract({ identity: calendarSeriesHorizonSourceIdentity(owner),
    realmFingerprint: owner.realm_fingerprint, policyVersion, semanticsVersion: CALENDAR_SERIES_HORIZON_SEMANTICS, definition: DEFINITION, workflow });
}

export async function scheduleCalendarSeriesHorizon(jobs: Pick<SourceJobs, 'schedules'>, registration: JobSourceRegistration,
  input: CalendarSeriesHorizonJobInput, signal?: AbortSignal): Promise<JobSourceScheduleReceipt> {
  const work = normalizeCalendarSeriesHorizonJobInput(input), key = calendarSeriesHorizonCreateKey(work),
    timing = { kind: 'once', at: new Date(work.dueAtMs).toISOString(), maxLatenessMs: work.expiresAtMs - work.dueAtMs - 1 };
  signal?.throwIfAborted();
  if (registration.state !== 'active') throw new CalendarError('CALENDAR_POLICY_STALE');
  const sameReceipt = (row: JobSourceScheduleReceipt) => {
    if (row.sourceId !== registration.id || row.policyGeneration !== registration.generation || row.generation !== 1) {
      throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    }
    return row;
  };
  try {
    return sameReceipt(await jobs.schedules.create({ input: work, at: timing.at, maxLatenessMs: timing.maxLatenessMs },
      { idempotencyKey: key, expectedRegistration: registration, ...(signal ? { signal } : {}) }));
  } catch (error) {
    if (!(error instanceof JobsError) || error.code !== 'JOBS_OUTCOME_UNKNOWN') throw error;
    // Join the original create gate. Null is not permission to invent a new
    // schedule. A Torrent retry uses the same input, key and due time again.
    const receipt = await reconcileCalendarSeriesHorizonSchedule(jobs, registration, work, signal);
    if (receipt) return sameReceipt(receipt);
    throw error;
  }
}

/** Existing-only exact create barrier, usable after the original expiry or a
 * lost Calendar mapping acknowledgment. Never starts a new Jobs write. */
export async function reconcileCalendarSeriesHorizonSchedule(jobs: Pick<SourceJobs, 'schedules'>, registration: JobSourceRegistration,
  input: CalendarSeriesHorizonJobInput, signal?: AbortSignal): Promise<JobSourceScheduleReceipt | null> {
  return (await reconcileCalendarSeriesHorizonScheduleEvidence(jobs, registration, input, signal))?.receipt ?? null;
}

/** Review also supplies the fixed original contract and reads the current
 * control separately from the immutable CREATE receipt. */
export async function reconcileCalendarSeriesHorizonScheduleEvidence(jobs: Pick<SourceJobs, 'schedules'>, registration: JobSourceRegistration,
  input: CalendarSeriesHorizonJobInput, signal?: AbortSignal,
  review?: Readonly<{ source: JobSourceContract; assertCurrent(): void }>,
): Promise<Readonly<{ receipt: JobSourceScheduleReceipt; scheduleControl: JobSourceScheduleReceipt['control'] }> | null> {
  const work = normalizeCalendarSeriesHorizonJobInput(input), key = calendarSeriesHorizonCreateKey(work),
    timing = { kind: 'once', at: new Date(work.dueAtMs).toISOString(), maxLatenessMs: work.expiresAtMs - work.dueAtMs - 1 };
  const current = () => { signal?.throwIfAborted(); review?.assertCurrent(); signal?.throwIfAborted(); };
  current();
  const receipt = await jobs.schedules.reconcileCreate(key, signal ? { signal } : {});
  current();
  if (!receipt) return null;
  if (receipt.sourceId !== registration.id || receipt.policyGeneration !== registration.generation || receipt.generation !== 1
    || review && (receipt.id !== jobSourceScheduleId(review.source.identity, key) || receipt.control !== 'active' || receipt.revision !== 1
      || !Number.isSafeInteger(receipt.createdAt) || receipt.createdAt < 0 || receipt.createdAt !== receipt.updatedAt)) {
    throw new CalendarError('CALENDAR_INTENT_CONFLICT');
  }
  const { schedule, admission, receipt: currentReceipt } = await jobs.schedules.get(receipt.id);
  current();
  if (schedule.id !== receipt.id || schedule.generation !== 1 || admission.id !== receipt.id || admission.source?.id !== registration.id
    || admission.source.generation !== registration.generation || admission.source.policyHash !== registration.policyHash
    || admission.definitionHash !== DEFINITION.fingerprint || !equal(admission.input, work) || !equal(admission.timing, timing)) {
    throw new CalendarError('CALENDAR_INTENT_CONFLICT');
  }
  if (review) {
    const { source } = review;
    if (schedule.scope_id !== source.identity.scopeId || schedule.source_id !== registration.id || schedule.actor_id !== null
      || schedule.principal !== null || schedule.updated_by !== null || schedule.run_as !== 'service' || schedule.definition_name !== source.definition.name
      || schedule.definition_version !== source.definition.version || schedule.created_at !== receipt.createdAt
      || !Number.isSafeInteger(schedule.updated_at) || schedule.updated_at < 0
      || !(schedule.control === 'active' && schedule.revision === 1 && schedule.updated_at === receipt.updatedAt
        || schedule.control === 'cancelled' && schedule.revision === 2)
      || admission.scopeId !== source.identity.scopeId || admission.actorId !== null || admission.principal !== null || admission.runAs !== 'service'
      || admission.initiatedBy !== undefined || admission.overlap !== 'skip' || admission.definition !== source.definition.name
      || admission.definitionVersion !== source.definition.version || !equal(admission.workflow, source.workflow)
      || !equal(currentReceipt, { ...receipt, control: schedule.control, revision: schedule.revision, updatedAt: schedule.updated_at })) {
      throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    }
  }
  return Object.freeze({ receipt, scheduleControl: schedule.control });
}

/** No application start surface. The branded Job and this fixed graph are a
 * pair; even a matching SYSTEM principal does not establish exact dispatch. */
export function registerCalendarSeriesHorizonWorkflow(registry: WorkflowRegistry,
  execute: (context: StepContext<CalendarSeriesHorizonJobInput, never>) => Promise<CalendarSeriesHorizonJobResult>): void {
  registry.registerActivity({ name: ACTIVITY, version: '1', databaseCallable: false, capabilities: ['calendar.series.horizon'],
    handler: async context => {
      if (context.execution.kind !== 'system' || context.execution.legacyCompatibility || !(context.signal instanceof AbortSignal)
        || !/^jobs:source:src_[a-f0-9]{64}$/.test(context.execution.principal)) return forbidden();
      const input = normalizeCalendarSeriesHorizonJobInput(context.input), original = normalizeCalendarSeriesHorizonJobInput(context.workflowInput);
      if (!equal(input, original)) return forbidden();
      context.signal.throwIfAborted(); context.assertCurrentAuthority();
      return execute(Object.freeze({ input, workflowInput: original, instanceId: context.instanceId, stepIndex: context.stepIndex, attempt: context.attempt,
        ...(context.attemptId === undefined ? {} : { attemptId: context.attemptId }), ...(context.idempotencyKey === undefined ? {} : { idempotencyKey: context.idempotencyKey }),
        signal: context.signal, execution: context.execution, zero: null, assertCurrentAuthority: () => context.assertCurrentAuthority() }));
    } });
  registry.create({ name: CALENDAR_SERIES_HORIZON_WORKFLOW, version: VERSION, access: { start: 'admin', inspect: 'admin' },
    flow: flow(step('materialize-slice', { name: ACTIVITY, version: '1' }, { retries: 3, backoffMs: 1000, timeoutMs: 60_000 })) });
}

export async function executeCalendarSeriesHorizonJob(deps: CalendarSeriesHorizonJobDependencies, context: StepContext): Promise<CalendarSeriesHorizonJobResult> {
  const source = normalizeCalendarSeriesHorizonSourceContract(deps.source), sourceId = jobSourceId(source.identity), policyHash = calendarHash(source);
  const identity = context.execution, signal = context.signal, scopeId = source.identity.scopeId;
  if (identity.kind !== 'system' || identity.legacyCompatibility || identity.principal !== jobSourcePrincipal(sourceId)
    || !(signal instanceof AbortSignal) || context.stepIndex !== 0
    || (scopeId === 'application' ? identity.scopeKind !== 'application' || identity.scopeId !== 'application' || identity.tenantId !== null
      : identity.scopeKind !== 'tenant' || identity.tenantId !== scopeId.slice(7) || identity.scopeId !== scopeId.slice(7))) return forbidden();
  const scope = trustedSystemServiceDataScope(scopeId === 'application' ? { scopeKind: 'application' } : { scopeKind: 'tenant', tenantId: scopeId.slice(7) });
  const current = () => { signal.throwIfAborted(); synchronous(deps.assertCurrent.bind(deps)); context.assertCurrentAuthority(); signal.throwIfAborted(); };
  current();
  const input = normalizeCalendarSeriesHorizonJobInput(context.input), original = normalizeCalendarSeriesHorizonJobInput(context.workflowInput),
    scheduleId = jobSourceScheduleId(source.identity, calendarSeriesHorizonCreateKey(input)), instanceId = calendarKey(context.instanceId), pin = source.workflow;
  if (!equal(input, original)) return forbidden();
  const instance = deps.inspect(instanceId, scope);
  if (!instance || instance.instance_id !== instanceId || instance.tenant_id !== identity.tenantId || instance.status !== 'running'
    || instance.name !== pin.name || instance.definition_id !== pin.definitionId || instance.definition_version !== pin.version
    || instance.definition_version_id !== pin.versionId || instance.graph_fingerprint !== pin.fingerprint || typeof instance.input !== 'string') return forbidden();
  try { if (!equal(normalizeCalendarSeriesHorizonJobInput(JSON.parse(instance.input)), input)) return forbidden(); }
  catch { return forbidden(); }
  const evidence = await deps.jobs.executions.get(scheduleId, { generation: 1, scheduledAt: input.dueAtMs });
  current();
  if (!evidence || evidence.instanceId !== instanceId || evidence.scheduleId !== scheduleId || evidence.generation !== 1
    || evidence.scheduledAt !== input.dueAtMs || evidence.sourceId !== sourceId || evidence.policyHash !== policyHash
    || evidence.inputHash !== calendarHash(input) || !equal(evidence.workflow, pin)) return forbidden();
  const liveRegistration = () => deps.jobs.registration.get();
  const registration = await liveRegistration(); current();
  const active = (value: JobSourceRegistration | null): value is JobSourceRegistration =>
    value?.state === 'active' && value.id === sourceId && value.generation === evidence.policyGeneration && value.policyHash === policyHash;
  const now = () => calendarInteger((deps.now ?? calendarNow)(), 0, 8_640_000_000_000_000);
  const fresh = () => {
    current();
    if (!active(registration)) throw new CalendarError('CALENDAR_POLICY_STALE');
    synchronous(deps.assertFresh.bind(deps));
    const at = now();
    if (at < input.dueAtMs || at >= input.expiresAtMs) throw new CalendarError('CALENDAR_NOT_READY');
    current();
  };
  const base = { runId: input.window.runId, slice: input.slice };
  const owner: CalendarOwnerRecord = Object.freeze({ id: source.identity.databaseId, owner_id: source.identity.ownerId,
    root_hash: source.identity.rootHash, scope_id: scopeId, realm_fingerprint: source.realmFingerprint, established: 1 });
  const result = await deps.run(input, Object.freeze({ owner, signal, assertCurrent: current, assertFresh: fresh }));
  current();
  if (result.state !== 'pending') return Object.freeze({ ...base, ...result });
  if (input.slice + 1 >= CALENDAR_SERIES_HORIZON_MAX_SLICES) return Object.freeze({ ...base, state: 'needs-review', reason: 'slice-limit' });
  if (now() >= input.expiresAtMs) return Object.freeze({ ...base, state: 'needs-review', reason: 'expired' });
  const confirmed = await liveRegistration(); current();
  if (!active(confirmed)) return Object.freeze({ ...base, state: 'needs-review', reason: 'stale' });
  try { fresh(); } catch (error) {
    if (error instanceof CalendarError && error.code === 'CALENDAR_POLICY_STALE') return Object.freeze({ ...base, state: 'needs-review', reason: 'stale' });
    if (error instanceof CalendarError && error.code === 'CALENDAR_NOT_READY' && now() >= input.expiresAtMs) return Object.freeze({ ...base, state: 'needs-review', reason: 'expired' });
    throw error;
  }
  const next = normalizeCalendarSeriesHorizonJobInput({ ...input, slice: input.slice + 1 });
  let receipt: JobSourceScheduleReceipt;
  try { receipt = await scheduleCalendarSeriesHorizon(deps.jobs, confirmed, next, signal); }
  catch (error) {
    current();
    if (error instanceof CalendarError && error.code === 'CALENDAR_POLICY_STALE' && await deps.isStopped?.(input, signal)) {
      current(); return Object.freeze({ ...base, state: 'needs-review', reason: 'operator-stop' });
    }
    throw error;
  }
  current();
  if (receipt.id !== jobSourceScheduleId(source.identity, calendarSeriesHorizonCreateKey(next))) return forbidden();
  return Object.freeze({ ...base, state: 'advanced' });
}
