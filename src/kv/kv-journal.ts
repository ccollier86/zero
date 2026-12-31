/**
 * kv-journal.ts
 *
 * Provides append-only JSONL persistence for KV mutations. This file owns
 * journal filesystem IO only; it does not checkpoint, recover, or expose app
 * service methods.
 */

import { constants, type BigIntStats } from 'node:fs';
import { mkdir, open, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { StoragePressure } from '../persistence/storage-pressure';
import { systemKvClock } from './kv-clock';
import { KvError } from './kv-errors';
import { KV_CHECKPOINT_PRUNE_KEY, type KvMutation } from './kv-mutation';
import { KV_JOURNAL_LANE, KvJournalGroups } from './kv-journal-group';
import { assertSameJournal, decodeJournalLine, journalIdentity, KV_RECOVERY_SCAN, readJournalFrames } from './kv-journal-reader';
import { KvOperationQueue } from './kv-operation-queue';
import {
  KV_PERSISTENCE_FORMAT_VERSION,
  normalizeJournalRecord,
  parseKvJournalRecord,
  serializeKvJournalRecord,
  type KvJournalRecord,
} from './kv-serializer';
import type { KvClock } from './kv-types';
import { assertKvKind, snapshotKvValue } from './kv-value';

/** KV journal durability policy. */
export type KvJournalDurability = 'memory' | 'everysec' | 'always';

/** Configures the append-only KV journal. */
export interface KvJournalConfig {
  baseDir?: string;
  fileName?: string;
  durability?: KvJournalDurability;
  clock?: KvClock;
  initialSequence?: number;
}

/** Corrupt-record result returned while scanning a journal. */
export interface KvJournalCorruptRecord {
  ok: false;
  line: number;
  error: KvError;
  /** An incomplete final frame. True if repaired, false if still pending. */
  recoveredTail?: boolean;
}

/** Valid-record result returned while scanning a journal. */
export interface KvJournalValidRecord {
  ok: true;
  record: KvJournalRecord;
}

/** Result yielded by journal scanning. */
export type KvJournalReadResult = KvJournalValidRecord | KvJournalCorruptRecord;

// Never re-export this lifecycle capability from the public KV barrel.
// Standalone/injected journals have caller-owned history and append hooks.
export const KV_OWNED_JOURNAL = Symbol('kv.ownedJournal');

/** Append-only JSONL journal for durable KV mutations. */
export class KvFileJournal {
  private serviceOwned = false;
  private pressure?: StoragePressure;
  private groups?: KvJournalGroups;
  private uncheckpointedBytes = 0;
  private needsSync = false;
  private fileRevision = 0;
  private ownedFile?: BigIntStats;
  private recovery?: { file?: BigIntStats; nextSequence?: number };
  private readonly tails = new WeakMap<KvError, {
    file: BigIntStats; revision: number; offset: number; tailBytes: number; nonblank: boolean;
  }>();

  private readonly baseDir: string | null;
  private readonly fileName: string;
  private readonly durability: KvJournalDurability;
  private readonly clock: KvClock;
  private readonly memoryRecords: KvJournalRecord[] = [];
  private readonly operations = new KvOperationQueue();
  private persistenceFailure: KvError | null = null;
  private namespaceDurabilityEstablished = false;
  private sequence: number;

  /** Create a journal that writes to disk unless durability is memory. */
  constructor(config: KvJournalConfig = {}) {
    this.baseDir = config.durability === 'memory' ? null : config.baseDir ?? './data/kv';
    this.fileName = config.fileName ?? 'journal.jsonl';
    this.durability = config.durability ?? 'everysec';
    this.clock = config.clock ?? systemKvClock;
    const initialSequence = config.initialSequence ?? 0;
    if (!Number.isSafeInteger(initialSequence) || initialSequence < 0) {
      throw new KvError('KV_VALUE_INVALID', 'KV journal initialSequence must be a non-negative safe integer.', {
        initialSequence,
      });
    }
    this.sequence = initialSequence;
  }

  /** @internal Bind maintenance to the exact service-created journal. */
  static [KV_OWNED_JOURNAL](config: KvJournalConfig) {
    const journal = new KvFileJournal(config);
    journal.serviceOwned = true;
    if (journal.durability !== 'memory') {
      journal.pressure = new StoragePressure(journal.baseDir!);
      journal.groups = new KvJournalGroups(journal.operations,
        (text, last, bytes) => journal.persist(text, last, bytes));
    }
    return {
      journal,
      pressure: journal.pressure,
      backlog: () => journal.uncheckpointedBytes,
      recover: <T>(run: () => Promise<T>) => journal.recoverOwned(run),
      retire: (sequence: number) => journal.retireCovered(sequence),
    };
  }

  /** Publish the recovered sequence only if it still describes the scanned file. */
  private async recoverOwned<T>(run: () => Promise<T>): Promise<T> {
    const path = this.path();
    this.recovery = { file: await journalIdentity(path) };
    try {
      const result = await run();
      const { file, nextSequence } = this.recovery;
      assertSameJournal(file, await journalIdentity(path));
      if (nextSequence === undefined || nextSequence < this.sequence) {
        throw new KvError('KV_RECOVERY_FAILED', 'Recovered KV history precedes the last known sequence.');
      }
      this.ownedFile = file;
      this.uncheckpointedBytes = Number(file?.size ?? 0n);
      this.needsSync = this.uncheckpointedBytes > 0;
      this.sequence = nextSequence;
      return result;
    } finally {
      this.recovery = undefined;
    }
  }

  /** Append one mutation and return the corresponding journal record. */
  append(mutation: KvMutation): Promise<KvJournalRecord> {
    const timestamp = mutation.evaluatedAt ?? this.clock.now();
    if (this.groups) {
      return this.groups.append(offset => serializeRecord(this.record(mutation, timestamp, offset)));
    }
    return this.operations.run(KV_JOURNAL_LANE, () => this.appendRecord(mutation, timestamp));
  }

  private record(mutation: KvMutation, timestamp: number, offset: number): KvJournalRecord {
    if (this.persistenceFailure) throw this.persistenceFailure;
    if (this.sequence + offset >= Number.MAX_SAFE_INTEGER) {
      throw new KvError('KV_PERSISTENCE_FAILED', 'KV journal sequence space is exhausted.', {
        sequence: this.sequence,
      });
    }
    return {
      version: KV_PERSISTENCE_FORMAT_VERSION,
      sequence: this.sequence + offset + 1,
      timestamp,
      mutation: snapshotMutation(mutation),
    };
  }

  /** @internal Execute one already-queued append. Protected for deterministic fault injection. */
  protected async appendRecord(mutation: KvMutation, timestamp: number): Promise<KvJournalRecord> {
    const record = this.record(mutation, timestamp, 0);
    if (this.durability === 'memory' && this.serviceOwned) {
      // This service never replays RAM on startup. Keep only live entries.
      const snapshot = normalizeJournalRecord(record);
      this.sequence = snapshot.sequence;
      return snapshot;
    }
    const { serialized, snapshot } = serializeRecord(record);
    if (this.durability === 'memory') {
      this.memoryRecords.push(snapshot);
      this.sequence = snapshot.sequence;
    } else {
      await this.persist(serialized, snapshot.sequence, Buffer.byteLength(serialized));
    }
    return snapshot;
  }

  private async persist(text: string, last: number, bytes: number): Promise<void> {
    if (this.persistenceFailure) throw this.persistenceFailure;
    const start = performance.now();
    try {
      if (!this.serviceOwned || !this.namespaceDurabilityEstablished) await this.ensureBaseDir();
      const journalPath = this.path();
      // Use a descriptor for append + fsync on the same file. A buffered
      // stream flush on its own does not establish strict disk durability.
      // Only create a new managed file if recovery found none. A missing
      // prefix must never turn a later group into a successful new journal.
      const flags = !this.serviceOwned ? 'a'
        : this.ownedFile ? constants.O_WRONLY | constants.O_APPEND : 'ax';
      const handle = await open(journalPath, flags);
      let file: BigIntStats | undefined;
      try {
        if (this.serviceOwned) file = await this.verifyDescriptor(handle);
        this.fileRevision += 1;
        await handle.writeFile(text);
        if (this.durability === 'always') await handle.sync();
      } finally {
        await handle.close();
      }
      if (this.durability === 'always' && !this.namespaceDurabilityEstablished) {
        await fsyncDirectoryChain(path.dirname(journalPath));
        this.namespaceDurabilityEstablished = true;
      }
      if (file) await this.verifyPath(file, this.uncheckpointedBytes + bytes);
    } catch (error) {
      this.pressure?.observe(performance.now() - start, true);
      this.persistenceFailure = toPersistenceError(error, this.path(), this.sequence + 1);
      throw this.persistenceFailure;
    }
    this.pressure?.observe(performance.now() - start);
    this.needsSync = this.durability !== 'always';
    this.uncheckpointedBytes += bytes;
    this.sequence = last;
  }

  /** Single-owner invariant. Validate the open descriptor before changing
   * bytes, and the named file before accepting the result. No history scan. */
  private async verifyDescriptor(handle: FileHandle, covered = false): Promise<BigIntStats> {
    const file = await handle.stat({ bigint: true });
    const expected = this.ownedFile;
    // Only after durable publication is an already-empty original file the
    // desired end state. Append and flush always require the entire prefix.
    const alreadyRetired = covered && file.size === 0n;
    const changedFile = expected && (expected.dev !== file.dev || expected.ino !== file.ino);
    const changedPrefix = file.size !== BigInt(this.uncheckpointedBytes)
      || (expected && expected.mtimeNs !== file.mtimeNs);
    if (!file.isFile() || changedFile || (!alreadyRetired && changedPrefix)) {
      throw new KvError('KV_PERSISTENCE_FAILED', 'KV journal changed outside its owner.');
    }
    return file;
  }

  private async verifyPath(file: BigIntStats, bytes: number): Promise<void> {
    const named = await stat(this.path(), { bigint: true });
    if (named.dev !== file.dev || named.ino !== file.ino || named.size !== BigInt(bytes)) {
      throw new KvError('KV_PERSISTENCE_FAILED', 'KV journal changed during persistence.');
    }
    this.ownedFile = named;
  }

  private retireCovered(sequence: number): Promise<void> {
    this.groups?.seal();
    return this.operations.run(KV_JOURNAL_LANE, async () => {
      if (this.persistenceFailure) throw this.persistenceFailure;
      if (sequence !== this.sequence) {
        throw new KvError('KV_RECOVERY_FAILED', 'KV journal advanced past the durable checkpoint.');
      }
      if (!this.uncheckpointedBytes) return;
      try {
        // The checkpoint and its directory entry are already durable. A
        // crash can leave the covered prefix or an empty log. Both replay
        // from the checkpoint. Never replace the file under a live writer.
        const handle = await open(this.path(), 'r+');
        let file: BigIntStats;
        try {
          file = await this.verifyDescriptor(handle, true);
          if (file.size) {
            this.fileRevision += 1;
            await handle.truncate(0);
          }
          await handle.sync();
        } finally {
          await handle.close();
        }
        await this.verifyPath(file, 0);
        this.needsSync = false;
        this.uncheckpointedBytes = 0;
      } catch (error) {
        this.persistenceFailure = toPersistenceError(error, this.path(), sequence);
        throw this.persistenceFailure;
      }
    });
  }

  /** Flush pending journal bytes to disk when the durability mode has a file. */
  flush(): Promise<void> {
    this.groups?.seal();
    return this.operations.run(KV_JOURNAL_LANE, async () => {
      if (this.durability === 'memory') return;
      if (this.persistenceFailure) throw this.persistenceFailure;
      if (this.serviceOwned && !this.needsSync) return;
      const start = performance.now();
      try {
        const journalPath = this.path();
        // Flushing an untouched journal is a no-op. Opening with append mode
        // would create an empty WAL whose directory entry had not followed the
        // first-append durability path.
        let handle: FileHandle;
        try {
          handle = await open(journalPath, constants.O_WRONLY);
        } catch (error) {
          if (!this.serviceOwned && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
          throw error;
        }
        let file: BigIntStats | undefined;
        try {
          if (this.serviceOwned) file = await this.verifyDescriptor(handle);
          await handle.sync();
        } finally {
          await handle.close();
        }
        if (!this.namespaceDurabilityEstablished) {
          await fsyncDirectoryChain(path.dirname(journalPath));
          this.namespaceDurabilityEstablished = true;
        }
        if (file) await this.verifyPath(file, this.uncheckpointedBytes);
        this.pressure?.observe(performance.now() - start);
        this.needsSync = false;
      } catch (error) {
        this.pressure?.observe(performance.now() - start, true);
        this.persistenceFailure = toPersistenceError(error, this.path());
        throw this.persistenceFailure;
      }
    });
  }

  /** Return the highest sequence allocated by this journal instance. */
  currentSequence(): number {
    return this.sequence;
  }

  /** Advance the journal sequence after recovery without rewriting records. */
  setCurrentSequence(sequence: number): void {
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new KvError('KV_VALUE_INVALID', 'KV journal sequence must be a non-negative safe integer.', {
        sequence,
      });
    }
    if (this.recovery) this.recovery.nextSequence = sequence;
    else if (sequence > this.sequence) this.sequence = sequence;
  }

  /**
   * Read retained recovery frames. A managed checkpoint can retire all covered
   * records. Managed RAM keeps no history. Diagnostic reads never repair files.
   */
  async *readRecords(): AsyncGenerator<KvJournalReadResult> {
    if (this.durability === 'memory') {
      for (const record of this.memoryRecords) yield { ok: true, record };
      return;
    }

    const revision = this.fileRevision;
    let handle: FileHandle;
    try {
      handle = await open(this.path(), 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw toPersistenceError(error, this.path());
      if (this.recovery) assertSameJournal(this.recovery.file, undefined);
      return;
    }
    try {
      const file = await handle.stat({ bigint: true });
      if (this.recovery) assertSameJournal(this.recovery.file, file);
      for await (const { line, offset, bytes, complete } of readJournalFrames(handle.fd)) {
        if (!complete) {
          const error = new KvError('KV_JOURNAL_CORRUPT', 'KV journal ends with an incomplete record.', { line });
          this.tails.set(error, {
            file, revision, offset, tailBytes: bytes.byteLength, nonblank: !!Buffer.from(bytes).toString('utf8').trim(),
          });
          yield { ok: false, line, recoveredTail: false, error };
          return;
        }
        try {
          const text = decodeJournalLine(bytes, line);
          if (text.trim()) yield { ok: true, record: parseKvJournalRecord(text) };
        } catch (error) {
          yield {
            ok: false, line,
            error: error instanceof KvError
              ? error
              : new KvError('KV_JOURNAL_CORRUPT', 'KV journal record is invalid.', { line }),
          };
        }
      }
    } catch (error) {
      throw toPersistenceError(error, this.path());
    } finally {
      await handle.close();
    }
  }

  /** @internal Forwarding readers need no extra argument. Only recovery can
   * consume a proof from this journal, once, before admitting mutations. */
  async [KV_RECOVERY_SCAN](error: KvError): Promise<boolean> {
    const tail = this.tails.get(error);
    if (!tail) throw new KvError('KV_RECOVERY_FAILED', 'No matching journal tail to repair.');
    this.tails.delete(error);
    const { revision, offset, tailBytes, nonblank } = tail;
    this.groups?.seal();
    return this.operations.run(KV_JOURNAL_LANE, async () => {
      try {
        const handle = await open(this.path(), 'r+');
        try {
          assertSameJournal(tail.file, await handle.stat({ bigint: true }));
          if (this.fileRevision !== revision || tail.file.size !== BigInt(offset + tailBytes)) {
            throw new KvError('KV_PERSISTENCE_FAILED', 'Journal changed while scanning for incomplete records.');
          }
          this.fileRevision += 1;
          await handle.truncate(offset);
          await handle.sync();
          const repaired = await handle.stat({ bigint: true });
          assertSameJournal(repaired, await journalIdentity(this.path()));
          if (this.recovery) this.recovery.file = repaired;
          return nonblank;
        } finally {
          await handle.close();
        }
      } catch (error) {
        throw toPersistenceError(error, this.path());
      }
    });
  }

  private path(): string {
    if (!this.baseDir) {
      throw new KvError('KV_PERSISTENCE_FAILED', 'Memory-only KV journal has no file path.');
    }
    return path.join(this.baseDir, this.fileName);
  }

  private async ensureBaseDir(): Promise<void> {
    if (!this.baseDir) return;
    await mkdir(this.baseDir, { recursive: true });
  }
}

async function fsyncDirectoryChain(directory: string): Promise<void> {
  let current = path.resolve(directory);
  while (true) {
    await fsyncDirectory(current);
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

async function fsyncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function serializeRecord(record: KvJournalRecord): {
  serialized: string;
  snapshot: KvJournalRecord;
} {
  try {
    const serialized = serializeKvJournalRecord(record);
    return {
      serialized,
      snapshot: parseKvJournalRecord(serialized.trim()),
    };
  } catch (error) {
    throw new KvError('KV_VALUE_INVALID', 'KV mutation value cannot be serialized for durable storage.', {
      key: record.mutation.key,
      operation: record.mutation.op,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function snapshotMutation(mutation: KvMutation): KvMutation {
  if (typeof mutation.key !== 'string' || mutation.key.trim().length === 0) {
    throw new KvError('KV_KEY_INVALID', 'KV key must be a non-empty string.', {
      key: mutation.key,
    });
  }
  validateEvaluatedAt(mutation.evaluatedAt);
  validatePruneAt(mutation.pruneAt);

  switch (mutation.op) {
    case 'set':
      assertKvKind(mutation.kind);
      validateExpiresAt(mutation.expiresAt);
      validateTombstone(mutation.tombstone);
      return { ...mutation, value: snapshotKvValue(mutation.value) };
    case 'delete':
      if (mutation.maintenance !== undefined && mutation.maintenance !== 'prune') {
        throw new KvError('KV_VALUE_INVALID', 'KV delete maintenance marker is invalid.');
      }
      if (
        mutation.maintenance === 'prune'
        && (
          mutation.key !== KV_CHECKPOINT_PRUNE_KEY
          || mutation.pruneAt === undefined
          || mutation.evaluatedAt !== mutation.pruneAt
        )
      ) {
        throw new KvError('KV_VALUE_INVALID', 'KV checkpoint prune mutation is invalid.');
      }
      return { ...mutation };
    case 'expire':
      validateExpiresAt(mutation.expiresAt);
      validateTombstone(mutation.tombstone);
      return { ...mutation };
    case 'increment':
      if (!Number.isFinite(mutation.delta)) {
        throw new KvError('KV_VALUE_INVALID', 'KV increment mutation delta must be finite.', {
          key: mutation.key,
          delta: mutation.delta,
        });
      }
      if (mutation.result !== undefined && !Number.isFinite(mutation.result)) {
        throw new KvError('KV_VALUE_INVALID', 'KV increment mutation result must be finite.', {
          key: mutation.key,
          result: mutation.result,
        });
      }
      validateExpiresAt(mutation.expiresAt);
      validateTombstone(mutation.tombstone);
      return { ...mutation };
  }
}

function validateEvaluatedAt(value: number | undefined): void {
  if (value === undefined || Number.isFinite(value)) return;
  throw new KvError('KV_VALUE_INVALID', 'KV mutation evaluation timestamp must be finite.', {
    evaluatedAt: value,
  });
}

function validatePruneAt(value: number | undefined): void {
  if (value === undefined || Number.isFinite(value)) return;
  throw new KvError('KV_VALUE_INVALID', 'KV mutation prune timestamp must be finite.', {
    pruneAt: value,
  });
}

function validateTombstone(value: boolean | undefined): void {
  if (value === undefined || typeof value === 'boolean') return;
  throw new KvError('KV_VALUE_INVALID', 'KV mutation tombstone marker must be boolean.');
}

function validateExpiresAt(value: number | null | undefined): void {
  if (value === undefined || value === null || Number.isFinite(value)) return;
  throw new KvError('KV_TTL_INVALID', 'KV mutation expiry must be finite, null, or undefined.', {
    expiresAt: value,
  });
}

function toPersistenceError(error: unknown, filePath: string, sequence?: number): KvError {
  if (error instanceof KvError && error.code === 'KV_PERSISTENCE_FAILED') return error;
  return new KvError('KV_PERSISTENCE_FAILED', 'KV journal persistence failed.', {
    path: filePath,
    sequence,
    error: error instanceof Error ? error.message : String(error),
  });
}
