/** Tracks physical handler invocations independently from logical attempts. */

import { OBS_CODES } from '../observability/codes';
import { WorkflowError } from './workflow-error';
import {
  createWorkflowObservability,
  type WorkflowObservability,
} from './workflow-observability';

interface ActiveExecution {
  readonly instanceId: string;
  readonly stepId: string;
  readonly attemptId: string;
  readonly controller: AbortController;
  physicalSettled: Promise<void>;
  physicalDone: boolean;
}

export class WorkflowExecutionTracker {
  private readonly activeByStep = new Map<string, ActiveExecution>();
  // Logical attempt replacement and dispose grace do not settle an authored
  // callback. Retain only its physical lifetime, independently of those maps.
  private readonly physical = new Map<string, Set<ActiveExecution>>();
  private disposed = false;
  private disposalPromise: Promise<void> | null = null;

  constructor(
    private readonly shutdownGraceMs: number,
    private readonly observability: WorkflowObservability = createWorkflowObservability(),
  ) {}

  track(
    instanceId: string,
    stepId: string,
    attemptId: string,
    controller: AbortController,
    invocation: Promise<unknown>,
  ): void {
    const active = {
      instanceId,
      stepId,
      attemptId,
      controller,
      physicalDone: false,
      physicalSettled: Promise.resolve(),
    } as ActiveExecution;
    const invocations = this.physical.get(instanceId) ?? new Set<ActiveExecution>();
    invocations.add(active);
    this.physical.set(instanceId, invocations);
    active.physicalSettled = invocation.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      active.physicalDone = true;
      invocations.delete(active);
      if (!invocations.size) this.physical.delete(instanceId);
      if (this.activeByStep.get(stepId) === active) {
        this.activeByStep.delete(stepId);
      }
    });
    // A callback may already have begun before reentrant disposal. Observe it
    // even then; abort also prevents a deferred invocation body starting late.
    if (this.disposed) { this.abort(active, 'Workflow executor stopped'); return; }
    this.activeByStep.set(stepId, active);
  }

  /** @internal Join actual invocations after intake retirement; no timeout,
   * persistence, authority checks or claim that cancellation stopped a body.
   */
  async drainPhysical(): Promise<void> {
    while (this.physical.size) await Promise.all(
      [...this.physical.values()].flatMap(invocations => [...invocations].map(active => active.physicalSettled)),
    );
  }

  /** Unlike logical activity, an ignored abort and an overwritten attempt remain here. */
  hasPhysicalInvocation(instanceId: string): boolean { return this.physical.has(instanceId); }

  isStepActive(stepId: string): boolean {
    return this.activeByStep.has(stepId);
  }

  isInstanceActive(instanceId: string): boolean {
    for (const active of this.activeByStep.values()) {
      if (active.instanceId === instanceId) return true;
    }
    return false;
  }

  abortInstance(instanceId: string, reason: string | Error): void {
    for (const active of this.activeByStep.values()) {
      if (active.instanceId === instanceId) this.abort(active, reason);
    }
  }

  abortStep(stepId: string, reason: string | Error): void {
    const active = this.activeByStep.get(stepId);
    if (active) this.abort(active, reason);
  }

  dispose(requireDrain = false): Promise<void> {
    if (this.disposalPromise) return this.disposalPromise;
    this.disposed = true;
    const snapshot = [...this.activeByStep.values()];
    for (const active of snapshot) this.abort(active, 'Workflow executor stopped');
    this.disposalPromise = this.drainWithinGrace(snapshot, requireDrain);
    return this.disposalPromise;
  }

  private async drainWithinGrace(snapshot: readonly ActiveExecution[], requireDrain: boolean): Promise<void> {
    if (snapshot.length === 0) return;
    const allSettled = Promise.all(snapshot.map((active) => active.physicalSettled));
    const drained = await settleWithin(allSettled, this.shutdownGraceMs);
    if (drained) return;

    const remaining = snapshot.filter((active) => !active.physicalDone);
    for (const active of remaining) {
      if (this.activeByStep.get(active.stepId) === active) {
        this.activeByStep.delete(active.stepId);
      }
    }
    const instanceIds = [...new Set(remaining.map((active) => active.instanceId))];
    this.observability.emitNow(OBS_CODES.WORKFLOWS_SHUTDOWN_GRACE_EXHAUSTED, {
      metadata: {
        shutdownGraceMs: this.shutdownGraceMs,
        executionCount: remaining.length,
        instanceCount: instanceIds.length,
        stepCount: new Set(remaining.map((active) => active.stepId)).size,
        instanceIdSample: instanceIds.slice(0, 10),
        stepIdSample: remaining.slice(0, 10).map((active) => active.stepId),
        sampleTruncated: remaining.length > 10,
      },
    });
    // Final process teardown may leave a fenced promise behind. An in-process
    // replacement must never replay that attempt alongside live physical work.
    if (requireDrain && remaining.length) {
      throw new WorkflowError('Workflow attempts did not drain', 'WORKFLOW_DRAINING', 503);
    }
  }

  private abort(active: ActiveExecution, reason: string | Error): void {
    if (!active.controller.signal.aborted) {
      active.controller.abort(reason instanceof Error ? reason : new Error(reason));
    }
  }
}

async function settleWithin(promise: Promise<unknown>, graceMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), graceMs);
    timer.unref?.();
  });
  const drained = await Promise.race([promise.then(() => true as const), timeout]);
  if (timer) clearTimeout(timer);
  return drained;
}
