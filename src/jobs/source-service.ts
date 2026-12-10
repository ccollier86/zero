/** Internal native-service facade over the SAME Jobs runner, pool and Torrent receipts. */
import { types as utilTypes } from 'node:util';
import { serviceDataScopeKey, type ServiceDataScope } from '../auth/service-data-scope';
import type { WorkPool } from '../workers/work-pool';
import { SchedulerError } from '../scheduler/scheduler-error';
import type { WorkflowDeferredStartBridge } from '../workflows/workflow-deferred-start-bridge';
import { assertJobExecutionIdentity, jobBinding, jobDispatchKey } from './admission';
import type { ResolvedJobsConfig } from './config';
import { JobsError } from './error';
import { normalizeJobAdmission, type JobAdmission, type JobScheduleRow } from './model';
import { jobGateKey } from './runner';
import type { JobsRuntime } from './runtime';
import { normalizeScheduleTiming } from './schedule-time';
import { assertJobSourceEligible, assertJobSourceOwner, confirmJobSource, requireJobSource, type TrustedJobSource } from './source-authority';
import { jobSourceId, jobSourcePrincipal, jobSourceScheduleId, normalizeJobSourceContract, normalizeJobSourceInitiator,
  type JobSourceCapacity, type JobSourceContract, type JobSourceExecutionEvidence, type JobSourceRegistration, type JobSourceScheduleReceipt } from './source-model';
import type { JobSourceExecutionContext, JobSourceStoppedCreateContext } from './realm-source-queries';
import type { WorkflowDeferredStartInspection, WorkflowDeferredStartPhysicalSettlement } from '../workflows/workflow-deferred-start-contract';
import { jobDigest, jobHash, jobInput, jobInteger, jobKey, jobRecord, jobText, jobTime } from './validation';
import { isKnownJobMutationRejection, sourceGateMutation } from './source-gate';

interface SourceOptions { readonly idempotencyKey: string; readonly signal?: AbortSignal }
/** Cancelling/refusing the read barrier proves nothing about its original mutation. */
interface SourceEvidenceOptions { readonly signal?: AbortSignal }
interface SourceScheduleOptions extends SourceOptions {
  /** Optional immutable source-epoch mapping. Historical command replay still precedes this fence. */
  readonly expectedRegistration?: JobSourceRegistration;
}
interface SourceScheduleCreateOptions extends SourceScheduleOptions {
  /** Fixed native cross-file cutoff read. Runs inside this exact schedule gate, on fresh create only. */
  readonly confirmFreshAdmission?: (signal: AbortSignal) => Promise<void>;
}
interface SourceRevisionOptions extends SourceOptions { readonly expectedRevision: number }
interface SourceScheduleRevisionOptions extends SourceScheduleOptions { readonly expectedRevision: number }
export interface SourceJobInput { readonly input: unknown; readonly at: string; readonly maxLatenessMs?: number; readonly initiatedBy?: string }
interface SourceStoppedCreateOptions extends SourceEvidenceOptions {
  readonly expectedRegistration: JobSourceRegistration;
  readonly expectedInput: SourceJobInput;
  readonly expectedCancelKey: string;
}
export type SourceJobStoppedCreateEvidence =
  | Readonly<{ state: 'create-missing' }>
  | Readonly<{ state: 'admission-open'; receipt: JobSourceScheduleReceipt }>
  | Readonly<{ state: 'admission-closed'; receipt: JobSourceScheduleReceipt;
    execution: (JobSourceExecutionEvidence & { readonly physicalSettlement: WorkflowDeferredStartPhysicalSettlement }) | null }>;
export interface SourceHydrationOptions {
  readonly originalActivateKey: string; readonly expectedRegistration: JobSourceRegistration; readonly pinInput: unknown; readonly signal?: AbortSignal;
}
export interface SourceHydrationStatus {
  readonly attached: boolean; readonly residentSources: number; readonly residentLimit: 1024;
  readonly preparing: number; readonly queued: number; readonly active: number; readonly preparedDispatch: number; readonly activeDispatch: number;
}
export interface SourceJobDispatchPin {
  assertCurrent(): void;
  /** Single invocation. The pin is retained until this actual callback settles. */
  run<T>(callback: () => T | PromiseLike<T>): Promise<T>;
  /** Releases an uninvoked permit only. Running callbacks cannot be abandoned. */
  abandon(): boolean;
}
export type SourceJobsDetachResult = 'detached' | 'busy' | 'not-current';
/** Construction-time native composition only. Never worker IPC/config/request data. */
export type NativeJobSourceHydrator = (scope: ServiceDataScope, admission: JobAdmission, signal: AbortSignal) => boolean | PromiseLike<boolean>;
/** Private evidence/control surface; it is not a request API or an alternative general scheduler. */
export interface SourceJobs {
  /** Native residency only; absence on a legacy embedding is not scalable hydration readiness. */
  readonly hydration?: {
    attach(options: SourceHydrationOptions): Promise<JobSourceRegistration>;
    tryDetach(): SourceJobsDetachResult;
    inspect(): SourceHydrationStatus;
  };
  /** Existing-only owner-authorized accounting; absence never provisions an empty scope. */
  readonly capacity: { get(): Promise<JobSourceCapacity | null> };
  readonly registration: {
    get(): Promise<JobSourceRegistration | null>;
    /** Owner-only original register/retire receipt after earlier source-gate callbacks settle. Does not quiesce future/pre-gate admission. */
    reconcile(key: string, options?: SourceEvidenceOptions): Promise<JobSourceRegistration | null>;
    activate(options: SourceRevisionOptions & { readonly pinInput: unknown }): Promise<JobSourceRegistration>;
    retire(options: SourceRevisionOptions): Promise<JobSourceRegistration>;
  };
  readonly receipts: { get(key: string): Promise<JobSourceRegistration | JobSourceScheduleReceipt | null> };
  readonly executions: {
    /** Exact permanent Torrent evidence, including before Jobs acknowledges dispatch. Never reauthorizes an effect. */
    get(id: string, options: { readonly generation: number; readonly scheduledAt: number }): Promise<JobSourceExecutionEvidence | null>;
  };
  readonly schedules: {
    /** Original CREATE key only. Null proves past keyed callbacks settled at this barrier, not that a future writer is forbidden. */
    reconcileCreate(key: string, options?: SourceEvidenceOptions): Promise<JobSourceScheduleReceipt | null>;
    /** Exact old key, retained source/intent and, after durable cancellation, sealed Torrent facts under the schedule gate.
     * A missing create is only a point-in-time fact until the native issuer independently closes every fresh create path. */
    inspectStoppedCreate?(key: string, options: SourceStoppedCreateOptions): Promise<SourceJobStoppedCreateEvidence>;
    create(input: SourceJobInput, options: SourceScheduleCreateOptions): Promise<JobSourceScheduleReceipt>;
    replace(id: string, input: SourceJobInput, options: SourceScheduleRevisionOptions): Promise<JobSourceScheduleReceipt>;
    cancel(id: string, options: SourceRevisionOptions): Promise<JobSourceScheduleReceipt>;
    get(id: string): Promise<{ schedule: JobScheduleRow; admission: JobAdmission; receipt: JobSourceScheduleReceipt }>;
  };
}
interface Options {
  readonly config: ResolvedJobsConfig; readonly runtime: JobsRuntime; readonly bridge: WorkflowDeferredStartBridge;
  readonly gate: WorkPool; readonly sourceGate: WorkPool; readonly signal: AbortSignal; readonly now: () => number; readonly wake: () => void;
}
interface LiveBinding {
  readonly source: TrustedJobSource; readonly contract: JobSourceContract; readonly registration: JobSourceRegistration;
  quiescedBy?: ActivationToken;
}
interface RetirementFence { readonly signal: AbortSignal; active: boolean }
interface ActivationToken { readonly expectedRevision: number; retired: boolean; readonly retirements: Set<RetirementFence> }
type PinPhase = 'preparing' | 'queued' | 'active' | 'preparedDispatch' | 'activeDispatch';
type PhysicalCounts = Record<PinPhase, number>;
interface PhysicalPin { move(phase: PinPhase): void; release(): void }
interface SourceHandle { readonly id: string; readonly capability: TrustedJobSource; readonly guard: () => void }
interface HydratorBinding { readonly callback: NativeJobSourceHydrator; readonly stop: AbortController; active: boolean }
export class JobsSourceBroker {
  private readonly live = new Map<string, LiveBinding>();
  private readonly handles = new WeakMap<object, SourceHandle>();
  private detaching = false;
  private readonly physical = new Map<string, PhysicalCounts>();
  private readonly physicalWaiters = new Set<() => void>();
  private readonly uninvokedDispatch = new Set<() => boolean>();
  private readonly pendingActivations = new Map<string, Set<ActivationToken>>();
  private pendingActivationCount = 0;
  private pendingRetirementCount = 0;
  private readonly intake = new AbortController();
  private hydratorBound = false;
  private hydrator: HydratorBinding | null = null;
  private closed = false;
  constructor(private readonly options: Options) {}
  /** Mutation retirement is independent of historical owner/evidence lifetime. */
  quiesce(): void { this.intake.abort(new JobsError('JOBS_NOT_READY')); }
  close(): void {
    if (this.closed) return;
    // Seal evidence as well as mutation admission before observing the final
    // physical barrier. Earlier quiesce deliberately leaves evidence usable.
    this.closed = true;
    this.quiesce();
    this.retireHydrator();
    this.live.clear();
    for (const pending of this.pendingActivations.values()) for (const token of pending) token.retired = true;
    // Only a never-invoked permit is safe to release here. Preparing owner/read
    // callbacks and running dispatch bodies retain their own finally release.
    for (const abandon of [...this.uninvokedDispatch]) abandon();
  }
  /** Final-close-only join. Neither caller cancellation nor a bounded pool
   * shutdown proves that pre-gate owner/evidence callbacks have settled. */
  async drainPhysical(): Promise<void> {
    if (!this.closed) throw new JobsError('JOBS_NOT_READY');
    while (this.physical.size) await new Promise<void>(resolve => { this.physicalWaiters.add(resolve); });
  }
  /** @internal Called once by the owning JobsService during native construction. */
  bindNativeSourceHydrator(callback: NativeJobSourceHydrator): () => void {
    this.assertReady();
    if (this.hydratorBound || typeof callback !== 'function' || utilTypes.isProxy(callback)) throw new JobsError('JOBS_CONFIG_INVALID');
    const binding: HydratorBinding = { callback, stop: new AbortController(), active: true };
    this.hydratorBound = true; this.hydrator = binding;
    return () => { if (this.hydrator === binding) this.retireHydrator(); };
  }
  /** Native all-or-nothing residency release. No supplied handle properties or
   * iterators are evaluated, and owner guards run before ALL final inspection. */
  tryDetachSources(supplied: readonly SourceJobs[], expectedSourceIds?: readonly string[]): SourceJobsDetachResult {
    function reject(): never { throw new JobsError('JOBS_INPUT_INVALID'); }
    if (!supplied || typeof supplied !== 'object' || utilTypes.isProxy(supplied) || !Array.isArray(supplied)
      || Object.getPrototypeOf(supplied) !== Array.prototype || supplied.length > 1024) reject();
    if (Reflect.ownKeys(supplied).length !== supplied.length + 1) reject();
    const selected = new Set<SourceHandle>(), groups = new Map<string, Set<TrustedJobSource>>();
    for (let index = 0; index < supplied.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(supplied, String(index));
      if (!descriptor || !('value' in descriptor)) reject();
      const handle: unknown = descriptor.value;
      if (!handle || typeof handle !== 'object' || utilTypes.isProxy(handle)) reject();
      const source = this.handles.get(handle); if (!source) reject();
      selected.add(source);
      let members = groups.get(source.id); if (!members) groups.set(source.id, members = new Set());
      members.add(source.capability);
    }
    if (expectedSourceIds !== undefined) {
      if (!expectedSourceIds || typeof expectedSourceIds !== 'object' || utilTypes.isProxy(expectedSourceIds) || !Array.isArray(expectedSourceIds)
        || Object.getPrototypeOf(expectedSourceIds) !== Array.prototype || expectedSourceIds.length > 1024) reject();
      if (Reflect.ownKeys(expectedSourceIds).length !== expectedSourceIds.length + 1) reject();
      for (let index = 0; index < expectedSourceIds.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(expectedSourceIds, String(index));
        if (!descriptor || !('value' in descriptor)) reject();
        const id: unknown = descriptor.value;
        if (typeof id !== 'string' || !/^src_[a-f0-9]{64}$/.test(id)) reject();
        // An ID is an absence/refusal predicate, NEVER deletion authority. A
        // retained current binding still requires one of its minted handles.
        if (!groups.has(id)) groups.set(id, new Set());
      }
    }
    this.assertReady();
    // An owner guard is required to be synchronous. A reentrant detach from
    // that callback must not partially mutate the outer set during validation.
    if (this.detaching) return 'busy';
    this.detaching = true;
    try {
      for (const source of selected) source.guard();
      this.assertReady();
      // A later guard may have started a preparing/queued/active callback for
      // an earlier owner. Never inspect/delete incrementally between guards.
      for (const id of groups.keys()) if (this.physical.has(id)) return 'busy';
      for (const [id, members] of groups) {
        const current = this.live.get(id);
        if (current && !members.has(current.source)) return 'not-current';
      }
      // From this point to return: no callback, await, authority check or user
      // object access. The exact validated set is removed atomically in JS.
      for (const id of groups.keys()) this.live.delete(id);
      return 'detached';
    } finally { this.detaching = false; }
  }
  forSource(capability: TrustedJobSource): SourceJobs {
    const source = requireJobSource(capability), id = jobSourceId(source.identity);
    const owned = <Args extends unknown[], T>(work: (...args: Args) => Promise<T>) => (...args: Args): Promise<T> => this.owned(id, () => work(...args));
    const signal = (supplied?: AbortSignal, mutation = false) => AbortSignal.any([this.options.signal, source.signal,
      ...(mutation ? [this.intake.signal] : []), ...(supplied ? [supplied] : [])]);
    const guard = () => { this.assertReady(); this.options.bridge.assertRuntimeCurrent(); assertJobSourceOwner(source); };
    const confirm = async (eligible = false) => { guard(); await confirmJobSource(source, eligible); guard(); };
    const read = async <T>(name: string, input: unknown): Promise<T> => this.owned(id, async () => {
      await confirm(); const value = await this.options.runtime.readExisting<T>(source.scope, name, input, guard, signal()); await confirm(); return value as T;
    });
    const receipt = <T>(key: string, intent?: unknown) => read<T | null>('jobs.source.receipt', { identity: source.identity, requestId: jobKey(key),
      ...(intent === undefined ? {} : { intentDigest: jobHash(intent) }) });
    const scheduleInput = (input: unknown) => {
      const r = jobRecord(input, ['input', 'at', 'maxLatenessMs', 'initiatedBy']);
      const timing = sourceScheduleTiming({ kind: 'once', at: r.at, maxLatenessMs: r.maxLatenessMs ?? 60_000 });
      const value = jobInput(r.input), initiatedBy = normalizeJobSourceInitiator(r.initiatedBy);
      const intentHash = jobHash(['once', id, source.policyVersion, source.semanticsVersion,
        { name: source.definition.name, version: source.definition.version, fingerprint: source.definition.fingerprint }, value, timing, initiatedBy ?? null]);
      return { timing, value, initiatedBy, intentHash };
    };
    const reconcile = async (kind: 'registration' | 'create', suppliedKey: string, input?: SourceEvidenceOptions) => {
      const key = jobKey(suppliedKey), opts = jobRecord(input === undefined ? {} : input, ['signal']);
      if (opts.signal !== undefined && !(opts.signal instanceof AbortSignal)) throw new JobsError('JOBS_INPUT_INVALID');
      const operationSignal = signal(opts.signal as AbortSignal | undefined);
      // Pre-abort must neither enqueue a barrier nor call owner/database code.
      operationSignal.throwIfAborted();
      const scheduleId = kind === 'create' ? jobSourceScheduleId(source.identity, key) : null;
      return this.pinnedRun(id, async executionSignal => {
        const check = () => { executionSignal.throwIfAborted(); guard(); };
        check(); await confirm(); check();
        // The SAME one-at-a-time mutation gate waits for physical callback
        // settlement, even when its cancelled caller already observed unknown.
        // Read existing evidence only: no parser, live policy or writer runs.
        const value = await this.options.runtime.readExisting<JobSourceRegistration | JobSourceScheduleReceipt>(source.scope,
          'jobs.source.receipt', { identity: source.identity, requestId: key }, check, executionSignal);
        check(); await confirm(); check();
        if (value === null) return null;
        if (kind === 'registration') {
          if ('sourceId' in value || value.id !== id) throw new JobsError('JOBS_INTENT_CONFLICT');
          return value;
        }
        if (!('sourceId' in value) || value.id !== scheduleId || value.sourceId !== id
          || value.control !== 'active' || value.revision !== 1 || value.generation !== 1) throw new JobsError('JOBS_INTENT_CONFLICT');
        return value;
      }, { key: scheduleId === null ? sourceGateKey(id) : jobGateKey(source.scope, scheduleId), signal: operationSignal },
      kind === 'registration' ? this.options.sourceGate : this.options.gate);
    };
    const write = async <T>(name: string, input: unknown, operation: { signal: AbortSignal; markWriteAttempted(): void }, eligible: boolean,
      fence: () => void = () => {}, beforeWrite: () => void = () => {}): Promise<T> => {
      const operationSignal = operation.signal;
      const check = () => { guard(); operationSignal.throwIfAborted(); if (eligible) assertJobSourceEligible(source); fence(); };
      check(); operation.markWriteAttempted(); beforeWrite();
      const writer = name === 'jobs.source.register' ? this.options.runtime.write.bind(this.options.runtime) : this.options.runtime.writeExisting.bind(this.options.runtime);
      const value = await writer<T>(source.scope, name, input, crypto.randomUUID(), check, operationSignal);
      try { await confirm(eligible); operationSignal.throwIfAborted(); } catch { throw new JobsError('JOBS_OUTCOME_UNKNOWN'); }
      this.options.wake(); return value;
    };
    const current = () => this.requireLive(capability, id);
    const inspectStoppedCreate = async (suppliedKey: string, input: SourceStoppedCreateOptions): Promise<SourceJobStoppedCreateEvidence> => {
      const key = jobKey(suppliedKey), r = jobRecord(input, ['signal', 'expectedRegistration', 'expectedInput', 'expectedCancelKey']);
      if (r.signal !== undefined && !(r.signal instanceof AbortSignal)) throw new JobsError('JOBS_INPUT_INVALID');
      const operationSignal = signal(r.signal as AbortSignal | undefined); operationSignal.throwIfAborted();
      const expected = expectedSourceRegistration(r.expectedRegistration), { timing, value, initiatedBy, intentHash } = scheduleInput(r.expectedInput);
      if (expected.id !== id || expected.state !== 'active' || timing.kind !== 'once') throw new JobsError('JOBS_INPUT_INVALID');
      const scheduleId = jobSourceScheduleId(source.identity, key), cancelRequestId = jobKey(r.expectedCancelKey);
      if (cancelRequestId === key) throw new JobsError('JOBS_INPUT_INVALID');
      return this.pinnedRun<SourceJobStoppedCreateEvidence>(id, async executionSignal => {
        const check = () => { executionSignal.throwIfAborted(); guard(); };
        check(); await confirm(); check();
        const result = await this.options.runtime.readExisting<JobSourceStoppedCreateContext>(source.scope, 'jobs.source.execution', {
          identity: source.identity, stoppedCreate: { requestId: key, intentDigest: jobHash(['create', intentHash]), cancelRequestId,
            policyGeneration: expected.generation, policyHash: expected.policyHash, scheduledAt: Date.parse(timing.at) },
        }, check, executionSignal);
        check(); await confirm(); check();
        // Missing/unestablished Jobs storage is not a negative receipt lookup.
        if (!result) throw new JobsError('JOBS_NOT_READY');
        if (result.state === 'create-missing') return Object.freeze({ state: result.state });
        const { receipt, context } = result, { admission } = context;
        if (receipt.id !== scheduleId || receipt.sourceId !== id || receipt.policyGeneration !== expected.generation || receipt.generation !== 1
          || context.scheduleId !== scheduleId || context.generation !== 1 || admission.id !== scheduleId || admission.source?.id !== id
          || admission.source.generation !== expected.generation || admission.source.policyHash !== expected.policyHash
          || jobHash(admission.timing) !== jobHash(timing) || jobHash(admission.input) !== jobHash(value) || admission.initiatedBy !== initiatedBy
          || admission.overlap !== 'skip') throw new JobsError('JOBS_INTENT_CONFLICT');
        if (receipt.control !== 'cancelled') return Object.freeze({ state: 'admission-open', receipt: Object.freeze(receipt) });
        const binding = jobBinding(admission, context.generation), authority = this.options.bridge.open(context.seal, binding);
        assertJobExecutionIdentity(admission, authority);
        // Same physical gate as the runner's enqueue. The immutable schedule
        // cancellation prevents a later callback from starting fresh dispatch.
        const accepted = this.options.bridge.inspectPhysicalSettlement(authority, admission.workflow, admission.input,
          jobDispatchKey(context.occurrenceId), binding);
        if ((accepted && !result.hasOccurrence) || (!accepted && (context.recordedInstanceId !== null || context.recordedReceipt !== null))) {
          throw new JobsError('JOBS_STATE_INVALID');
        }
        const execution = accepted ? Object.freeze({ ...sourceExecutionEvidence(context, accepted), physicalSettlement: accepted.physicalSettlement }) : null;
        check();
        return Object.freeze({ state: 'admission-closed', receipt: Object.freeze(receipt), execution });
      }, { key: jobGateKey(source.scope, scheduleId), signal: operationSignal });
    };
    const compile = (pinInput: unknown): JobSourceContract => {
      const definition = this.options.config.catalog.resolve(source.definition);
      if (definition.origin === 'request') throw new JobsError('JOBS_FORBIDDEN');
      const parsed = definition.parseInput(pinInput);
      const authority = this.options.bridge.system({ principal: jobSourcePrincipal(id), reason: 'Source-owned scheduled Zero job', scope: source.scope });
      return normalizeJobSourceContract({ identity: source.identity, realmFingerprint: source.realmFingerprint,
        policyVersion: source.policyVersion, semanticsVersion: source.semanticsVersion,
        definition: { name: definition.name, version: definition.version, fingerprint: definition.fingerprint },
        workflow: this.options.bridge.pin(authority, definition.workflow.name, parsed, definition.workflow.version) });
    };
    const normalizeOptions = (input: unknown, revision: boolean, pin = false, mapping = false, freshAdmission = false) => {
      this.intake.signal.throwIfAborted();
      const r = jobRecord(input, ['idempotencyKey', 'signal', ...(revision ? ['expectedRevision'] : []), ...(pin ? ['pinInput'] : []),
        ...(mapping ? ['expectedRegistration'] : []), ...(freshAdmission ? ['confirmFreshAdmission'] : [])]);
      if (r.signal !== undefined && !(r.signal instanceof AbortSignal)) throw new JobsError('JOBS_INPUT_INVALID');
      if (r.confirmFreshAdmission !== undefined && (typeof r.confirmFreshAdmission !== 'function' || utilTypes.isProxy(r.confirmFreshAdmission))) {
        throw new JobsError('JOBS_INPUT_INVALID');
      }
      return { key: jobKey(r.idempotencyKey), signal: signal(r.signal as AbortSignal | undefined, true),
        expectedRevision: revision ? jobInteger(r.expectedRevision, 0) : 0, pinInput: r.pinInput,
        confirmFreshAdmission: r.confirmFreshAdmission as SourceScheduleCreateOptions['confirmFreshAdmission'],
        expectedRegistration: r.expectedRegistration === undefined ? undefined : expectedSourceRegistration(r.expectedRegistration) };
    };
    const change = async (action: 'create' | 'readmit', suppliedId: string | undefined, input: unknown, options: unknown) => {
      const opts = normalizeOptions(options, action !== 'create', false, true, action === 'create'), { timing, value, initiatedBy, intentHash } = scheduleInput(input);
      if (action !== 'create') jobInteger(opts.expectedRevision, 1);
      const scheduleId = action === 'create' ? jobSourceScheduleId(source.identity, opts.key) : jobText(suppliedId, 96);
      const intent = action === 'create' ? ['create', intentHash] : ['change', scheduleId, opts.expectedRevision, 'readmit', intentHash];
      return this.pinnedMutation(id, async operation => {
        await confirm(); const prior = await receipt<JobSourceScheduleReceipt>(opts.key, intent); operation.signal.throwIfAborted(); if (prior) return prior;
        await confirm(true);
        if (!this.live.has(id)) {
          // Lack of hydration is recoverable. An explicit durable retirement
          // remains a definitive fresh-admission cutoff, without a RAM tombstone.
          const selected = await read<JobSourceRegistration | null>('jobs.source', { identity: source.identity });
          operation.signal.throwIfAborted();
          if (selected?.state === 'retired') throw new JobsError('JOBS_AUTHORITY_RETIRED');
        }
        const live = current();
        const assertMapped = () => {
          if (opts.expectedRegistration && !sameSourceRegistration(live.registration, opts.expectedRegistration)) throw new JobsError('JOBS_AUTHORITY_RETIRED');
        };
        assertMapped();
        const previous = action === 'create' ? null : await read<{ schedule: JobScheduleRow }>('jobs.source.schedule', { identity: source.identity, id: scheduleId });
        if (previous && previous.schedule.revision !== opts.expectedRevision) throw new JobsError('JOBS_REVISION_CONFLICT');
        const generation = previous ? jobInteger(previous.schedule.generation, 1, Number.MAX_SAFE_INTEGER - 1) + 1 : 1;
        const definition = this.options.config.catalog.resolve(source.definition);
        if (definition.origin === 'request') throw new JobsError('JOBS_FORBIDDEN');
        const parsed = definition.parseInput(value);
        const authority = this.options.bridge.system({ principal: jobSourcePrincipal(id), reason: 'Source-owned scheduled Zero job', scope: source.scope });
        const pin = this.options.bridge.pin(authority, definition.workflow.name, parsed, definition.workflow.version);
        if (jobHash(pin) !== jobHash(live.contract.workflow)) throw new JobsError('JOBS_DEFINITION_UNAVAILABLE');
        const admission = normalizeJobAdmission({ id: scheduleId, scopeId: source.identity.scopeId, actorId: null, principal: null,
          source: { id, generation: live.registration.generation, policyHash: live.registration.policyHash },
          ...(initiatedBy === undefined ? {} : { initiatedBy }), definition: definition.name, definitionVersion: definition.version,
          definitionHash: definition.fingerprint, workflow: pin, input: parsed, timing, overlap: 'skip', runAs: 'service' });
        const seal = this.options.bridge.seal(authority, jobBinding(admission, generation));
        const check = () => { if (this.requireLive(capability, id) !== live) throw new JobsError('JOBS_AUTHORITY_RETIRED'); assertMapped(); };
        const confirmFreshAdmission = opts.confirmFreshAdmission;
        if (confirmFreshAdmission) {
          operation.signal.throwIfAborted();
          const result: unknown = await confirmFreshAdmission(operation.signal);
          if (result !== undefined) throw new JobsError('JOBS_INPUT_INVALID');
        }
        check();
        // Use the live token as the final Jobs writer fence too. No source SQL
        // lease is held while waiting for this separate-file commit.
        const fencedSignal = operation.signal;
        operation.markWriteAttempted();
        const result = await this.options.runtime.writeExisting<JobSourceScheduleReceipt>(source.scope,
          action === 'create' ? 'jobs.source.schedule.create' : 'jobs.source.schedule.change', {
            identity: source.identity, requestId: opts.key, admission, seal, intentHash, now: this.options.now(),
            ...(action === 'create' ? {} : { id: scheduleId, expectedRevision: opts.expectedRevision, action: 'readmit' }),
          }, crypto.randomUUID(), () => { guard(); fencedSignal.throwIfAborted(); check(); }, fencedSignal);
        try { await confirm(true); check(); fencedSignal.throwIfAborted(); } catch { throw new JobsError('JOBS_OUTCOME_UNKNOWN'); }
        this.options.wake(); return result;
      }, { key: jobGateKey(source.scope, scheduleId), signal: opts.signal });
    };
    const facade: SourceJobs = Object.freeze({
      hydration: Object.freeze({
        attach: owned(async (input: SourceHydrationOptions) => {
          const r = jobRecord(input, ['originalActivateKey', 'expectedRegistration', 'pinInput', 'signal']);
          if (r.signal !== undefined && !(r.signal instanceof AbortSignal)) throw new JobsError('JOBS_INPUT_INVALID');
          const key = jobKey(r.originalActivateKey), expected = expectedSourceRegistration(r.expectedRegistration);
          if (expected.id !== id || expected.state !== 'active') throw new JobsError('JOBS_INPUT_INVALID');
          const operationSignal = signal(r.signal as AbortSignal | undefined, true); operationSignal.throwIfAborted();
          const token = this.beginActivation(id, expected.revision);
          try {
            await confirm(true); operationSignal.throwIfAborted(); const contract = compile(r.pinInput);
            return await this.pinnedRun(id, async executionSignal => {
              const check = () => {
                executionSignal.throwIfAborted(); guard(); assertJobSourceEligible(source); this.assertActivationCurrent(token);
                if (jobHash(compile(r.pinInput)) !== jobHash(contract)) throw new JobsError('JOBS_AUTHORITY_RETIRED');
              };
              check(); await confirm(true); check();
              // The source gate is already held. Do not call reconcile(), which
              // would queue recursively, and never register on a receipt miss.
              const prior = await read<JobSourceRegistration | null>('jobs.source.receipt', { identity: source.identity, requestId: key }); check();
              if (!prior) throw new JobsError('JOBS_NOT_READY');
              const original = expectedSourceRegistration(prior);
              const selected = await read<JobSourceRegistration | null>('jobs.source', { identity: source.identity }); check();
              if (!selected) throw new JobsError('JOBS_STATE_INVALID');
              if (!sameSourceRegistration(original, expected) || !sameSourceRegistration(selected, expected)
                || selected.policyHash !== jobHash(contract)) throw new JobsError('JOBS_AUTHORITY_RETIRED');
              await confirm(true); check();
              const old = this.live.get(id);
              if (old?.quiescedBy) throw new JobsError('JOBS_NOT_READY');
              if (!old && this.live.size >= 1024) throw new JobsError('JOBS_NOT_READY');
              if (old?.source === capability && sameSourceRegistration(old.registration, selected) && jobHash(old.contract) === jobHash(contract)) return selected;
              // Replacing a capability must not invalidate another prepared or
              // physically running dispatch guard for this exact registration.
              if (old && old.source !== capability && this.dispatchPins(id)) throw new JobsError('JOBS_NOT_READY');
              this.live.set(id, { source: capability, contract, registration: selected });
              return selected;
            }, { key: sourceGateKey(id), signal: operationSignal }, this.options.sourceGate);
          } finally { this.endActivation(id, token); }
        }),
        tryDetach: () => this.tryDetachSources([facade]),
        inspect: () => { guard(); return this.hydrationStatus(id, capability); },
      }),
      capacity: Object.freeze({ get: () => read<JobSourceCapacity | null>('jobs.source.capacity', { identity: source.identity }) }),
      registration: Object.freeze({
        get: () => read<JobSourceRegistration | null>('jobs.source', { identity: source.identity }),
        reconcile: (key: string, options?: SourceEvidenceOptions) => reconcile('registration', key, options) as Promise<JobSourceRegistration | null>,
        activate: owned(async (input: SourceRevisionOptions & { pinInput: unknown }) => {
          const opts = normalizeOptions(input, true, true), token = this.beginActivation(id, opts.expectedRevision);
          try {
            await confirm(true);
            const contract = compile(opts.pinInput);
            return await this.pinnedMutation(id, async operation => {
              await confirm(true);
              this.assertActivationCurrent(token);
              if (!this.live.has(id) && this.live.size >= 1024) throw new JobsError('JOBS_CAPACITY');
              const old = this.live.get(id);
              const prior = await receipt<JobSourceRegistration>(opts.key, ['register', contract, opts.expectedRevision]);
              if (!prior) {
                const selected = await read<JobSourceRegistration | null>('jobs.source', { identity: source.identity });
                if ((selected?.revision ?? 0) !== opts.expectedRevision) throw new JobsError('JOBS_REVISION_CONFLICT');
              }
              const activationFence = () => this.assertActivationCurrent(token);
              let result: JobSourceRegistration;
              try {
                result = prior ?? await write<JobSourceRegistration>('jobs.source.register', { contract, expectedRevision: opts.expectedRevision,
                  requestId: opts.key, now: this.options.now() }, operation, true, activationFence,
                  () => {
                    activationFence();
                    // Keep the observed current CAS epoch while handoff is
                    // quiesced. Absence loses the distinction between a current
                    // retirement and a historical receipt retry.
                    if (old && jobHash(old.contract) !== jobHash(contract)) old.quiescedBy = token;
                  });
              } catch (error) {
                // Only a proved rejection may restore the prior live binding.
                // An uncertain write may already have advanced its durable epoch.
                if (isKnownJobMutationRejection(error) && old?.quiescedBy === token) delete old.quiescedBy;
                throw error;
              }
              // A replay is historical evidence, not permission to revive an old
              // generation after A -> B -> A or a durable retirement.
              try {
                const selected = await read<JobSourceRegistration | null>('jobs.source', { identity: source.identity });
                await confirm(true); operation.signal.throwIfAborted();
                activationFence();
                if (!selected || selected.state !== 'active'
                  || selected.generation !== result.generation || selected.revision !== result.revision || selected.policyHash !== jobHash(contract)) throw new JobsError('JOBS_AUTHORITY_RETIRED');
                if (!this.live.has(id) && this.live.size >= 1024) throw new JobsError('JOBS_CAPACITY');
                if (!old || old.quiescedBy || old.source !== capability || old.registration.generation !== selected.generation || old.registration.revision !== selected.revision
                  || old.registration.policyHash !== selected.policyHash) this.live.set(id, { source: capability, contract, registration: selected });
                this.options.wake(); return result;
              } catch (error) { if (!prior) throw new JobsError('JOBS_OUTCOME_UNKNOWN'); throw error; }
            }, { key: sourceGateKey(id), signal: opts.signal }, this.options.sourceGate);
          } finally { this.endActivation(id, token); }
        }),
        retire: owned(async (input: SourceRevisionOptions) => {
          const opts = normalizeOptions(input, true); jobInteger(opts.expectedRevision, 1); opts.signal.throwIfAborted(); guard();
          if (this.pendingRetirementCount >= 1024) throw new JobsError('JOBS_CAPACITY');
          this.pendingRetirementCount++;
          const retirement: RetirementFence = { signal: opts.signal, active: true };
          const marked = new Set<ActivationToken>();
          const markPending = (definitive = false) => {
            for (const token of this.pendingActivations.get(id) ?? []) {
              if (token.expectedRevision !== opts.expectedRevision) continue;
              if (definitive) token.retired = true;
              else { token.retirements.add(retirement); marked.add(token); }
            }
          };
          const invalidate = () => {
            const live = this.live.get(id);
            if (live && live.registration.revision !== opts.expectedRevision) return;
            this.live.delete(id); markPending(true);
          };
          try {
            // Inspect durable evidence before affecting pending activation. Its
            // writer may already have committed a newer epoch while the reply
            // is still in flight, despite the prior binding remaining quiesced.
            await confirm();
            const prior = await receipt<JobSourceRegistration>(opts.key, ['retire', source.identity, opts.expectedRevision]); opts.signal.throwIfAborted();
            if (prior) return prior;
            const selected = await read<JobSourceRegistration | null>('jobs.source', { identity: source.identity });
            opts.signal.throwIfAborted();
            if (!selected || selected.revision !== opts.expectedRevision) throw new JobsError('JOBS_REVISION_CONFLICT');
            const selectedLive = this.live.get(id);
            if (!selectedLive || selectedLive.registration.revision === opts.expectedRevision) markPending();
            return await this.pinnedMutation(id, async operation => {
              let attempted = false;
              try {
                await confirm();
                const prior = await receipt<JobSourceRegistration>(opts.key, ['retire', source.identity, opts.expectedRevision]); operation.signal.throwIfAborted();
                if (prior) return prior;
                const selected = await read<JobSourceRegistration | null>('jobs.source', { identity: source.identity });
                if (!selected || selected.revision !== opts.expectedRevision) throw new JobsError('JOBS_REVISION_CONFLICT');
                operation.signal.throwIfAborted(); operation.markWriteAttempted(); invalidate(); attempted = true;
                return await write<JobSourceRegistration>('jobs.source.retire', { identity: source.identity,
                  expectedRevision: opts.expectedRevision, requestId: opts.key, now: this.options.now() }, operation, false);
              } finally { if (attempted) invalidate(); }
            }, { key: sourceGateKey(id), signal: opts.signal }, this.options.sourceGate);
          } finally {
            retirement.active = false; for (const token of marked) token.retirements.delete(retirement);
            this.pendingRetirementCount--;
          }
        }),
      }),
      receipts: Object.freeze({ get: (key: string) => receipt<JobSourceRegistration | JobSourceScheduleReceipt>(key) }),
      executions: Object.freeze({ get: owned(async (scheduleId: string, input: { generation: number; scheduledAt: number }): Promise<JobSourceExecutionEvidence | null> => {
        const opts = jobRecord(input, ['generation', 'scheduledAt']);
        const context = await read<JobSourceExecutionContext | null>('jobs.source.execution', { identity: source.identity,
          id: jobText(scheduleId, 96), generation: jobInteger(opts.generation, 1), scheduledAt: jobTime(opts.scheduledAt) });
        if (!context) return null;
        const binding = jobBinding(context.admission, context.generation), authority = this.options.bridge.open(context.seal, binding);
        assertJobExecutionIdentity(context.admission, authority);
        const accepted = this.options.bridge.inspect(authority, context.admission.workflow, context.admission.input,
          jobDispatchKey(context.occurrenceId), binding);
        if (!accepted) {
          if (context.recordedInstanceId !== null || context.recordedReceipt !== null) throw new JobsError('JOBS_STATE_INVALID');
          return null;
        }
        await confirm();
        return sourceExecutionEvidence(context, accepted);
      }) }),
      schedules: Object.freeze({ create: (input: SourceJobInput, opts: SourceScheduleCreateOptions) => change('create', undefined, input, opts),
        reconcileCreate: (key: string, options?: SourceEvidenceOptions) => reconcile('create', key, options) as Promise<JobSourceScheduleReceipt | null>,
        inspectStoppedCreate,
        replace: (scheduleId: string, input: SourceJobInput, opts: SourceRevisionOptions) => change('readmit', scheduleId, input, opts),
        get: async (scheduleId: string) => {
          const result = await read<{ schedule: JobScheduleRow; admission: JobAdmission; receipt: JobSourceScheduleReceipt } | null>('jobs.source.schedule', { identity: source.identity, id: jobText(scheduleId, 96) });
          if (!result) throw new JobsError('JOBS_NOT_FOUND'); return result;
        },
        cancel: async (scheduleId: string, input: SourceRevisionOptions) => {
          const opts = normalizeOptions(input, true), selected = jobText(scheduleId, 96);
          jobInteger(opts.expectedRevision, 1);
          return this.pinnedMutation(id, async operation => {
            await confirm(); const intent = ['change', selected, opts.expectedRevision, 'cancel', null];
            const prior = await receipt<JobSourceScheduleReceipt>(opts.key, intent); operation.signal.throwIfAborted(); if (prior) return prior;
            return write<JobSourceScheduleReceipt>('jobs.source.schedule.change', { identity: source.identity, id: selected, action: 'cancel',
              expectedRevision: opts.expectedRevision, requestId: opts.key, now: this.options.now() }, operation, false);
          }, { key: jobGateKey(source.scope, selected), signal: opts.signal });
        },
      }),
    });
    this.handles.set(facade, { id, capability, guard }); return facade;
  }
  /** Called only AFTER exact Torrent receipt inspection, and after the schedule pool wait. */
  async prepareDispatch(scope: ServiceDataScope, admission: JobAdmission): Promise<SourceJobDispatchPin> {
    const normalized = normalizeJobAdmission(admission);
    if (!normalized.source || normalized.scopeId !== serviceDataScopeKey(scope)) throw new JobsError('JOBS_INPUT_INVALID');
    const origin = normalized.source, pin = this.pin(origin.id, 'preparing');
    try {
      const runtimeGuard = () => { this.assertReady(); this.intake.signal.throwIfAborted(); this.options.bridge.assertRuntimeCurrent(); };
      // Retained epoch retirement is definitive. A native source which has not
      // hydrated on this process yet is merely not ready, not permanently revoked.
      const proveRetained = async () => {
        runtimeGuard();
        const selected = await this.options.runtime.readExisting(scope, 'jobs.source.dispatch',
          { scopeId: normalized.scopeId, source: origin }, runtimeGuard, this.options.signal);
        runtimeGuard(); if (selected !== true) throw new JobsError('JOBS_STATE_INVALID');
      };
      await proveRetained();
      const { id, generation, policyHash } = origin;
      if (!this.live.has(id)) {
        const binding = this.hydrator;
        if (!binding) throw new JobsError('JOBS_NOT_READY');
        const signal = AbortSignal.any([this.options.signal, this.intake.signal, binding.stop.signal]);
        const currentBinding = () => {
          runtimeGuard(); signal.throwIfAborted();
          if (!binding.active || this.hydrator !== binding) throw new JobsError('JOBS_NOT_READY');
        };
        currentBinding();
        let matched: unknown;
        try { matched = await binding.callback(Object.freeze({ ...scope }), normalizeJobAdmission(normalized), signal); }
        catch { runtimeGuard(); throw new JobsError('JOBS_NOT_READY'); }
        currentBinding();
        if (matched !== true) throw new JobsError('JOBS_NOT_READY');
        // Callback success is not a durable/source authority certificate. Read
        // the original admission fence again and select exact current live state.
        await proveRetained(); currentBinding();
      }
      const live = this.live.get(id);
      if (!live) throw new JobsError('JOBS_NOT_READY');
      if (live.quiescedBy) throw new JobsError('JOBS_NOT_READY');
      // The retained proof above is authoritative. A stale local binding is a
      // hydration/readiness gap, not evidence that this admitted origin retired.
      if (live.registration.generation !== generation || live.registration.policyHash !== policyHash) throw new JobsError('JOBS_NOT_READY');
      const source = requireJobSource(live.source);
      const guard = () => {
        this.assertReady(); this.intake.signal.throwIfAborted(); if (this.live.get(id) !== live || live.quiescedBy) throw new JobsError('JOBS_NOT_READY');
        assertJobSourceEligible(source);
      };
      guard(); await confirmJobSource(source, true); guard();
      if (source.identity.scopeId !== normalized.scopeId) throw new JobsError('JOBS_STATE_INVALID');
      guard(); pin.move('preparedDispatch');
      let state: 'prepared' | 'running' | 'settled' | 'abandoned' = 'prepared';
      const current = () => { if (state !== 'prepared' && state !== 'running') throw new JobsError('JOBS_NOT_READY'); guard(); };
      const uninvoked = this.uninvokedDispatch;
      const abandon = () => {
        if (state !== 'prepared') return false;
        state = 'abandoned'; uninvoked.delete(abandon); pin.release(); return true;
      };
      uninvoked.add(abandon);
      return Object.freeze({
        assertCurrent: current,
        async run<T>(callback: () => T | PromiseLike<T>): Promise<T> {
          if (state !== 'prepared') throw new JobsError('JOBS_NOT_READY');
          if (typeof callback !== 'function') { abandon(); throw new JobsError('JOBS_INPUT_INVALID'); }
          state = 'running'; uninvoked.delete(abandon); pin.move('activeDispatch');
          try { current(); return await callback(); }
          finally { state = 'settled'; pin.release(); }
        },
        abandon,
      });
    } catch (error) { pin.release(); throw error; }
  }
  private pin(id: string, initial: PinPhase): PhysicalPin {
    this.assertReady();
    let counts = this.physical.get(id);
    if (!counts) { counts = { preparing: 0, queued: 0, active: 0, preparedDispatch: 0, activeDispatch: 0 }; this.physical.set(id, counts); }
    let phase = initial, released = false; counts[phase]++;
    const retained = counts;
    return {
      move(next) { if (released || next === phase) return; retained[phase]--; retained[next]++; phase = next; },
      release: () => {
        if (released) return; released = true; retained[phase]--;
        if (Object.values(retained).every(count => count === 0) && this.physical.get(id) === retained) this.physical.delete(id);
        if (!this.physical.size) {
          for (const finish of this.physicalWaiters) finish();
          this.physicalWaiters.clear();
        }
      },
    };
  }
  private async owned<T>(id: string, callback: () => Promise<T>): Promise<T> {
    const pin = this.pin(id, 'preparing');
    try { return await callback(); } finally { pin.release(); }
  }
  private invocation<T, Context>(id: string, callback: (context: Context) => T | PromiseLike<T>,
    invoke: (work: (context: Context) => Promise<T>) => Promise<T>): Promise<T> {
    const pin = this.pin(id, 'queued'); let started = false;
    const work = async (context: Context): Promise<T> => {
      started = true; pin.move('active');
      try { return await callback(context); } finally { pin.release(); }
    };
    try { return invoke(work).finally(() => { if (!started) pin.release(); }); }
    catch (error) { if (!started) pin.release(); return Promise.reject(error); }
  }
  private pinnedRun<T>(id: string, work: (signal: AbortSignal) => T | PromiseLike<T>, options: { readonly key: string; readonly signal: AbortSignal },
    gate: WorkPool = this.options.gate): Promise<T> {
    return this.invocation(id, work, callback => gate.run(callback, options));
  }
  private pinnedMutation<T>(id: string, work: (context: { readonly signal: AbortSignal; markWriteAttempted(): void }) => T | PromiseLike<T>,
    options: { readonly key: string; readonly signal: AbortSignal }, gate: WorkPool = this.options.gate): Promise<T> {
    return this.invocation(id, work, callback => sourceGateMutation(gate, callback, options));
  }
  private dispatchPins(id: string): number {
    const pins = this.physical.get(id); return pins ? pins.preparedDispatch + pins.activeDispatch : 0;
  }
  private hydrationStatus(id: string, capability: TrustedJobSource): SourceHydrationStatus {
    return Object.freeze({ attached: this.live.get(id)?.source === capability, residentSources: this.live.size, residentLimit: 1024,
      ...(this.physical.get(id) ?? { preparing: 0, queued: 0, active: 0, preparedDispatch: 0, activeDispatch: 0 }) });
  }
  private requireLive(source: TrustedJobSource, id: string): LiveBinding {
    this.assertReady(); const live = this.live.get(id);
    if (!live) throw new JobsError('JOBS_NOT_READY');
    if (live.source !== source || live.quiescedBy) throw new JobsError('JOBS_AUTHORITY_RETIRED');
    assertJobSourceEligible(requireJobSource(source)); return live;
  }
  private assertActivationCurrent(token: ActivationToken): void {
    if (token.retired) throw new JobsError('JOBS_AUTHORITY_RETIRED');
    for (const retirement of token.retirements) if (retirement.active && !retirement.signal.aborted) throw new JobsError('JOBS_AUTHORITY_RETIRED');
  }
  private beginActivation(id: string, expectedRevision: number): ActivationToken {
    this.assertReady(); if (this.pendingActivationCount >= 1024) throw new JobsError('JOBS_CAPACITY');
    let pending = this.pendingActivations.get(id); if (!pending) this.pendingActivations.set(id, pending = new Set());
    const token: ActivationToken = { expectedRevision, retired: false, retirements: new Set() }; pending.add(token); this.pendingActivationCount++; return token;
  }
  private endActivation(id: string, token: ActivationToken): void {
    const pending = this.pendingActivations.get(id);
    if (!pending?.delete(token)) return;
    this.pendingActivationCount--; if (!pending.size) this.pendingActivations.delete(id);
  }
  private retireHydrator(): void {
    const binding = this.hydrator;
    if (!binding) return;
    this.hydrator = null; binding.active = false; binding.stop.abort(new JobsError('JOBS_NOT_READY'));
  }
  private assertReady(): void { if (this.closed || this.options.signal.aborted) throw new JobsError('JOBS_NOT_READY'); }
}
function sourceGateKey(id: string): string { return 'source:' + id; }
/** Time parsing occurs before the gate/writer. Only the native typed input refusal proves no write began. */
function sourceScheduleTiming(input: unknown): ReturnType<typeof normalizeScheduleTiming> {
  try { return normalizeScheduleTiming(input); }
  catch (error) {
    if (error instanceof SchedulerError && error.code === 'SCHEDULER_JOB_INVALID') throw new JobsError('JOBS_INPUT_INVALID', 'not-started');
    throw error;
  }
}
function expectedSourceRegistration(input: unknown): JobSourceRegistration {
  const r = jobRecord(input, ['id', 'generation', 'revision', 'state', 'policyHash']), id = jobText(r.id, 68);
  if (!/^src_[a-f0-9]{64}$/.test(id) || r.state !== 'active') throw new JobsError('JOBS_INPUT_INVALID');
  return Object.freeze({ id, generation: jobInteger(r.generation, 1), revision: jobInteger(r.revision, 1),
    state: 'active', policyHash: jobDigest(r.policyHash) });
}
function sameSourceRegistration(a: JobSourceRegistration, b: JobSourceRegistration): boolean {
  return a.id === b.id && a.generation === b.generation && a.revision === b.revision && a.state === 'active'
    && b.state === 'active' && a.policyHash === b.policyHash;
}
function sourceExecutionEvidence(context: JobSourceExecutionContext, accepted: WorkflowDeferredStartInspection): JobSourceExecutionEvidence {
  const origin = context.admission.source;
  if (!origin || context.recordedInstanceId !== null && (context.recordedInstanceId !== accepted.receipt.instanceId
    || jobHash(context.recordedReceipt) !== jobHash(accepted.receipt))) throw new JobsError('JOBS_STATE_INVALID');
  return Object.freeze({ scheduleId: context.scheduleId, generation: context.generation, scheduledAt: context.scheduledAt,
    occurrenceId: context.occurrenceId, sourceId: origin.id, policyGeneration: origin.generation, policyHash: origin.policyHash,
    workflow: Object.freeze({ ...context.admission.workflow }), inputHash: jobHash(context.admission.input),
    instanceId: accepted.receipt.instanceId, status: accepted.status });
}
