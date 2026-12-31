/** Recovery and file ownership boundaries for a single journal writer. */
import { appendFile, mkdtemp, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { KvCheckpointStore } from './kv-checkpoint';
import { KvError } from './kv-errors';
import { KvFileJournal, type KvJournalReadResult } from './kv-journal';
import { KvMemoryEngine } from './kv-memory-engine';
import { recoverKvMemoryEngine } from './kv-recovery';
import { KvService } from './kv-service';

let baseDir: string;
let path: string;

beforeEach(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'zero-kv-boundary-'));
  path = join(baseDir, 'journal.jsonl');
});

afterEach(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

// This override shape predates managed checkpoint retirement. The public
// reader takes no arguments and a diagnostic iterator must never truncate.
class ForwardingJournal extends KvFileJournal {
  override async *readRecords(): AsyncGenerator<KvJournalReadResult> {
    for await (const record of super.readRecords()) yield { ...record };
  }
}

for (const corruptRecordPolicy of ['fail', 'skip'] as const) {
  test('forwarding recovery repairs the exact tail before another append with ' + corruptRecordPolicy, async () => {
    const config = { baseDir, durability: 'always' as const };
    const journal = new ForwardingJournal(config);
    await journal.append({ op: 'set', key: 'before', value: '🎵' });
    const prefix = await Bun.file(path).text();
    const tail = '{"version":2,"sequence":';
    await appendFile(path, tail);
    for await (const _ of journal.readRecords()) { /* diagnostic only */ }
    expect(await Bun.file(path).text()).toBe(prefix + tail);

    const checkpoint = new KvCheckpointStore(config);
    const engine = new KvMemoryEngine();
    const recovery = await recoverKvMemoryEngine({ engine, checkpoint, journal, corruptRecordPolicy });
    expect(recovery.recoveredTailRecords).toBe(1);
    expect(await Bun.file(path).text()).toBe(prefix);
    expect((await journal.append({ op: 'set', key: 'after', value: 2 })).sequence).toBe(2);

    const cold = new KvMemoryEngine();
    await recoverKvMemoryEngine({ engine: cold, checkpoint, journal: new KvFileJournal(config) });
    expect(cold.get<string>('before')).toBe('🎵');
    expect(cold.get<number>('after')).toBe(2);
  });
}

const timers = { checkpointIntervalMs: 60_000, fsyncMs: 60_000 };
const failed = { code: 'KV_PERSISTENCE_FAILED' };

test('skip cannot authorize append when a reader loses the incomplete frame proof', async () => {
  class RewritingJournal extends KvFileJournal {
    override async *readRecords(): AsyncGenerator<KvJournalReadResult> {
      for await (const result of super.readRecords()) {
        yield result.ok ? result : { ...result, error: new KvError(result.error.code, 'replacement') };
      }
    }
  }
  const torn = '{"version":2';
  await writeFile(path, torn);
  const journal = new RewritingJournal({ baseDir, durability: 'always' });
  const service = new KvService({ baseDir, journal, corruptRecordPolicy: 'skip', ...timers });
  try {
    await expect(service.start()).rejects.toMatchObject({ code: 'KV_RECOVERY_FAILED' });
    await expect(service.set('later', 1)).rejects.toMatchObject({ code: 'KV_SERVICE_NOT_RUNNING' });
    expect(await Bun.file(path).text()).toBe(torn);
  } finally {
    await service.stop();
  }
});

for (const change of ['missing', 'shorter', 'replaced'] as const) {
  for (const operation of ['append', 'flush'] as const) {
    test('managed ' + operation + ' fences ' + change + ' history and subsequent writes', async () => {
      const durability = operation === 'append' ? 'always' : 'everysec';
      const service = new KvService({ baseDir, durability, ...timers });
      await service.start();
      try {
        await service.set('prior', true);
        const prefix = await Bun.file(path).text();
        if (change === 'shorter') {
          await truncate(path, 0);
        } else {
          await rename(path, path + '.held');
          if (change === 'replaced') await writeFile(path, prefix.replace('prior', 'other'));
        }
        const request = operation === 'append' ? service.set('new', true) : service.flush();
        await expect(request).rejects.toMatchObject(failed);
        await expect(service.set('later', true)).rejects.toMatchObject(failed);
        expect(service.status()).toMatchObject({ sequence: 1, entries: 1 });
        expect(service.has('new')).toBe(false);
        if (change === 'missing') expect(await Bun.file(path).exists()).toBe(false);
        else expect(await Bun.file(path).text()).toBe(change === 'shorter' ? '' : prefix.replace('prior', 'other'));
      } finally {
        await expect(service.stop()).rejects.toMatchObject(failed);
      }
    });
  }
}

test('managed writes validate recovered history before the first new group', async () => {
  const config = { baseDir, durability: 'always' as const };
  await new KvFileJournal(config).append({ op: 'set', key: 'old', value: true });
  const service = new KvService({ ...config, ...timers });
  await service.start();
  try {
    expect(service.get<boolean>('old')).toBe(true);
    await truncate(path, 3);
    const results = await Promise.allSettled([service.set('a', 1), service.set('b', 2)]);
    expect(results.every(r => r.status === 'rejected')).toBe(true);
    expect((await Bun.file(path).stat()).size).toBe(3);
  } finally {
    await expect(service.stop()).rejects.toMatchObject(failed);
  }
});

test('recovery never truncates a replacement of the same length as a torn journal', async () => {
  const config = { baseDir, durability: 'always' as const };
  const replacement = join(baseDir, 'new');
  await new KvFileJournal({ ...config, fileName: 'new' }).append({ op: 'set', key: 'kept', value: true });
  const valid = await Bun.file(replacement).text();
  await writeFile(path, 'x'.repeat(valid.length));
  class SwapBeforeRepair extends KvFileJournal {
    override async *readRecords() {
      for await (const result of super.readRecords()) {
        if (!result.ok) await rename(replacement, path);
        yield result;
      }
    }
  }
  await expect(recoverKvMemoryEngine({
    engine: new KvMemoryEngine(), checkpoint: new KvCheckpointStore(config),
    journal: new SwapBeforeRepair(config),
  })).rejects.toMatchObject(failed);
  expect(await Bun.file(path).text()).toBe(valid);
});

test('a replacement between the end of replay and admission fails startup', async () => {
  const config = { baseDir, durability: 'always' as const };
  await new KvFileJournal(config).append({ op: 'set', key: 'prior', value: 1 });
  const service = new KvService(config);
  const scan = service.journal.readRecords.bind(service.journal);
  service.journal.readRecords = async function* () {
    yield* scan();
    await rename(path, path + '.prior');
    await writeFile(path, '');
  };
  try {
    await expect(service.start()).rejects.toMatchObject(failed);
    await expect(service.set('later', 2)).rejects.toMatchObject({ code: 'KV_SERVICE_NOT_RUNNING' });
  } finally {
    await service.stop();
  }
});

test('restarting the same owner cannot silently roll back its last applied sequence', async () => {
  const service = new KvService({ baseDir, durability: 'always' });
  await service.start();
  await service.set('kept', true);
  await service.stop();
  await rename(join(baseDir, 'checkpoint.json'), join(baseDir, 'saved'));
  try {
    await expect(service.start()).rejects.toMatchObject({ code: 'KV_RECOVERY_FAILED' });
    expect(service.status().started).toBe(false);
    await rename(join(baseDir, 'saved'), join(baseDir, 'checkpoint.json'));
    await service.start();
    expect(service.get<boolean>('kept')).toBe(true);
  } finally {
    await service.stop();
  }
});
