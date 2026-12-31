/**
 * Combine adjacent writes in the same journal lane. A seal separates a flush
 * or checkpoint from later appends. Each caller retains its own sequence and
 * result. Invalid input never takes a sequence or faults another caller.
 */
import { KvOperationQueue } from './kv-operation-queue';
import type { KvJournalRecord } from './kv-serializer';

const MAX_RECORDS = 64;
const MAX_BYTES = 256 * 1024;
export const KV_JOURNAL_LANE = 'journal';

interface PreparedRecord {
  serialized: string;
  snapshot: KvJournalRecord;
}

interface PendingRecord {
  prepare: (offset: number) => PreparedRecord;
  resolve: (record: KvJournalRecord) => void;
  reject: (reason: unknown) => void;
}

/** @internal Join ready records only, without a timer or cross-journal lock. */
export class KvJournalGroups {
  private collecting: PendingRecord[] | null = null;

  constructor(
    private readonly operations: KvOperationQueue,
    private readonly persist: (text: string, last: number, bytes: number) => Promise<void>
  ) {}

  append(prepare: PendingRecord['prepare']): Promise<KvJournalRecord> {
    return new Promise((resolve, reject) => {
      const group = this.collecting ??= [];
      group.push({ prepare, resolve, reject });
      if (group.length === MAX_RECORDS) this.seal();
      if (group.length !== 1) return;
      // Reserve our position in the same queue as flush/compaction immediately.
      void this.operations.run(KV_JOURNAL_LANE, async () => {
        await Promise.resolve();
        if (this.collecting === group) this.seal();
        await this.write(group);
      }).catch((error) => {
        // Already-acknowledged prefixes stay resolved. A failed file operation
        // fences all subsequent writes, including groups already queued.
        for (const item of group) item.reject(error);
      });
    });
  }

  seal(): void {
    this.collecting = null;
  }

  private async write(group: PendingRecord[]): Promise<void> {
    const pending: Array<{ record: PreparedRecord; caller: PendingRecord }> = [];
    let bytes = 0;
    const commit = async () => {
      if (!pending.length) return;
      const last = pending[pending.length - 1]!.record.snapshot.sequence;
      await this.persist(pending.map(({ record }) => record.serialized).join(''), last, bytes);
      for (const { caller, record } of pending) caller.resolve(record.snapshot);
      bytes = 0;
      pending.length = 0;
    };

    for (const caller of group) {
      let record: PreparedRecord;
      try {
        record = caller.prepare(pending.length);
      } catch (error) {
        caller.reject(error);
        continue;
      }
      const size = Buffer.byteLength(record.serialized);
      if (pending.length && bytes + size > MAX_BYTES) await commit();
      bytes += size;
      pending.push({ record, caller });
      // Large existing values stay supported as indivisible single records.
      if (bytes >= MAX_BYTES) await commit();
    }
    await commit();
  }
}
