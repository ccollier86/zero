/** Recovery runs only after a published owner loses its lease. No idle timer. */
import { createZeroRuntimeServiceKey } from '../runtime/zero-app-runtime';
import { WorkflowError } from './workflow-error';

export type WorkflowReadiness = 'not-ready' | 'recovering' | 'ready' | 'restart-required';
export const ZERO_WORKFLOW_READINESS = createZeroRuntimeServiceKey<() => WorkflowReadiness>('Workflow readiness');

/** A held handler, adapter or Guardian initializer cannot keep readiness ambiguous forever. */
export async function withinRecoveryGrace<T>(operation: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  const expired = Promise.withResolvers<never>();
  const cancel = () => expired.reject(new WorkflowError('Workflow recovery interrupted', 'WORKFLOW_DRAINING', 503));
  const timer = setTimeout(cancel, ms);
  timer.unref?.();
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    return await Promise.race([operation, expired.promise]);
  } finally {
    signal.removeEventListener('abort', cancel);
    clearTimeout(timer);
  }
}

/** Only retry known contention *before* a generation has started recovery. */
export async function reacquireWorkflowOwner(signal: AbortSignal, initialize: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.round((100 + 100 * Math.random()) * 2 ** attempt));
      timer.unref?.();
      signal.addEventListener('abort', finish, { once: true });
    });
    signal.throwIfAborted();
    try {
      await initialize();
      return;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : null;
      if (attempt >= 4 || !(code === 'WORKFLOW_RUNTIME_OWNED' || code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED')) {
        throw error;
      }
    }
  }
}
