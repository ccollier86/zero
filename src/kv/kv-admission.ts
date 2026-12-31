/** Per-service bounds before work can block behind a key, checkpoint or sync. */
import { KvError } from './kv-errors';

export interface KvMutationPermit {
  charge(bytes: number): void;
  release(): void;
}

function limit(input: number | undefined, fallback: number, name: string): number {
  if (input === undefined) return fallback;
  if (!Number.isSafeInteger(input) || input < 1) {
    throw new KvError('KV_LIMIT_INVALID', name + ' must be a positive safe integer.');
  }
  return input;
}

/**
 * Count admitted calls, including loaders, until completion. Account key bytes
 * and value snapshots as they are created. Work inside a caller's closure,
 * unexamined CAS candidates, live state and the checkpoint are separate costs.
 * No queue of promises waiting for a permit. In particular, a blocked loader
 * cannot deadlock by trying to wait for admission to a nested operation.
 */
export class KvAdmission {
  private readonly operations: number;
  private readonly bytes: number;
  private readonly strictBytes: boolean;
  private pending = 0;
  private pendingBytes = 0;
  private rejected = 0;

  constructor(operations?: number, bytes?: number) {
    this.operations = limit(operations, 4096, 'maxPendingMutations');
    this.bytes = limit(bytes, 64 * 1024 ** 2, 'maxPendingBytes');
    this.strictBytes = bytes !== undefined;
  }

  diagnostics() {
    return {
      pendingMutations: this.pending,
      pendingBytes: this.pendingBytes,
      rejected: this.rejected,
      maxPendingMutations: this.operations,
      maxPendingBytes: this.bytes,
    };
  }

  acquire(key: string): KvMutationPermit {
    if (this.pending >= this.operations) this.reject('maxPendingMutations');
    if (typeof key !== 'string') throw new KvError('KV_KEY_INVALID', 'Expected a string key.');
    const keyBytes = Buffer.byteLength(key);
    this.checkBytes(keyBytes, 0, this.pending === 0);
    this.pending++;
    this.pendingBytes += keyBytes;
    let held = keyBytes;
    return {
      charge: bytes => {
        this.checkBytes(bytes, held, this.pending === 1);
        held += bytes;
        this.pendingBytes += bytes;
      },
      release: () => {
        if (held < 0) return;
        this.pending--;
        this.pendingBytes -= held;
        held = -1;
      },
    };
  }

  private checkBytes(bytes: number, held: number, alone: boolean): void {
    if (bytes <= this.bytes - this.pendingBytes) return;
    // Preserve one legacy large value when idle. An explicit limit is hard.
    if (!this.strictBytes && alone) return;
    if (this.strictBytes && bytes > this.bytes - held) {
      this.rejected++;
      throw new KvError('KV_LIMIT_INVALID', 'A single KV mutation exceeds maxPendingBytes.');
    }
    this.reject('maxPendingBytes');
  }

  private reject(limit: string): never {
    this.rejected++;
    throw new KvError('KV_OVERLOADED', 'Pending KV mutations reached the configured limit.', {
      limit, journaled: false,
    });
  }
}
