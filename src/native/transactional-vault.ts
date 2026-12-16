/** Transactional persistence for hosts sharing a native installation across processes. */

import { raceWithSignal, throwIfAborted } from './abort';
import type { NativeSecureVault } from './adapter-types';
import { NativeApprovalCommitPending, NativeAuthError } from './errors';
import { supersededOperation } from './lifecycle';
import type { NativeStoredSession } from './oidc-types';

/** Revision snapshots belong to one loaded object, never mutable global session state. */
export class TransactionalSessionVault {
  private readonly revisions = new WeakMap<NativeStoredSession, string>();

  constructor(private readonly host: NativeSecureVault, private readonly key: string) {}

  /** Queue in the OS adapter without holding a database transaction during issuer calls. */
  run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    return this.host.withSessionLock!(this.key, signal, async () => {
      throwIfAborted(signal);
      return operation();
    });
  }

  /** Read committed storage only. Empty data still carries a non-reusable revision. */
  async snapshot(): Promise<{revision: string; value: string | null}> {
    const data = await this.host.readSession!(this.key);
    if (!data || typeof data.revision !== 'string' || !data.revision
      || (data.value !== null && typeof data.value !== 'string')) {
      throw new NativeAuthError('Invalid session snapshot.', 'NATIVE_VAULT_DATA_INVALID');
    }
    return data;
  }

  /** Retain the exact revision used by this operation across asynchronous work. */
  remember(session: NativeStoredSession, revision: string): void {
    this.revisions.set(session, revision);
  }

  /** Reject stale completions. Confirm a successful durable commit before releasing access. */
  async replace(
    expected: NativeStoredSession | string | undefined,
    next: NativeStoredSession | null,
    signal?: AbortSignal,
  ): Promise<void> {
    const revision = typeof expected === 'string' ? expected : expected && this.revisions.get(expected);
    if (!revision) throw supersededOperation();
    if (signal) throwIfAborted(signal);
    const value = next && JSON.stringify({ version: 1, value: next });
    // Only a new approval writes a session against the PKCE snapshot revision.
    // A missing reply or failed readback can follow a successful durable write.
    const approval = typeof expected === 'string' && next !== null;
    let accepted: boolean;
    try {
      const result = this.host.compareAndSetSession!(this.key, revision, value);
      accepted = await (signal ? raceWithSignal(result, signal) : result);
      if (accepted === true && next) {
        const latest = await (signal ? raceWithSignal(this.snapshot(), signal) : this.snapshot());
        if (latest.revision === revision || latest.value !== value) throw supersededOperation();
        this.remember(next, latest.revision);
      }
    } catch (error) {
      if (approval) throw new NativeApprovalCommitPending();
      throw error;
    }
    if (approval && typeof accepted !== 'boolean') throw new NativeApprovalCommitPending();
    if (accepted !== true) throw supersededOperation();
  }
}
