/**
 * workflow-service.ts
 *
 * Stable public facade, composition root, and lifecycle owner for legacy and
 * graph workflows. Focused collaborators own scope checks, reads, starts, and
 * event commands; this facade preserves their shared runtime, authority,
 * transaction, observability, recovery, and disposal boundaries.
 */

import type { ReactiveDB } from '../sync/reactive-db';
import type { AuthContext } from '../auth/types';
import { AuthError } from '../auth/types';
import { withoutLoggingAttribution } from '../logging/logging-attribution';
import { WorkflowDefinitionManager } from './workflow-definition-manager';
import { workflowDefinitionScopeFromServiceDataScope } from './workflow-definition-scope';
import { workflowAccessPrincipalFromExecutionIdentity } from './workflow-access';
import { scopeFromIdentity } from './workflow-execution-authority';
import { assertWorkflowSynchronousAuthority } from './workflow-authority-assertion';
import { createWorkflowDefinitionAuthoring, type WorkflowDefinitionAuthoring } from './workflow-definition-authoring';
import type { ServiceDataScope } from '../auth/service-data-scope';
import { OBS_CODES } from '../observability/codes';
import type {
  WorkflowEventRecord,
  WorkflowInstanceRecord,
  WorkflowStepRecord,
} from './types';
import {
  createOwnerFencedWorkflowExecutor,
  type WorkflowExecutor,
  type WorkflowClock,
} from './workflow-executor';
import {
  WorkflowExecutionAuthorityStore,
  type WorkflowExecutionAuthorityProvider,
  type WorkflowExecutionServiceProvider,
  type WorkflowSystemExecutionOptions,
} from './workflow-execution-authority';
import { WorkflowExecutionAuthorityGate } from './workflow-execution-authority-gate';
import { WorkflowError } from './workflow-error';
import { assertNoLegacyWorkflowMigrationHold } from './workflow-legacy-migration-boundary';
import {
  WorkflowEventCoordinator,
  type WorkflowEventMutationOptions,
} from './workflow-event-coordinator';
import { WorkflowSystemEventDeliveryCoordinator } from './workflow-system-event-delivery-coordinator';
import { WorkflowIdempotentStartCoordinator } from './workflow-idempotent-start-coordinator';
import { bindWorkflowDeferredStarts } from './workflow-deferred-start-bridge';
import type { WorkflowSystemStartOptions, WorkflowSystemStartResult, WorkflowSystemStartMutation } from './workflow-system-start-contract';
import type { WorkflowActorStartOptions, WorkflowActorStartResult } from './workflow-actor-start-contract';
import { serializeWorkflowRuntimeJson } from './workflow-runtime-json';
import { serializeWorkflowJson } from './workflow-json-value';
import type {
  WorkflowSystemEventDeliveryOptions,
  WorkflowSystemEventDeliveryResult,
  WorkflowSystemEventDeliveryMutation,
} from './workflow-system-event-delivery-contract';
import { WorkflowFrontierPump } from './workflow-frontier-pump';
import { WorkflowGraphRuntime } from './workflow-graph-runtime';
import { WorkflowInstanceFactory } from './workflow-instance-factory';
import type { WorkflowInteractionAuthority } from './workflow-interaction-authority';
import type { WorkflowInteractionActor } from './workflow-interaction-authority';
import {
  WorkflowLifecycleCoordinator,
  type WorkflowDispatchPhase,
} from './workflow-lifecycle-coordinator';
import {
  createWorkflowObservability,
  type WorkflowObservability,
} from './workflow-observability';
import {
  WorkflowRepository,
  type WorkflowInstanceListFilter,
} from './workflow-repository';
import type { WorkflowRegistry } from './workflow-registry';
import type { WorkflowPublicTopology } from './workflow-public-topology';
import { WorkflowRunQueryService } from './workflow-run-query-service';
import { WorkflowRuntimeStore } from './workflow-runtime-store';
import { WorkflowScopeBoundary } from './workflow-scope-boundary';
import { resolveWorkflowShutdownGraceMs } from './workflow-shutdown-policy';
import {
  type WorkflowStartOptions,
} from './workflow-start-options';
import {
  WorkflowStartCoordinator,
  type WorkflowCapturedActorAuthorityFence,
} from './workflow-start-coordinator';
import { WorkflowTransitionController } from './workflow-transition-controller';
import {
  createNativeWorkflowWakeTimer,
  WorkflowWakeCoordinator,
  type WorkflowWakeTimer,
} from './workflow-wake-coordinator';
import {
  WorkflowRuntimeOwnerLease,
  type WorkflowRuntimeOwnershipOptions,
} from './workflow-runtime-owner-lease';

const systemClock: WorkflowClock = { now: () => new Date() };
const graphRuntimes = new WeakMap<WorkflowService, WorkflowGraphRuntime>();

/** Framework-internal graph coordinator access; intentionally absent from the package barrel. */
export function getWorkflowGraphRuntime(service: WorkflowService): WorkflowGraphRuntime {
  const graph = graphRuntimes.get(service);
  if (!graph) {
    throw new WorkflowError(
      'Workflow graph runtime is not available',
      'WORKFLOW_NOT_READY',
      503,
    );
  }
  return graph;
}

export interface WorkflowServiceOptions {
  clock?: WorkflowClock;
  /**
   * @deprecated Retained as a same-database compatibility template. Each
   * service now constructs an owner-fenced runtime for its lease generation.
   */
  runtime?: WorkflowRuntimeStore;
  /** Exact in-process retry/deadline timer; false enables poll-only operation. */
  wakeTimer?: WorkflowWakeTimer | false;
  shutdownGraceMs?: number;
  interactionAuthority?: WorkflowInteractionAuthority;
  tenancyMode?: 'single' | 'multi';
  authorityStore?: WorkflowExecutionAuthorityStore;
  authorityProvider?: WorkflowExecutionAuthorityProvider | null;
  serviceProvider?: WorkflowExecutionServiceProvider | null;
  /** App-local, transaction-aware workflow event boundary. */
  observability?: WorkflowObservability;
  /** Durable single-owner lease configuration; defaults are production-safe. */
  runtimeOwnership?: WorkflowRuntimeOwnershipOptions;
  /** @internal Plugin-owner callback for retiring stale publication and jobs. */
  onRuntimeOwnershipLost?: (error: WorkflowError, drained: Promise<boolean>) => void | Promise<void>;
}

/** Public mutation authority contract retained for WorkflowService callers. */
export interface WorkflowMutationOptions extends WorkflowEventMutationOptions {}

/** Public captured-actor fence retained for WorkflowService callers. */
export interface WorkflowActorAuthorityFence extends WorkflowCapturedActorAuthorityFence {}

/** Public workflow API and owner of one composed legacy/graph runtime. */
export class WorkflowService {
  private readonly runtime: WorkflowRuntimeStore;
  private readonly repository: WorkflowRepository;
  private readonly executor: WorkflowExecutor;
  private readonly lifecycle: WorkflowLifecycleCoordinator;
  private readonly transitions: WorkflowTransitionController;
  private readonly frontier: WorkflowFrontierPump;
  private readonly graph: WorkflowGraphRuntime;
  private readonly authority: WorkflowExecutionAuthorityGate;
  private readonly observability: WorkflowObservability;
  private readonly scopes: WorkflowScopeBoundary;
  private readonly queries: WorkflowRunQueryService;
  private readonly starts: WorkflowStartCoordinator;
  private readonly events: WorkflowEventCoordinator;
  private readonly systemEventDeliveries: WorkflowSystemEventDeliveryCoordinator;
  private readonly idempotentStarts: WorkflowIdempotentStartCoordinator;
  private readonly ownerLease: WorkflowRuntimeOwnerLease;
  private readonly onRuntimeOwnershipLost: WorkflowServiceOptions['onRuntimeOwnershipLost'];
  private ownershipDrain: Promise<boolean> | null = null;
  private disposed = false;
  private disposalPromise: Promise<void> | null = null;

  constructor(
    private readonly db: ReactiveDB,
    private readonly registry: WorkflowRegistry,
    modeOrOptions: 'single' | 'multi' | WorkflowServiceOptions = {},
    legacyOptions: WorkflowServiceOptions = {},
  ) {
    assertNoLegacyWorkflowMigrationHold(db);
    const options = typeof modeOrOptions === 'string' ? legacyOptions : modeOrOptions;
    const tenancyMode = typeof modeOrOptions === 'string'
      ? modeOrOptions
      : options.tenancyMode ?? 'single';
    const clock = options.clock ?? systemClock;
    this.onRuntimeOwnershipLost = options.onRuntimeOwnershipLost;
    this.observability = options.observability ?? createWorkflowObservability(db);
    this.ownerLease = new WorkflowRuntimeOwnerLease(
      db,
      options.runtimeOwnership,
      this.observability,
    );
    try {
      const authorityProvider = options.authorityProvider ?? null;
      const authorityStore = options.authorityStore
        ?? new WorkflowExecutionAuthorityStore(db, () => clock.now().getTime());
      this.authority = new WorkflowExecutionAuthorityGate(
        db,
        authorityStore,
        authorityProvider,
        options.serviceProvider ?? null,
        () => clock.now(),
        this.observability,
        this.ownerLease,
      );
      const shutdownGraceMs = resolveWorkflowShutdownGraceMs(options.shutdownGraceMs);
      const wakeTimer = options.wakeTimer === undefined
        ? (options.clock ? false : createNativeWorkflowWakeTimer())
        : options.wakeTimer;
      this.runtime = WorkflowRuntimeStore.createOwnerFenced(
        db,
        authorityStore,
        () => clock.now(),
        this.ownerLease,
        options.runtime,
      );
      this.graph = new WorkflowGraphRuntime(db, registry, {
        authority: this.authority,
        runtime: this.runtime,
        now: () => clock.now(),
        shutdownGraceMs,
        interactionAuthority: options.interactionAuthority,
        wakeTimer,
        observability: this.observability,
        runtimeFence: this.ownerLease,
      });
      graphRuntimes.set(this, this.graph);
      this.repository = new WorkflowRepository(db, this.ownerLease);
      this.scopes = new WorkflowScopeBoundary(tenancyMode, this.repository);
      const wakes = new WorkflowWakeCoordinator(clock, wakeTimer, {
        retry: (wake) => this.dispatchAdvance(wake.instanceId, 'retry'),
        timeout: (wake) => this.lifecycle.handleTimeoutWake(wake),
      }, this.observability);
      this.executor = createOwnerFencedWorkflowExecutor(
        db,
        registry,
        this.runtime,
        clock,
        this.repository,
        wakes,
        shutdownGraceMs,
        this.authority,
        this.observability,
        this.ownerLease,
      );
      this.lifecycle = new WorkflowLifecycleCoordinator(
        this.repository,
        registry,
        this.runtime,
        this.executor,
        clock,
        wakes,
        this.observability,
      );
      this.transitions = new WorkflowTransitionController(
        this.repository,
        this.runtime,
        this.executor,
        this.lifecycle,
        clock,
        wakes,
        this.observability,
      );
      const instanceFactory = new WorkflowInstanceFactory(
        registry,
        this.repository,
        clock,
      );
      this.frontier = new WorkflowFrontierPump(
        this.repository,
        this.runtime,
        this.executor,
        clock,
        wakes,
        this.observability,
      );
      const hooks = {
        beginOperation: () => {
          this.assertAvailable();
          this.markOperationStarted();
        },
        advance: (instanceId: string) => this.advanceTrusted(instanceId),
        dispatch: (instanceId: string) => this.dispatchAdvance(instanceId, 'enqueue'),
      };
      this.queries = new WorkflowRunQueryService(
        this.repository,
        this.graph,
        this.scopes,
      );
      this.starts = new WorkflowStartCoordinator(
        registry,
        this.graph,
        instanceFactory,
        this.authority,
        authorityProvider,
        this.scopes,
        this.observability,
        hooks,
      );
      this.idempotentStarts = new WorkflowIdempotentStartCoordinator(db, registry, this.graph, instanceFactory,
        this.repository, this.authority, this.scopes, hooks, this.observability);
      bindWorkflowDeferredStarts(this, { graph: this.graph, authority: this.authority, starts: this.idempotentStarts,
        repository: this.repository, scopes: this.scopes, assertRuntimeCurrent: () => this.assertAvailable(),
        captureActor: context => this.captureActorAuthorityFence(context) });
      this.events = new WorkflowEventCoordinator(
        this.repository,
        this.runtime,
        clock,
        this.scopes,
        hooks,
      );
      this.systemEventDeliveries = new WorkflowSystemEventDeliveryCoordinator(
        db,
        this.repository,
        this.runtime,
        clock,
        this.scopes,
        hooks,
        this.observability,
      );
      this.ownerLease.onLost((error) => this.quiesceAfterOwnershipLoss(error));
    } catch (error) {
      this.ownerLease.release();
      throw error;
    }
  }

  /** Compatibility start for standalone/trusted services without an auth provider. */
  async start(
    name: string,
    input?: unknown,
    startedBy?: string,
    scopeOrOptions: ServiceDataScope | WorkflowStartOptions = {},
    options: WorkflowStartOptions = {},
  ): Promise<string> {
    return this.starts.startCompatibility(
      name,
      input,
      startedBy ?? null,
      scopeOrOptions,
      options,
    );
  }

  /** Scope-bound definition authoring under a live Guardian workflow administrator. No raw manager or scope selector is exposed. */
  definitionsForActor(context: AuthContext, assertCurrentAuthority?: () => void): WorkflowDefinitionAuthoring {
    this.assertAvailable();
    const captured = this.captureActorAuthorityFence(context);
    const principal = workflowAccessPrincipalFromExecutionIdentity(captured.authority.identity);
    const fence = () => {
      this.assertAvailable();
      captured.assertCurrentAuthority();
      assertWorkflowSynchronousAuthority(assertCurrentAuthority);
      if (!principal.administrator) throw new AuthError('Workflow administration is not permitted', 'FORBIDDEN', 403);
    };
    fence();
    const manager = new WorkflowDefinitionManager(this.registry, this.graph.versions,
      workflowDefinitionScopeFromServiceDataScope(scopeFromIdentity(captured.authority.identity)));
    return createWorkflowDefinitionAuthoring(manager, captured.authority.identity.userId, fence, () => {
      if (this.db.getRawDatabase().inTransaction) throw new WorkflowError('Workflow authoring must run outside an existing database transaction', 'WORKFLOW_REQUEST_INVALID', 422);
    });
  }

  /** Start under the exact live Guardian authority of an authenticated request. */
  async startAsActor(
    name: string,
    input: unknown,
    context: AuthContext,
    options: WorkflowStartOptions = {},
    assertCurrentAuthority?: () => void,
  ): Promise<string> {
    return this.starts.startAsActor(
      name,
      input,
      context,
      options,
      assertCurrentAuthority,
    );
  }

  async runAsActor(
    name: string,
    input: unknown,
    context: AuthContext,
    options: WorkflowStartOptions = {},
    assertCurrentAuthority?: () => void,
  ): Promise<string> {
    return this.startAsActor(name, input, context, options, assertCurrentAuthority);
  }

  /** Atomically retain the original actor, pinned graph and request receipt; exact retries cannot start another run. */
  async startAsActorOnce(name: string, input: unknown, context: AuthContext, options: WorkflowActorStartOptions,
    assertCurrentAuthority?: () => void): Promise<WorkflowActorStartResult> {
    return this.startActorOnce(name, input, context, options, assertCurrentAuthority, false);
  }

  /** Same actor seal and permanent receipt as startAsActorOnce, without joining slow initial activities. */
  async enqueueAsActorOnce(name: string, input: unknown, context: AuthContext, options: WorkflowActorStartOptions,
    assertCurrentAuthority?: () => void): Promise<WorkflowActorStartResult> {
    return this.startActorOnce(name, input, context, options, assertCurrentAuthority, true);
  }

  private async startActorOnce(name: string, input: unknown, context: AuthContext, options: WorkflowActorStartOptions,
    assertCurrentAuthority: (() => void) | undefined, deferred: boolean): Promise<WorkflowActorStartResult> {
    const captured = this.captureActorAuthorityFence(context);
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new WorkflowError('Workflow actor start options must be an object', 'WORKFLOW_REQUEST_INVALID', 422);
    const { idempotencyKey, binding, ...startOptions } = options;
    const text = serializeWorkflowRuntimeJson(binding, { code: 'WORKFLOW_REQUEST_INVALID', label: 'Workflow actor start binding' });
    const bindingJson = text === null ? null : serializeWorkflowJson(JSON.parse(text), 'WORKFLOW_REQUEST_INVALID', 422);
    return this.idempotentStarts.startActor(name, input, captured.authority, idempotencyKey, startOptions, bindingJson, {
      assertCurrentAuthority: () => { captured.assertCurrentAuthority(); assertWorkflowSynchronousAuthority(assertCurrentAuthority); },
    }, deferred);
  }

  /** Reconcile a lost start acknowledgement under the same live actor/credential/scope, without running any work. */
  getActorStartReceipt(context: AuthContext, idempotencyKey: string, assertCurrentAuthority?: () => void): WorkflowActorStartResult | null {
    const captured = this.captureActorAuthorityFence(context);
    const fence = () => { captured.assertCurrentAuthority(); assertWorkflowSynchronousAuthority(assertCurrentAuthority); };
    const result = this.idempotentStarts.lookupActor(captured.authority, idempotencyKey, { assertCurrentAuthority: fence });
    fence();
    return result;
  }

  /**
   * Capture a secret-free Guardian authority and return its final-commit fence.
   * Callers must invoke the returned assertion inside their writer transaction.
   */
  captureActorAuthorityFence(context: AuthContext): WorkflowActorAuthorityFence {
    return this.starts.captureActorAuthorityFence(context);
  }

  captureActorAuthorityAssertion(context: AuthContext): () => void {
    return this.starts.captureActorAuthorityAssertion(context);
  }

  /** Explicit, auditable privileged entry point for schedulers and plugins. */
  async startAsSystem(
    name: string,
    input: unknown,
    system: WorkflowSystemExecutionOptions,
    options: WorkflowStartOptions = {},
  ): Promise<string> {
    return this.starts.startAsSystem(name, input, system, options);
  }

  /** Commit one privileged run per stable effect key; all replays return its original acknowledgement. */
  async startAsSystemOnce(name: string, input: unknown, system: WorkflowSystemStartOptions,
    options: WorkflowStartOptions = {}, mutation: WorkflowSystemStartMutation = {}): Promise<WorkflowSystemStartResult> {
    return this.idempotentStarts.start(name, input, system, options, mutation);
  }

  /** Commit the same permanent start receipt, then dispatch owned work without waiting on its activities. */
  async enqueueAsSystemOnce(name: string, input: unknown, system: WorkflowSystemStartOptions,
    options: WorkflowStartOptions = {}, mutation: WorkflowSystemStartMutation = {}): Promise<WorkflowSystemStartResult> {
    return this.idempotentStarts.start(name, input, system, options, mutation, true);
  }

  async runAsSystem(
    name: string,
    input: unknown,
    system: WorkflowSystemExecutionOptions,
    options: WorkflowStartOptions = {},
  ): Promise<string> {
    return this.startAsSystem(name, input, system, options);
  }

  async run(
    name: string,
    input?: unknown,
    startedBy?: string,
    scopeOrOptions: ServiceDataScope | WorkflowStartOptions = {},
    options: WorkflowStartOptions = {},
  ): Promise<string> {
    return this.start(name, input, startedBy, scopeOrOptions, options);
  }

  /** Scope-check an external advance; internal pumps use the trusted path. */
  async advance(instanceId: string, scope?: ServiceDataScope): Promise<void> {
    if (scope || this.scopes.requiresExplicitScope()) {
      this.scopes.requireInstance(instanceId, this.scopes.requireScope(scope));
    }
    return this.advanceTrusted(instanceId);
  }

  /** Persist an event as an inbox item, then let the legal frontier claim it. */
  async sendEvent(
    instanceId: string,
    eventName: string,
    payload?: unknown,
    sentBy?: string,
    scopeOrActor?: ServiceDataScope | WorkflowInteractionActor,
    explicitActor?: WorkflowInteractionActor,
    mutation: WorkflowMutationOptions = {},
  ): Promise<boolean> {
    return this.events.sendEvent(
      instanceId,
      eventName,
      payload,
      sentBy,
      scopeOrActor,
      explicitActor,
      mutation,
    );
  }

  /** Explicit privileged event responder with a MAC-sealed system identity. */
  async sendEventAsSystem(
    instanceId: string,
    eventName: string,
    payload: unknown,
    system: WorkflowSystemExecutionOptions,
  ): Promise<boolean> {
    return this.events.sendEventAsSystem(instanceId, eventName, payload, system);
  }

  /**
   * Deliver one privileged event exactly once per principal/scope/key command.
   * Replays return the original acknowledgement and re-kick a running frontier.
   */
  async deliverEventAsSystem(
    instanceId: string,
    eventName: string,
    payload: unknown,
    options: WorkflowSystemEventDeliveryOptions,
    mutation: WorkflowSystemEventDeliveryMutation = {},
  ): Promise<WorkflowSystemEventDeliveryResult> {
    return this.systemEventDeliveries.deliver(
      instanceId,
      eventName,
      payload,
      options,
      mutation,
    );
  }

  /** Commit an idempotent system event without holding the caller behind its resumed workflow activities. */
  async enqueueEventAsSystem(instanceId: string, eventName: string, payload: unknown,
    options: WorkflowSystemEventDeliveryOptions, mutation: WorkflowSystemEventDeliveryMutation = {}): Promise<WorkflowSystemEventDeliveryResult> {
    return this.systemEventDeliveries.deliver(instanceId, eventName, payload, options, mutation, true);
  }

  cancel(
    instanceId: string,
    scope?: ServiceDataScope,
    mutation: WorkflowMutationOptions = {},
  ): void {
    this.assertAvailable();
    this.markOperationStarted();
    this.scopes.requireInstance(instanceId, this.scopes.requireScope(scope));
    if (this.graph.isGraphInstance(instanceId)) {
      this.graph.cancel(instanceId, mutation.assertCurrentAuthority);
    } else this.transitions.cancel(instanceId, mutation.assertCurrentAuthority);
  }

  stop(
    instanceId: string,
    scope?: ServiceDataScope,
    mutation: WorkflowMutationOptions = {},
  ): void {
    this.cancel(instanceId, scope, mutation);
  }

  pause(
    instanceId: string,
    scope?: ServiceDataScope,
    mutation: WorkflowMutationOptions = {},
  ): void {
    this.assertAvailable();
    this.markOperationStarted();
    this.scopes.requireInstance(instanceId, this.scopes.requireScope(scope));
    if (this.graph.isGraphInstance(instanceId)) {
      this.graph.pause(instanceId, mutation.assertCurrentAuthority);
    } else this.transitions.pause(instanceId, mutation.assertCurrentAuthority);
  }

  async resume(
    instanceId: string,
    scope?: ServiceDataScope,
    mutation: WorkflowMutationOptions = {},
  ): Promise<void> {
    this.assertAvailable();
    this.markOperationStarted();
    this.scopes.requireInstance(instanceId, this.scopes.requireScope(scope));
    if (this.graph.isGraphInstance(instanceId)) {
      await this.graph.resume(instanceId, mutation.assertCurrentAuthority);
      return;
    }
    await this.transitions.resume(
      instanceId,
      () => this.assertAvailable(),
      (id) => this.advanceTrusted(id),
      mutation.assertCurrentAuthority,
    );
  }

  async pollRetries(): Promise<number> {
    if (this.disposed) return 0;
    this.assertAvailable();
    const legacy = this.lifecycle.pollRetries((instanceId, phase) => {
      this.dispatchAdvance(instanceId, phase);
    });
    return legacy + this.graph.pollRetries();
  }

  pollTimeouts(): number {
    if (this.disposed) return 0;
    this.assertAvailable();
    return this.lifecycle.pollTimeouts() + this.graph.pollTimeouts();
  }

  /** Preflight every live handler, normalize crash-left work, then publish. */
  async recoverInFlight(onReady?: () => void): Promise<number> {
    // Recovery is initialization-only, so it must not mark an ordinary
    // operation started; it must still reject disposed or stale ownership
    // before reading or validating any durable run.
    this.assertAvailable();
    assertNoLegacyWorkflowMigrationHold(this.db);
    this.idempotentStarts.validateRecovery();
    for (const instance of this.repository.listNonterminalInstances()) {
      this.authority.validateRecoveryInstance(instance.instance_id);
    }
    let graph = 0;
    const legacy = await this.lifecycle.recoverInFlight(
      (instanceId, phase) => this.dispatchAdvance(instanceId, phase),
      () => this.assertAvailable(),
      () => {
        graph = this.graph.prepareRecovery();
        onReady?.();
      },
    );
    this.graph.activateRecovery();
    return legacy + graph;
  }

  dispose(): Promise<void> {
    if (this.disposalPromise) return this.disposalPromise;
    this.disposed = true;
    this.frontier.stop();
    this.disposalPromise = (async () => {
      if (this.ownershipDrain) {
        await this.ownershipDrain;
        this.ownerLease.release();
        return;
      }
      const failures: unknown[] = [];
      try {
        if (this.ownerLease.isCurrent()) await this.lifecycle.dispose();
        else await this.lifecycle.disposeWithoutPersistence();
      } catch (error) {
        failures.push(error);
      }
      try {
        await this.frontier.drain();
      } catch (error) {
        failures.push(error);
      }
      try {
        await this.graph.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        this.ownerLease.release();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(failures, 'Workflow runtimes failed to dispose');
      }
    })();
    return this.disposalPromise;
  }

  /** @internal Native dependency teardown only, never request/activity projection.
   * Call after dispose()/owner stop retires intake. Unlike dispose's public
   * grace period, this joins actual authored callbacks without a time bound.
   * It performs no database/current-authority operations and restores no rights.
   */
  async drainPhysical(): Promise<void> {
    await Promise.all([this.executor.drainPhysical(), this.graph.drainPhysical()]);
  }

  getInstance(instanceId: string, scope?: ServiceDataScope): WorkflowInstanceRecord | null {
    return this.queries.getInstance(instanceId, scope);
  }

  get(instanceId: string, scope?: ServiceDataScope): WorkflowInstanceRecord | null {
    return this.getInstance(instanceId, scope);
  }

  getSteps(instanceId: string, scope?: ServiceDataScope): WorkflowStepRecord[] {
    return this.queries.getSteps(instanceId, scope);
  }

  getEvents(instanceId: string, scope?: ServiceDataScope): WorkflowEventRecord[] {
    return this.queries.getEvents(instanceId, scope);
  }

  /** Payload-free, scope-checked topology for a run visualization. */
  getPublicTopology(
    instanceId: string,
    scope?: ServiceDataScope,
  ): WorkflowPublicTopology | null {
    return this.queries.getPublicTopology(instanceId, scope);
  }

  listInstances(filter: WorkflowInstanceListFilter = {}): WorkflowInstanceRecord[] {
    return this.queries.listInstances(filter);
  }

  list(filter?: WorkflowInstanceListFilter): WorkflowInstanceRecord[] {
    return this.listInstances(filter);
  }

  private async advanceTrusted(instanceId: string): Promise<void> {
    if (this.disposed) return;
    this.ownerLease.assertCurrent();
    this.markOperationStarted();
    if (this.graph.isGraphInstance(instanceId)) return this.graph.advance(instanceId);
    return this.frontier.advance(instanceId, () => this.advanceTrusted(instanceId));
  }

  private dispatchAdvance(instanceId: string, phase: WorkflowDispatchPhase): void {
    // Admission/publication retain the caller's attribution. The durable
    // frontier and its failure observer own work beyond that caller's lifetime;
    // actor execution authority remains sealed and independently revalidated.
    withoutLoggingAttribution(() => {
      void this.advanceTrusted(instanceId).catch((error) => {
        this.observability.emitNow(OBS_CODES.WORKFLOW_ADVANCE_FAILED, {
          error,
          metadata: { instanceId, phase },
        });
      });
    });
  }

  private assertAvailable(): void {
    if (this.disposed) {
      throw new WorkflowError(
        'Workflow service is not available',
        'WORKFLOW_NOT_READY',
        503,
      );
    }
    this.ownerLease.assertCurrent();
  }

  private markOperationStarted(): void {
    this.lifecycle.markOperationStarted();
  }

  private quiesceAfterOwnershipLoss(error: WorkflowError): void {
    if (this.disposed) return;
    this.frontier.stop();
    const drain = Promise.withResolvers<boolean>();
    this.ownershipDrain = drain.promise;
    let ownerQuiescence: Promise<unknown>;
    try {
      // Run the callback prefix synchronously so stale publication and
      // scheduler jobs disappear before the losing operation returns.
      ownerQuiescence = Promise.resolve(this.onRuntimeOwnershipLost?.(error, drain.promise));
    } catch (callbackError) {
      ownerQuiescence = Promise.reject(callbackError);
    }
    // The owner can await this drain before reacquiring. Never include the
    // owner's callback in its own barrier or rerun disposal on a stale owner.
    void Promise.allSettled([
      this.lifecycle.disposeWithoutPersistence(true),
      this.frontier.drain(),
      this.graph.dispose(true),
    ]).then((settlements) => {
      drain.resolve(settlements.every(result => result.status === 'fulfilled'));
      for (const settlement of settlements) {
        if (settlement.status === 'rejected') {
          this.observability.emitNow(OBS_CODES.WORKFLOW_ADVANCE_FAILED, {
            error: settlement.reason,
            metadata: { phase: 'ownership-loss-quiescence', cause: error.code },
          });
        }
      }
    });
    void ownerQuiescence.catch(reason => {
      this.observability.emitNow(OBS_CODES.WORKFLOW_ADVANCE_FAILED, {
        error: reason,
        metadata: { phase: 'ownership-loss-callback', cause: error.code },
      });
    });
  }
}
