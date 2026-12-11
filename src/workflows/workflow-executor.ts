/**
 * Invokes legacy workflow handlers and owns their cancellation lifecycle.
 *
 * Durable attempt preparation/commits live in WorkflowAttemptCoordinator;
 * Guardian authority resolution and app-service projection live in the shared
 * execution-authority gate.
 */

import type { ReactiveDB } from '../sync/reactive-db';
import { OBS_CODES } from '../observability/codes';
import type { StepContext } from './types';
import {
  WorkflowAttemptCoordinator,
  type PreparedWorkflowExecution,
} from './workflow-attempt-coordinator';
import {
  WorkflowExecutionAuthorityStore,
} from './workflow-execution-authority';
import {
  WorkflowExecutionAuthorityGate,
  WorkflowAuthorityChangedError,
  workflowExecutionAuthorityGateUsesDatabase,
  type WorkflowAuthorityLease,
} from './workflow-execution-authority-gate';
import { WorkflowExecutionTracker } from './workflow-execution-tracker';
import { formatWorkflowError, WorkflowError } from './workflow-error';
import {
  WorkflowRepository,
  workflowRepositoryUsesDatabase,
} from './workflow-repository';
import type { WorkflowRegistry } from './workflow-registry';
import {
  WorkflowRuntimeStore,
  workflowRuntimeStoreUsesDatabase,
} from './workflow-runtime-store';
import {
  DEFAULT_WORKFLOW_SHUTDOWN_GRACE_MS,
  resolveWorkflowShutdownGraceMs,
} from './workflow-shutdown-policy';
import { WorkflowWakeCoordinator } from './workflow-wake-coordinator';
import { serializeWorkflowRuntimeJson } from './workflow-runtime-json';
import {
  createUnmanagedWorkflowRuntimeFence,
  workflowRuntimeTransaction,
  type WorkflowRuntimeFence,
} from './workflow-runtime-fence';
import {
  createWorkflowObservability,
  type WorkflowObservability,
} from './workflow-observability';

export { WorkflowAuthorityChangedError } from './workflow-execution-authority-gate';

export interface WorkflowClock {
  now(): Date;
}

const systemClock: WorkflowClock = { now: () => new Date() };
const OWNER_FENCED_EXECUTOR_CONSTRUCTION = Symbol('owner-fenced-workflow-executor');

interface OwnerFencedExecutorConstruction {
  readonly capability: typeof OWNER_FENCED_EXECUTOR_CONSTRUCTION;
  readonly runtimeFence: WorkflowRuntimeFence;
}

export type WorkflowExecutionResult =
  | 'completed'
  | 'skipped'
  | 'waiting'
  | 'retry-scheduled'
  | 'failed'
  | 'timed-out'
  | 'stale';

/**
 * Low-level standalone compatibility executor.
 *
 * @deprecated Managed applications should use WorkflowService. Direct
 * executors are fenced out while a managed workflow runtime owns the database.
 */
export class WorkflowExecutor {
  private readonly attempts: WorkflowAttemptCoordinator;
  private readonly executions: WorkflowExecutionTracker;
  private readonly repository: WorkflowRepository;
  private readonly authority: WorkflowExecutionAuthorityGate;
  private readonly runtimeFence: WorkflowRuntimeFence;
  private disposed = false;

  constructor(
    db: ReactiveDB,
    registry: WorkflowRegistry,
    runtime?: WorkflowRuntimeStore,
    clock?: WorkflowClock,
    repository?: WorkflowRepository,
    wakes?: WorkflowWakeCoordinator,
    shutdownGraceMs?: number,
    authority?: WorkflowExecutionAuthorityGate,
    observability?: WorkflowObservability,
  );
  constructor(
    private readonly db: ReactiveDB,
    private readonly registry: WorkflowRegistry,
    runtime: WorkflowRuntimeStore | undefined = undefined,
    clock: WorkflowClock = systemClock,
    repository: WorkflowRepository | undefined = undefined,
    wakes: WorkflowWakeCoordinator | undefined = undefined,
    shutdownGraceMs = DEFAULT_WORKFLOW_SHUTDOWN_GRACE_MS,
    authority: WorkflowExecutionAuthorityGate | undefined = undefined,
    private readonly observability: WorkflowObservability = createWorkflowObservability(db),
    internal?: OwnerFencedExecutorConstruction,
  ) {
    assertExecutorCollaboratorDatabases(db, runtime, repository, authority);
    // Public construction is always unmanaged. Only the module-private
    // capability used by WorkflowService can install an exact owner fence;
    // passing an arbitrary tenth argument cannot disable ownership checks.
    this.runtimeFence = internal?.capability === OWNER_FENCED_EXECUTOR_CONSTRUCTION
      ? internal.runtimeFence
      : createUnmanagedWorkflowRuntimeFence(db);
    this.repository = repository ?? new WorkflowRepository(db, this.runtimeFence);
    const authorityStore = new WorkflowExecutionAuthorityStore(
      db,
      () => clock.now().getTime(),
    );
    this.authority = authority ?? new WorkflowExecutionAuthorityGate(
      db,
      authorityStore,
      null,
      null,
      () => clock.now(),
      this.observability,
      this.runtimeFence,
    );
    const ownedRuntime = runtime ?? new WorkflowRuntimeStore(
      db,
      this.authority.store,
      () => clock.now(),
      this.runtimeFence,
    );
    const wakeCoordinator = wakes ?? new WorkflowWakeCoordinator(clock, false, {
      retry: () => undefined,
      timeout: () => undefined,
    }, this.observability);
    this.attempts = new WorkflowAttemptCoordinator(
      this.repository,
      ownedRuntime,
      clock,
      wakeCoordinator,
      this.observability,
    );
    this.executions = new WorkflowExecutionTracker(
      resolveWorkflowShutdownGraceMs(shutdownGraceMs),
      this.observability,
    );
  }

  /** Execute one eligible step and return its durable outcome. */
  async executeStep(instanceId: string, stepId: string): Promise<WorkflowExecutionResult> {
    if (this.disposed) {
      throw new WorkflowError(
        'Workflow executor is not available',
        'WORKFLOW_NOT_READY',
        503,
      );
    }
    // A pause/cancel aborts the logical attempt immediately, but a handler can
    // ignore its signal. Never overlap a replacement with that physical call.
    if (this.executions.isStepActive(stepId)) return 'stale';
    const preparation = this.transaction(() => this.attempts.prepare(instanceId, stepId));
    if (preparation.kind !== 'execute') {
      if (preparation.kind === 'timed-out') {
        this.attempts.emitTimeout(instanceId, stepId);
      }
      if (preparation.kind === 'failed') {
        this.observability.emitAfterCommit(OBS_CODES.WORKFLOW_INSTANCE_FAILED, {
          error: preparation.cause,
          metadata: { instanceId, stepId, reason: 'preparation' },
        });
      }
      return preparation.kind;
    }

    const prepared = preparation.prepared;
    const controller = new AbortController();
    const authorityLease = this.transaction(() => this.authority.begin({
      instanceId,
      leaseId: stepId,
      executionId: prepared.attemptId,
      signal: controller.signal,
      isCurrent: () => this.attempts.isCurrent(prepared),
    }));
    if (!authorityLease) {
      this.transaction(() => this.attempts.release(prepared));
      return this.authorityOutcome(instanceId);
    }

    try {
      return await this.executePrepared(prepared, authorityLease, controller);
    } finally {
      this.transaction(() => this.authority.release(authorityLease));
    }
  }

  abortInstance(instanceId: string, reason: string): void {
    try {
      this.transaction(() => this.authority.releaseInstance(instanceId));
    } finally {
      // Even a stale unmanaged executor must stop its own physical work when
      // the durable release is rejected by a successor's ownership fence.
      this.executions.abortInstance(instanceId, reason);
    }
  }

  abortStep(stepId: string, reason: string): void {
    this.executions.abortStep(stepId, reason);
  }

  isInstanceDraining(instanceId: string): boolean {
    return this.executions.isInstanceActive(instanceId);
  }

  dispose(requireDrain = false): Promise<void> {
    this.disposed = true;
    return this.executions.dispose(requireDrain);
  }

  /** @internal Raw authored handler settlement, independent of dispose grace. */
  drainPhysical(): Promise<void> { return this.executions.drainPhysical(); }

  private async executePrepared(
    prepared: PreparedWorkflowExecution,
    authorityLease: WorkflowAuthorityLease,
    controller: AbortController,
  ): Promise<WorkflowExecutionResult> {
    const { instanceId, step } = prepared;
    const handler = this.registry.getHandler(prepared.handlerName);
    if (!handler) {
      this.transaction(() => this.attempts.release(prepared));
      this.observability.emitNow(OBS_CODES.WORKFLOW_HANDLER_MISSING, {
        metadata: {
          instanceId,
          stepId: step.step_id,
          stepIndex: step.step_index,
          handler: prepared.handlerName,
        },
      });
      throw new WorkflowError(
        `Workflow handler "${prepared.handlerName}" is not registered`,
        'WORKFLOW_HANDLER_NOT_REGISTERED',
        500,
      );
    }
    if (this.disposed) {
      this.transaction(() => this.attempts.release(prepared));
      return 'stale';
    }
    // ReactiveDB listeners run synchronously as prepare commits. A listener
    // can pause/cancel/timeout before this attempt is registered in memory.
    if (!this.transaction(() => this.attempts.isCurrent(prepared))) return 'stale';
    const context: StepContext = Object.freeze({
      input: prepared.input,
      workflowInput: prepared.workflowInput,
      instanceId,
      stepIndex: step.step_index,
      attempt: step.retries,
      attemptId: prepared.attemptId,
      idempotencyKey: `workflow:${instanceId}:step:${step.step_index}`,
      signal: controller.signal,
      execution: authorityLease.context.execution,
      zero: authorityLease.context.zero,
      assertCurrentAuthority: authorityLease.context.assertCurrentAuthority,
      ...(prepared.waitEvent
        ? {
            waitEvent: Object.freeze({
              id: prepared.waitEvent.eventId,
              name: prepared.waitEvent.name,
              payload: prepared.waitEvent.payload,
            }),
          }
        : {}),
    });
    // Defer invocation by one microtask so physical tracking is published
    // before any synchronous handler prefix can reenter workflow controls.
    const invocation = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw abortReason(controller.signal);
      return handler(context);
    });
    this.executions.track(
      instanceId,
      step.step_id,
      prepared.attemptId,
      controller,
      invocation,
    );

    try {
      const output = await raceWithAbort(invocation, controller.signal);
      if (this.disposed) return 'stale';
      let serialized: string | null;
      try {
        serialized = serializeWorkflowRuntimeJson(output, {
          code: 'WORKFLOW_ACTIVITY_OUTPUT_INVALID',
          label: 'Workflow handler output',
          invalidStatus: 500,
          limitStatus: 500,
        });
      } catch (error) {
        return this.commitFailure(prepared, authorityLease, error, false);
      }
      const result = this.transaction(() => this.attempts.commitSuccess(
        prepared,
        serialized,
        () => this.authority.validate(authorityLease),
      ));
      if (result === 'stale') return this.authorityOutcome(instanceId);
      if (result === 'timed-out') this.attempts.emitTimeout(instanceId, step.step_id);
      return result;
    } catch (error) {
      // Disposal already normalized durable running rows. The physical
      // invocation remains observed by the tracker, but must never touch the
      // repository after the teardown boundary begins.
      if (this.disposed) return 'stale';
      return this.commitFailure(
        prepared,
        authorityLease,
        error,
        !(error instanceof WorkflowAuthorityChangedError),
      );
    }
  }

  private commitFailure(
    prepared: PreparedWorkflowExecution,
    authorityLease: WorkflowAuthorityLease,
    error: unknown,
    retryable: boolean,
  ): WorkflowExecutionResult {
    const result = this.transaction(() => this.attempts.commitFailure(
      prepared,
      formatWorkflowError(error),
      retryable,
      error,
      () => this.authority.validate(authorityLease),
    ));
    if (result === 'stale') return this.authorityOutcome(prepared.instanceId);
    if (result === 'timed-out') {
      this.attempts.emitTimeout(prepared.instanceId, prepared.step.step_id);
    }
    return result;
  }

  private authorityOutcome(instanceId: string): WorkflowExecutionResult {
    return this.transaction(() => this.repository.getInstance(instanceId))?.status === 'failed'
      ? 'failed'
      : 'stale';
  }

  private transaction<T>(operation: () => T): T {
    return workflowRuntimeTransaction(this.db, this.runtimeFence, operation);
  }
}

function assertExecutorCollaboratorDatabases(
  db: ReactiveDB,
  runtime: WorkflowRuntimeStore | undefined,
  repository: WorkflowRepository | undefined,
  authority: WorkflowExecutionAuthorityGate | undefined,
): void {
  const mismatch = runtime && !workflowRuntimeStoreUsesDatabase(runtime, db)
    ? 'runtime store'
    : repository && !workflowRepositoryUsesDatabase(repository, db)
      ? 'repository'
      : authority && !workflowExecutionAuthorityGateUsesDatabase(authority, db)
        ? 'authority gate'
        : null;
  if (!mismatch) return;
  throw new WorkflowError(
    `Injected workflow ${mismatch} must use the executor database`,
    'WORKFLOW_CONFIG_INVALID',
    500,
  );
}

/** @internal Construct the executor sharing one WorkflowService generation. */
export function createOwnerFencedWorkflowExecutor(
  db: ReactiveDB,
  registry: WorkflowRegistry,
  runtime: WorkflowRuntimeStore,
  clock: WorkflowClock,
  repository: WorkflowRepository,
  wakes: WorkflowWakeCoordinator,
  shutdownGraceMs: number,
  authority: WorkflowExecutionAuthorityGate,
  observability: WorkflowObservability,
  runtimeFence: WorkflowRuntimeFence,
): WorkflowExecutor {
  return Reflect.construct(WorkflowExecutor, [
    db,
    registry,
    runtime,
    clock,
    repository,
    wakes,
    shutdownGraceMs,
    authority,
    observability,
    {
      capability: OWNER_FENCED_EXECUTOR_CONSTRUCTION,
      runtimeFence,
    } satisfies OwnerFencedExecutorConstruction,
  ]) as WorkflowExecutor;
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw abortReason(signal);
  let removeAbortListener: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener('abort', onAbort);
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    removeAbortListener();
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error('Workflow execution aborted');
}
