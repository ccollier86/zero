/**
 * Stable public graph-runtime facade.
 *
 * Delegates dependency assembly, atomic starts, and frontier driving to focused
 * collaborators while preserving the framework's graph lifecycle API.
 */

import type { ReactiveDB } from '../sync/reactive-db';
import type { CompiledWorkflowDefinition } from './workflow-compiler';
import type { WorkflowAccessPrincipal } from './workflow-access';
import { workflowAccessPrincipalFromExecutionIdentity } from './workflow-access';
import type { WorkflowDeferredStartPhysicalSettlement, WorkflowPinnedStart, WorkflowRegisteredCatalogStamp } from './workflow-deferred-start-contract';
import { isApplicationWorkflowDefinition } from './workflow-definition-scope';
import { WorkflowError } from './workflow-error';
import type { WorkflowPersistedExecutionAuthority } from './workflow-execution-authority';
import type { StartWorkflowGraphOptions } from './workflow-graph-definition-resolver';
import type {
  SubmitWorkflowInteractionInput,
  WorkflowInteractionSubmissionResult,
} from './workflow-interaction-service';
import type { WorkflowInteractionRecord } from './workflow-interaction-store';
import {
  toPublicWorkflowGraphTopology,
  type WorkflowPublicTopology,
} from './workflow-public-topology';
import type { WorkflowRegistry } from './workflow-registry';
import {
  createWorkflowGraphRuntimeComposition,
  type WorkflowGraphRuntimeComposition,
  type WorkflowGraphRuntimeCompositionOptions,
} from './workflow-graph-runtime-composition';
import type { WorkflowInstanceRecord, WorkflowStepRecord } from './types';
import type {
  ObserveWorkflowInstancesOptions,
  WorkflowInstanceTransitionListener,
} from './workflow-instance-observer';

export interface WorkflowGraphRuntimeOptions
  extends WorkflowGraphRuntimeCompositionOptions {}
export type { StartWorkflowGraphOptions } from './workflow-graph-definition-resolver';
export class WorkflowGraphRuntime {
  readonly versions: WorkflowGraphRuntimeComposition['versions'];
  readonly interactions: WorkflowGraphRuntimeComposition['interactions'];
  readonly memory: WorkflowGraphRuntimeComposition['memory'];
  private readonly store: WorkflowGraphRuntimeComposition['store'];
  private readonly runtime: WorkflowGraphRuntimeComposition['runtime'];
  private readonly activityExecutor: WorkflowGraphRuntimeComposition['activityExecutor'];
  private readonly interactionValidator: WorkflowGraphRuntimeComposition['interactionValidator'];
  private readonly transitions: WorkflowGraphRuntimeComposition['transitions'];
  private readonly wakes: WorkflowGraphRuntimeComposition['wakes'];
  private readonly instances: WorkflowGraphRuntimeComposition['instances'];
  private readonly driver: WorkflowGraphRuntimeComposition['driver'];
  private readonly starts: WorkflowGraphRuntimeComposition['starts'];
  private readonly definitions: WorkflowGraphRuntimeComposition['definitions'];
  private readonly recovery: WorkflowGraphRuntimeComposition['recovery'];
  private readonly authority: WorkflowGraphRuntimeComposition['authority'];
  private readonly now: WorkflowGraphRuntimeComposition['now'];
  private readonly instanceObserver: WorkflowGraphRuntimeComposition['instanceObserver'];
  private disposed = false;

  constructor(
    db: ReactiveDB,
    private readonly registry: WorkflowRegistry,
    options: WorkflowGraphRuntimeOptions,
  ) {
    const composition = createWorkflowGraphRuntimeComposition(db, registry, options, {
      advance: (instanceId) => this.advance(instanceId),
      dispatch: (instanceId, phase) => this.dispatch(instanceId, phase),
    });
    this.now = composition.now;
    this.authority = composition.authority;
    this.store = composition.store;
    this.runtime = composition.runtime;
    this.versions = composition.versions;
    this.definitions = composition.definitions;
    this.memory = composition.memory;
    this.interactionValidator = composition.interactionValidator;
    this.interactions = composition.interactions;
    this.wakes = composition.wakes;
    this.activityExecutor = composition.activityExecutor;
    this.transitions = composition.transitions;
    this.instances = composition.instances;
    this.driver = composition.driver;
    this.recovery = composition.recovery;
    this.starts = composition.starts;
    this.instanceObserver = composition.instanceObserver;
  }

  async startRegistered(
    definition: CompiledWorkflowDefinition,
    input: unknown,
    startedBy: string | null,
    authority: WorkflowPersistedExecutionAuthority,
    principal: WorkflowAccessPrincipal,
    options: StartWorkflowGraphOptions = {},
    assertCurrentAuthority?: () => void,
  ): Promise<string> {
    this.assertAvailable();
    return this.starts.startRegistered(
      definition,
      input,
      startedBy,
      authority,
      principal,
      options,
      assertCurrentAuthority,
    );
  }

  /** @internal Synchronous creation for enclosing atomic durable command transactions. */
  createRegistered(...args: Parameters<WorkflowGraphRuntimeComposition['starts']['createRegistered']>): string {
    this.assertAvailable();
    return this.starts.createRegistered(...args);
  }

  async startPersisted(
    name: string,
    input: unknown,
    startedBy: string | null,
    authority: WorkflowPersistedExecutionAuthority,
    principal: WorkflowAccessPrincipal,
    options: StartWorkflowGraphOptions = {},
    assertCurrentAuthority?: () => void,
  ): Promise<string> {
    this.assertAvailable();
    return this.starts.startPersisted(
      name,
      input,
      startedBy,
      authority,
      principal,
      options,
      assertCurrentAuthority,
    );
  }

  /** @internal Synchronous creation for enclosing atomic durable command transactions. */
  createPersisted(...args: Parameters<WorkflowGraphRuntimeComposition['starts']['createPersisted']>): string {
    this.assertAvailable();
    return this.starts.createPersisted(...args);
  }

  /** Test tenant namespace ownership before applying global-code fallback. */
  hasPersistedDefinition(
    name: string,
    authority: WorkflowPersistedExecutionAuthority,
  ): boolean {
    return this.starts.hasPersistedDefinition(name, authority);
  }

  /** @internal Exact immutable selection for adjacent durable admissions, never an implicit latest-version start. */
  pinStart(name: string, input: unknown, authority: WorkflowPersistedExecutionAuthority, version: number): WorkflowPinnedStart {
    this.assertAvailable();
    if (!Number.isSafeInteger(version) || version < 1) throw new WorkflowError('A durable start requires an explicit graph version', 'WORKFLOW_REQUEST_INVALID', 422);
    const compiled = this.registry.getCompiledWorkflow(name);
    if (compiled?.format === 'legacy' && !this.hasPersistedDefinition(name, authority)) throw new WorkflowError('Legacy workflows cannot be durably version pinned', 'WORKFLOW_VERSION_CONFLICT', 409);
    const target = this.hasPersistedDefinition(name, authority) || !compiled ? name : compiled;
    const resolved = this.starts.resolveStart(target, input, authority, workflowAccessPrincipalFromExecutionIdentity(authority.identity), { version });
    return Object.freeze({ name: resolved.catalog.name, version: resolved.version.version_number, definitionId: resolved.catalog.definition_id,
      versionId: resolved.version.version_id, fingerprint: resolved.version.fingerprint });
  }

  /** @internal Fixed native catalogs require their exact registered code graph, not normal scoped name precedence.
   * Read-only and available before recovery: publication belongs to normal runtime construction.
   */
  pinRegisteredStart(name: string, input: unknown, authority: WorkflowPersistedExecutionAuthority, version: number): WorkflowPinnedStart {
    this.assertAvailable();
    if (!Number.isSafeInteger(version) || version < 1) throw new WorkflowError('A durable start requires an explicit graph version', 'WORKFLOW_REQUEST_INVALID', 422);
    const compiled = this.registry.getCompiledWorkflow(name);
    if (!compiled) throw new WorkflowError('Registered workflow is not available', 'WORKFLOW_VERSION_NOT_FOUND', 404);
    if (compiled.authoringSource !== 'code' || compiled.format === 'legacy' || compiled.version !== version) {
      throw new WorkflowError('Registered workflow does not match the fixed code version', 'WORKFLOW_VERSION_CONFLICT', 409);
    }
    this.starts.assertRegisteredNamespaceCurrent(name, authority);
    const resolved = this.starts.resolveStart(compiled, input, authority, workflowAccessPrincipalFromExecutionIdentity(authority.identity), { version, source: 'code' });
    if (resolved.catalog.name !== name || resolved.catalog.source !== 'code' || !isApplicationWorkflowDefinition(resolved.catalog)
      || resolved.version.source !== 'code' || resolved.version.definition_id !== resolved.catalog.definition_id
      || resolved.version.version_number !== version || resolved.version.graph_format !== compiled.format
      || resolved.version.schema_version !== compiled.graph.schemaVersion || resolved.version.fingerprint !== compiled.fingerprint
      || resolved.version.graph_json !== compiled.graphJson) {
      throw new WorkflowError('Registered workflow does not match its immutable code version', 'WORKFLOW_VERSION_CONFLICT', 409);
    }
    this.starts.assertRegisteredNamespaceCurrent(name, authority);
    return Object.freeze({ name, version, definitionId: resolved.catalog.definition_id,
      versionId: resolved.version.version_id, fingerprint: resolved.version.fingerprint });
  }

  /** @internal Owner-independent discovery invalidation; deliberately no SQL,
   * authority, scope selection or start. Dispatch still requires the full pin. */
  registeredCatalogStamp(name: string, version: number): WorkflowRegisteredCatalogStamp {
    this.assertAvailable();
    if (!Number.isSafeInteger(version) || version < 1) throw new WorkflowError('A native catalog requires an explicit graph version', 'WORKFLOW_REQUEST_INVALID', 422);
    const compiled = this.registry.getCompiledWorkflow(name);
    if (!compiled) throw new WorkflowError('Registered workflow is not available', 'WORKFLOW_VERSION_NOT_FOUND', 404);
    if (compiled.authoringSource !== 'code' || compiled.format === 'legacy' || compiled.version !== version) {
      throw new WorkflowError('Registered workflow does not match the fixed code version', 'WORKFLOW_VERSION_CONFLICT', 409);
    }
    return Object.freeze({ name, version, format: compiled.format, schemaVersion: compiled.graph.schemaVersion, fingerprint: compiled.fingerprint });
  }

  /** Final tenant-namespace fence for registered legacy-code starts. */
  assertRegisteredNamespaceCurrent(
    name: string,
    authority: WorkflowPersistedExecutionAuthority,
  ): void {
    this.starts.assertRegisteredNamespaceCurrent(name, authority);
  }

  async advance(instanceId: string): Promise<void> {
    if (this.disposed) return;
    return this.driver.advance(instanceId);
  }

  prepareRecovery(): number {
    this.assertAvailable();
    for (const instance of this.store.listNonterminalInstances()) {
      // Authority must fail closed before normalization or publication. A
      // failed validation terminalizes the instance, so recovery.prepare()
      // will exclude it when it obtains its fresh candidate set below.
      if (!this.authority.validateRecoveryInstance(instance.instance_id)) continue;
      this.runtime.validateEventUsage(instance.instance_id);
      this.runtime.validateGraphEventState(instance.instance_id);
    }
    return this.recovery.prepare();
  }

  activateRecovery(): void {
    this.assertAvailable();
    this.recovery.activate();
  }

  pollRetries(): number {
    const ids = this.store.listDueInstanceIds(this.now().toISOString());
    for (const id of ids) this.dispatch(id, 'retry-poll');
    return ids.length;
  }

  pollTimeouts(): number {
    const steps = this.store.listExpiredSteps(this.now().toISOString());
    for (const step of steps) {
      this.instances.expire(step.instance_id, step.step_id, step.timeout_at!);
    }
    const interactions = this.interactions.expireDue();
    interactions.forEach((interaction) => this.dispatch(
      interaction.instanceId,
      'interaction-expiry',
    ));
    return steps.length + interactions.length;
  }

  getInstance(instanceId: string): WorkflowInstanceRecord | null {
    return this.store.getInstance(instanceId);
  }

  isGraphInstance(instanceId: string): boolean {
    return typeof this.store.getInstance(instanceId)?.graph_json === 'string';
  }

  getSteps(instanceId: string): WorkflowStepRecord[] {
    return this.store.listSteps(instanceId);
  }

  /** Trusted committed-row projection used by durable runtime adapters. */
  observeInstances(
    listener: WorkflowInstanceTransitionListener,
    options: ObserveWorkflowInstancesOptions = {},
  ): () => void {
    this.assertAvailable();
    return this.instanceObserver.subscribe(listener, options);
  }

  listInteractions(instanceId: string): WorkflowInteractionRecord[] {
    return this.interactions.list(instanceId);
  }

  /** Resolve and sanitize the immutable version pinned to this exact run. */
  getPublicTopology(instance: WorkflowInstanceRecord): WorkflowPublicTopology {
    try {
      return toPublicWorkflowGraphTopology(instance, this.definitions.resolvePinned(instance));
    } catch (error) {
      if (error instanceof WorkflowError
        && error.code === 'WORKFLOW_STATE_INVALID'
        && error.status === 500) throw error;
      throw new WorkflowError(
        'Workflow run topology is invalid',
        'WORKFLOW_STATE_INVALID',
        500,
      );
    }
  }

  async submitInteraction(
    input: SubmitWorkflowInteractionInput,
  ): Promise<WorkflowInteractionSubmissionResult> {
    this.assertAvailable();
    const result = await this.interactions.submit(input);
    const instance = this.store.getInstance(result.interaction.instanceId);
    if (instance?.status === 'running' && result.interaction.status !== 'open') {
      await this.advance(instance.instance_id);
    }
    return result;
  }

  cancel(instanceId: string, assertCurrentAuthority?: () => void): void {
    this.transitions.cancel(instanceId, assertCurrentAuthority);
    this.interactions.abortInstance(instanceId, new WorkflowError(
      'Workflow interaction cannot be processed after its workflow stopped',
      'WORKFLOW_STATE_INVALID',
      409,
    ));
    this.interactionValidator.abortInstance(instanceId, 'Workflow cancelled');
  }

  pause(instanceId: string, assertCurrentAuthority?: () => void): void {
    this.transitions.pause(instanceId, assertCurrentAuthority);
    this.interactions.abortInstance(instanceId, new WorkflowError(
      'Workflow is paused; retry the interaction response after resume',
      'WORKFLOW_DRAINING',
      409,
      true,
    ));
    this.interactionValidator.abortInstance(instanceId, 'Workflow paused');
  }

  resume(instanceId: string, assertCurrentAuthority?: () => void): Promise<void> {
    if (this.interactionValidator.isInstanceDraining(instanceId)
      || this.interactions.isInstanceDraining(instanceId)) {
      throw new WorkflowError(
        'Workflow is still draining interaction work; retry resume shortly',
        'WORKFLOW_DRAINING',
        409,
        true,
      );
    }
    return this.transitions.resume(
      instanceId,
      (id) => this.advance(id),
      assertCurrentAuthority,
    );
  }

  abortInstance(instanceId: string, reason: string): void {
    this.activityExecutor.abortInstance(instanceId, reason);
    this.interactionValidator.abortInstance(instanceId, reason);
  }

  isInstanceDraining(instanceId: string): boolean {
    return this.activityExecutor.isInstanceDraining(instanceId)
      || this.interactionValidator.isInstanceDraining(instanceId)
      || this.interactions.isInstanceDraining(instanceId);
  }

  async dispose(requireDrain = false): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.driver.stop();
    this.wakes.dispose();
    this.instanceObserver.dispose();
    const executor = this.activityExecutor.dispose(requireDrain);
    const validators = this.interactionValidator.dispose(requireDrain);
    const interactions = this.interactions.dispose(requireDrain);
    const settlements = await Promise.allSettled([
      this.driver.drain(),
      executor,
      validators,
      interactions,
    ]);
    const failures = settlements.flatMap((settlement) => (
      settlement.status === 'rejected' ? [settlement.reason] : []
    ));
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, 'Workflow graph runtime failed to dispose');
    }
  }

  /** @internal Actual admitted callbacks remain joinable after dispose grace. */
  async drainPhysical(): Promise<void> {
    await Promise.all([this.activityExecutor.drainPhysical(), this.interactionValidator.drainPhysical(), this.interactions.drainPhysical()]);
  }

  /** @internal Only the sealed-start bridge supplies the receipt-verified
   * instance and its same-owner birth proof. This is deliberately limited to
   * a private, immutable single activity, with no arbitrary delivery hook.
   */
  observeSealedActivitySettlement(instance: WorkflowInstanceRecord): WorkflowDeferredStartPhysicalSettlement {
    this.assertAvailable();
    const compiled = this.registry.getCompiledWorkflow(instance.name);
    const node = compiled?.graph.nodes[0];
    if (!compiled || compiled.authoringSource !== 'code' || compiled.format !== 'flow'
      || compiled.version !== instance.definition_version || compiled.fingerprint !== instance.graph_fingerprint
      || compiled.graphJson !== instance.graph_json || compiled.graph.nodes.length !== 1 || compiled.graph.edges.length !== 0
      || node?.kind !== 'activity' || !node.activity.version || node.legacyWaitFor !== undefined || node.legacyCondition !== undefined
      || this.registry.activities.get(node.activity.name, node.activity.version)?.databaseCallable !== false) return 'unverified';
    // Resume requires paused, admission/retry/event/timeout/recovery all
    // require live state, and exact start replay never dispatches a terminal
    // instance. A stale kick after this observation cannot reopen the run.
    if (instance.status !== 'completed' && instance.status !== 'failed' && instance.status !== 'cancelled') return 'unsettled';
    if (!instance.completed_at) return 'unverified';
    const id = instance.instance_id;
    if (this.driver.isAdvancing(id) || this.activityExecutor.hasPhysicalInvocation(id)
      || this.interactionValidator.hasPhysicalInvocation(id) || this.interactions.hasPhysicalInvocation(id)) return 'unsettled';
    const steps = this.store.listSteps(id);
    const step = steps[0];
    if (steps.length !== 1 || !step || step.node_id !== node.id || step.node_kind !== 'activity' || step.parent_step_id != null) return 'unverified';
    if (!['completed', 'failed', 'skipped'].includes(step.status) || step.retry_at !== null || step.timeout_at !== null
      || this.wakes.hasStepWake(step.step_id) || this.runtime.hasUnsettledInstanceWork(id)) return 'unsettled';
    return 'settled';
  }

  private dispatch(instanceId: string, phase: string): void {
    this.driver.dispatch(instanceId, phase);
  }

  private assertAvailable(): void {
    if (this.disposed) throw new WorkflowError('Workflow graph runtime is not available', 'WORKFLOW_NOT_READY', 503);
  }

}
