/**
 * Multipart transport limits are per managed Storage instance. Keep the one
 * producer for each upload sequential so stream reads, hashing and part numbers
 * stay in lockstep even when signed PUT responses arrive out of order.
 */
import { assertKnownKeys, assertPlainObject, positiveInteger } from './storage-config-validation';
import { StorageDomainError } from './storage-domain-error';

const MIB = 1024 * 1024;
export const MAX_PART_BYTES = 64 * MIB;
export const MAX_CLOUD_WRITES = 8;

export interface CloudMultipartConfig {
  /** Number of outstanding parts for a single upload (1–4). */
  readonly concurrency: number;
  /** Part-body budget across all registered buckets, 64–512 MiB. Defaults to 64 MiB. */
  readonly maxInFlightBytes?: number;
}

export function resolveCloudMultipart(input: CloudMultipartConfig): Required<CloudMultipartConfig> {
  const path = 'storage.cloud.multipart';
  assertKnownKeys(assertPlainObject(input, path), new Set(['concurrency', 'maxInFlightBytes']), path);
  const concurrency = positiveInteger(input.concurrency, path + '.concurrency');
  const maxInFlightBytes = input.maxInFlightBytes === undefined
    ? MAX_PART_BYTES : positiveInteger(input.maxInFlightBytes, path + '.maxInFlightBytes');
  // The largest legal part must fit even with no other work running.
  if (concurrency > 4 || maxInFlightBytes < MAX_PART_BYTES || maxInFlightBytes > MAX_PART_BYTES * MAX_CLOUD_WRITES) {
    throw new Error('[storage] Expected multipart concurrency 1–4 and an in-flight budget of 64–512 MiB.');
  }
  return Object.freeze({ concurrency, maxInFlightBytes });
}

type Release = () => void;

interface Reservation {
  bytes: number;
  admit(release: Release): void;
}

/**
 * One FIFO across buckets. A producer can wait on just one reservation, so
 * eight admitted uploads need at most eight waiters. No request data, provider
 * handles or authorization are shared. A large head waiter cannot be starved
 * by later small transfers.
 */
export class CloudMultipartBudget {
  private readonly queue: Reservation[] = [];
  private readonly limit: number;
  private bytes = 0;
  private count = 0;
  readonly concurrency: number;

  constructor(input: CloudMultipartConfig) {
    const policy = resolveCloudMultipart(input);
    this.concurrency = policy.concurrency;
    this.limit = policy.maxInFlightBytes;
  }

  async reserve(bytes: number, signal: AbortSignal): Promise<Release> {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_PART_BYTES || this.queue.length >= MAX_CLOUD_WRITES) {
      throw new StorageDomainError('STORAGE_PROVIDER_UNAVAILABLE', 'Multipart capacity is unavailable.');
    }
    return new Promise<Release>((resolve, reject) => {
      const reservation: Reservation = {
        bytes,
        admit(release) {
          signal.removeEventListener('abort', cancel);
          resolve(release);
        },
      };
      const cancel = () => {
        const index = this.queue.indexOf(reservation);
        if (index < 0) return;
        this.queue.splice(index, 1);
        reject(signal.reason);
        this.drain();
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.queue.push(reservation);
      this.drain();
    });
  }

  private drain(): void {
    while (this.queue.length && this.count < MAX_CLOUD_WRITES) {
      const next = this.queue[0]!;
      if (this.bytes + next.bytes > this.limit) return;
      this.queue.shift();
      this.count++;
      this.bytes += next.bytes;
      let released = false;
      next.admit(() => {
        if (released) return;
        released = true;
        this.count--;
        this.bytes -= next.bytes;
        this.drain();
      });
    }
  }
}

/**
 * Reserve before pulling and allocating. One wake-up per released slot avoids
 * accumulating Promise.race handlers behind a slow first part. Failure cancels
 * the input and sibling PUTs, then joins every task before provider cleanup.
 */
export async function uploadCloudParts(
  size: number,
  partBytes: number,
  signal: AbortSignal,
  budget: CloudMultipartBudget | undefined,
  open: (signal: AbortSignal) => AsyncGenerator<Uint8Array<ArrayBuffer>, void>,
  put: (part: Uint8Array<ArrayBuffer>, number: number, signal: AbortSignal) => Promise<string>,
): Promise<string[]> {
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  const input = open(active);
  const pending = new Set<Promise<void>>();
  const completed: string[] = [];
  const concurrency = budget?.concurrency ?? 1;
  let wake: (() => void) | undefined;
  let failure: unknown;
  const fail = (error: unknown) => {
    if (stop.signal.aborted) return;
    failure = error;
    stop.abort();
  };
  try {
    for (let index = 0; index * partBytes < size; index++) {
      if (pending.size >= concurrency) await new Promise<void>(resolve => { wake = resolve; });
      active.throwIfAborted();
      const bytes = Math.min(size - index * partBytes, partBytes);
      const release = await budget?.reserve(bytes, active);
      try {
        active.throwIfAborted();
        const part = await input.next();
        active.throwIfAborted();
        if (part.done || part.value.length !== bytes) {
          throw new StorageDomainError('STORAGE_INPUT_INVALID', 'Unexpected multipart upload length.');
        }
        const task = put(part.value, index + 1, active)
          .then(xml => { completed[index] = xml; })
          .catch(fail)
          .finally(() => {
            release?.();
            pending.delete(task);
            wake?.();
            wake = undefined;
          });
        pending.add(task);
      } catch (error) {
        release?.();
        throw error;
      }
    }
  } catch (error) {
    fail(error);
  } finally {
    await Promise.all(pending);
    await input.return();
  }
  if (stop.signal.aborted) throw failure;
  signal.throwIfAborted();
  return completed;
}
