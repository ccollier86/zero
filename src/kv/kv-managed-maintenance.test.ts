/** Regression tests for the built-in KV journal, barriers and cache limits. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, spyOn, test } from 'bun:test';

import type { StoragePressure } from '../persistence/storage-pressure';
import { ManualKvClock } from './kv-clock';
import { KvFileJournal } from './kv-journal';
import { KvJournalGroups } from './kv-journal-group';
import { KvOperationQueue } from './kv-operation-queue';
import { KV_PERSISTENCE_FORMAT_VERSION } from './kv-serializer';
import { KvService } from './kv-service';

const directories: string[] = [];
async function directory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'zero-kv-managed-'));
  directories.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

// Drive individual maintenance turns without sleeps or global timer mocks.
function maintenance(service: KvService) {
  const target = service as unknown as {
    runBackgroundCheckpoint(): void;
    backgroundCheckpointPromise: Promise<void> | null;
    ownedJournal: { pressure: StoragePressure };
  };
  return {
    pressure: target.ownedJournal.pressure,
    async tick() {
      target.runBackgroundCheckpoint();
      await target.backgroundCheckpointPromise;
    },
  };
}

const slowTimers = { checkpointIntervalMs: 60_000, fsyncMs: 60_000 };

test('memory-only service keeps live values and sequence without accumulating past mutations', async () => {
  const service = new KvService({ durability: 'memory', memory: { maxEntries: 8 } });
  await service.start();
  try {
    for (let n = 0; n < 1000; n++) await service.set('k' + n, { n });
    expect(service.status()).toMatchObject({ entries: 8, sequence: 1000 });
    expect(service.get('k991')).toBeUndefined();
    expect(service.get<{ n: number }>('k992')).toEqual({ n: 992 });
    for await (const _ of service.journal.readRecords()) throw Error('Retained an obsolete mutation.');
    const standalone = new KvFileJournal({ durability: 'memory' });
    const expected = await standalone.append({ key: 'a', op: 'set', value: 1 });
    expect(await standalone.readRecords().next()).toMatchObject({ value: { ok: true, record: expected } });
  } finally {
    await service.stop();
  }
});

test('a group shares the persistence barrier, respects record and byte limits and assigns gap-free versions', async () => {
  const writes: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let applied = 0;
  const groups = new KvJournalGroups(new KvOperationQueue(), async (_text, last, bytes) => {
    writes.push(bytes);
    await gate;
    applied = last;
  });
  const send = (size: number) => groups.append(offset => ({
    serialized: 'x'.repeat(size),
    snapshot: {
      sequence: applied + offset + 1,
      timestamp: 1,
      version: KV_PERSISTENCE_FORMAT_VERSION,
      mutation: { key: 'key', op: 'delete' },
    },
  }));
  const requests = Array.from({ length: 64 }, () => send(2));
  requests.push(send(140_000), send(140_000), send(300_000));
  await Promise.resolve();
  expect(applied).toBe(0);
  expect(writes).toEqual([128]);
  release();
  const results = await Promise.all(requests);
  expect(results.map(result => result.sequence)).toEqual(Array.from({ length: 67 }, (_, i) => i + 1));
  expect(writes).toEqual([128, 140_000, 140_000, 300_000]);
});

test('strict grouped appends reject bad input without reserving a sequence and preserve barriers', async () => {
  const baseDir = await directory();
  const service = new KvService({ ...slowTimers, baseDir, durability: 'always' });
  await service.start();
  try {
    const first = service.set('a', { n: 1 });
    const bad = service.set('bad', Infinity);
    const other = service.set('b', 2);
    const flush = service.flush();
    const next = service.set('c', 3);
    const [a, b, c] = await Promise.all([first, other, next, flush,
      expect(bad).rejects.toMatchObject({ code: 'KV_VALUE_INVALID' })]);
    expect([a.version, b.version, c.version]).toEqual([1, 2, 3]);
    await service.checkpoint();
    expect(await Bun.file(join(baseDir, 'journal.jsonl')).text()).toBe('');
    await service.set('d', 4);
    const records = [];
    for await (const item of service.journal.readRecords()) if (item.ok) records.push(item.record.sequence);
    expect(records).toEqual([4]);
  } finally {
    await service.stop();
  }
});

test('a failed strict append fences the group, later writes, and retirement', async () => {
  const baseDir = await directory();
  const service = new KvService({ ...slowTimers, baseDir, durability: 'always' });
  await service.start();
  const journalPath = join(baseDir, 'journal.jsonl');
  await Bun.write(join(journalPath, 'obstruction'), 'occupied');
  const results = await Promise.allSettled(Array.from({ length: 100 }, (_, n) => service.set('k' + n, n)));
  expect(results.every(result => result.status === 'rejected')).toBe(true);
  expect(service.status()).toMatchObject({ entries: 0, sequence: 0 });
  await expect(service.set('next', 0)).rejects.toMatchObject({ code: 'KV_PERSISTENCE_FAILED' });
  await expect(service.stop()).rejects.toMatchObject({ code: 'KV_PERSISTENCE_FAILED' });
});

test('publication failure retains replay data, checkpoint and writes admitted during publication are ordered', async () => {
  const baseDir = await directory();
  const service = new KvService({ ...slowTimers, baseDir, durability: 'always' });
  await service.start();
  try {
    await service.set('old', true);
    const file = Bun.file(join(baseDir, 'journal.jsonl'));
    const before = await file.text();
    const publish = service.checkpointStore.write.bind(service.checkpointStore);
    const hook = spyOn(service.checkpointStore, 'write').mockRejectedValueOnce(new Error('checkpoint failed'));
    await expect(service.checkpoint()).rejects.toThrow('checkpoint failed');
    expect(await file.text()).toBe(before);
    let later!: Promise<unknown>;
    hook.mockImplementationOnce(async (...args) => {
      const published = await publish(...args);
      later = service.set('later', true);
      return published;
    });
    await service.checkpoint();
    await later;
    hook.mockRestore();
    const log = await file.text();
    expect(log).not.toContain('"key":"old"');
    expect(log).toContain('"key":"later"');
  } finally {
    await service.stop();
  }
});

test('pressure can defer small maintenance only, clean ticks skip disk, due expiries survive clock rollback', async () => {
  const baseDir = await directory();
  const clock = new ManualKvClock(1000);
  const service = new KvService({ baseDir, clock, durability: 'always', checkpointIntervalMs: 30_000 });
  const { pressure, tick } = maintenance(service);
  const writes = spyOn(service.checkpointStore, 'write');
  const current = spyOn(pressure, 'forMaintenance').mockResolvedValue('critical');
  await service.start();
  try {
    await tick();
    expect(writes).not.toHaveBeenCalled();
    await service.set('soon', true, { ttlMs: 10 });
    await service.set('later', true, { ttlMs: 2000 });
    await service.set('soon', true, { ttlMs: 100 });
    await tick();
    await tick();
    expect(writes).not.toHaveBeenCalled();
    await tick();
    expect(writes).toHaveBeenCalledTimes(1);
    clock.advance(10);
    await tick();
    expect(writes).toHaveBeenCalledTimes(1);
    clock.advance(90);
    await tick();
    expect(writes).toHaveBeenCalledTimes(2);
    clock.set(1000);
    expect(service.get('soon')).toBeUndefined();
    expect(service.get<boolean>('later')).toBe(true);
    await tick();
    expect(writes).toHaveBeenCalledTimes(2);
    await service.checkpoint();
    expect(writes).toHaveBeenCalledTimes(3);
  } finally {
    current.mockRestore();
    writes.mockRestore();
    await service.stop();
  }
});

test('a large everysec backlog overrides optional pressure deferral', async () => {
  const baseDir = await directory();
  const service = new KvService({ ...slowTimers, baseDir, durability: 'everysec' });
  const { pressure, tick } = maintenance(service);
  const current = spyOn(pressure, 'forMaintenance').mockResolvedValue('critical');
  await service.start();
  try {
    // Replace one key so checkpoint size stays independent of journal history.
    const value = 'x'.repeat(128 * 1024);
    for (let n = 0; n < 32; n++) await service.set('key', value);
    await service.flush();
    expect((await Bun.file(join(baseDir, 'journal.jsonl')).stat()).size).toBeGreaterThan(4 * 1024 * 1024);
    await tick();
    expect((await Bun.file(join(baseDir, 'journal.jsonl')).stat()).size).toBe(0);
    expect((await service.checkpointStore.read())?.sequence).toBe(32);
    expect(current).not.toHaveBeenCalled();
  } finally {
    current.mockRestore();
    await service.stop();
  }
});

for (const boundary of ['before-retire', 'after-retire'] as const) {
  test('replays a strict journal after abrupt exit ' + boundary, async () => {
    const baseDir = await directory();
    const config = { ...slowTimers, baseDir, durability: 'always' as const };
    const source = `
      import { KvService } from ${JSON.stringify(join(import.meta.dir, 'kv-service.ts'))};
      const service = new KvService(${JSON.stringify(config)});
      await service.start();
      await Promise.all(Array.from({length: 100}, (_, i) => service.set('n' + i, i)));
      if (${JSON.stringify(boundary)} === 'before-retire') {
        const publish = service.checkpointStore.write.bind(service.checkpointStore);
        service.checkpointStore.write = async (...args) => {
          await publish(...args);
          process.exit(41);
        };
      }
      await service.checkpoint();
      await service.set('next', '🎧'.repeat(90000));
      process.exit(42);
    `;
    const child = Bun.spawn([process.execPath, '-e', source], { cwd: baseDir, stdout: 'ignore', stderr: 'pipe' });
    const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(stderr).toBe('');
    expect(exit).toBe(boundary === 'before-retire' ? 41 : 42);
    const service = new KvService(config);
    await service.start();
    try {
      for (let i = 0; i < 100; i++) expect(service.get<number>('n' + i)).toBe(i);
      expect(service.get<string>('next')).toBe(boundary === 'before-retire' ? undefined : '🎧'.repeat(90000));
      expect((await service.set('resumed', 1)).version).toBe(boundary === 'before-retire' ? 101 : 102);
    } finally {
      await service.stop();
    }
  });
}

test('a paused diagnostic scan cannot repair a new journal after checkpoint retirement', async () => {
  const baseDir = await directory();
  const config = { ...slowTimers, baseDir, durability: 'always' as const };
  const service = new KvService(config);
  const log = join(baseDir, 'journal.jsonl');
  await service.start();
  try {
    await service.set('first', true);
    await service.set('large', 'x'.repeat(3 * 1024 * 1024));
    const scan = service.journal.readRecords();
    expect((await scan.next()).value).toMatchObject({ ok: true });
    await service.checkpoint();
    await service.set('fresh', 'survives');
    const latest = await Bun.file(log).text();
    for await (const _ of scan) { /* drain stale chunks */ }
    expect(await Bun.file(log).text()).toBe(latest);

    // Copy a quiescent pair into a separate disposable owner to simulate a cold open.
    const copy = await directory();
    for (const file of ['journal.jsonl', 'checkpoint.json']) {
      await Bun.write(join(copy, file), Bun.file(join(baseDir, file)));
    }
    const cold = new KvService({ ...config, baseDir: copy });
    await cold.start();
    try {
      expect(cold.get<string>('fresh')).toBe('survives');
      expect(cold.status().sequence).toBe(3);
    } finally {
      await cold.stop();
    }
  } finally {
    await service.stop();
  }
});

test('only startup repairs a torn tail, diagnostics leave the bytes untouched', async () => {
  const baseDir = await directory();
  const path = join(baseDir, 'journal.jsonl');
  const journal = new KvFileJournal({ baseDir, durability: 'always' });
  await journal.append({ op: 'set', key: 'ok', value: '🙂' });
  const prefix = await Bun.file(path).text();
  const torn = prefix + '{"version":';
  await Bun.write(path, torn);
  for await (const _ of journal.readRecords()) { /* inspect the incomplete record */ }
  expect(await Bun.file(path).text()).toBe(torn);
  const service = new KvService({ ...slowTimers, baseDir, durability: 'always' });
  await service.start();
  try {
    expect(await Bun.file(path).text()).toBe(prefix);
    expect(service.get<string>('ok')).toBe('🙂');
  } finally {
    await service.stop();
  }
});

test('strict recovery rejects malformed UTF-8 in valid JSON shape and skip excludes only that frame', async () => {
  const baseDir = await directory();
  const path = join(baseDir, 'journal.jsonl');
  const journal = new KvFileJournal({ baseDir, durability: 'always' });
  await journal.append({ op: 'set', key: 'good', value: 17 });
  await journal.append({ op: 'set', key: 'bad', value: 'invalid-bytes' });
  await journal.append({ op: 'set', key: 'later', value: 42 });
  const malformed = Buffer.from(await Bun.file(path).arrayBuffer());
  malformed[malformed.indexOf('invalid-bytes')] = 0xff;
  await Bun.write(path, malformed);
  const config = { ...slowTimers, baseDir, durability: 'always' as const };
  const strict = new KvService(config);
  await expect(strict.start()).rejects.toMatchObject({ code: 'KV_RECOVERY_FAILED' });
  expect(Buffer.from(await Bun.file(path).arrayBuffer()).equals(malformed)).toBe(true);
  const skip = new KvService({ ...config, corruptRecordPolicy: 'skip' });
  await skip.start();
  try {
    expect(skip.get<number>('good')).toBe(17);
    expect(skip.get('bad')).toBeUndefined();
    expect(skip.get<number>('later')).toBe(42);
  } finally {
    await skip.stop();
  }
});

test('a late pressure sample respects manual publication, due expiry and shutdown', async () => {
  const baseDir = await directory();
  const clock = new ManualKvClock(50);
  const service = new KvService({ ...slowTimers, baseDir, durability: 'always', clock });
  const { pressure, tick } = maintenance(service);
  const writes = spyOn(service.checkpointStore, 'write');
  let release!: () => void;
  const sample = spyOn(pressure, 'forMaintenance').mockImplementation(() =>
    new Promise(resolve => { release = () => resolve('critical'); })
  );
  await service.start();
  try {
    await service.set('key', 1);
    const sampling = tick();
    await service.checkpoint();
    release();
    await sampling;
    expect(writes).toHaveBeenCalledTimes(1);
    await service.set('key', 2, { ttlMs: 1 });
    const expiring = tick();
    clock.advance(1);
    release();
    await expiring;
    expect(writes).toHaveBeenCalledTimes(2);
    await service.set('another', 3);
    const draining = tick();
    const stopped = service.stop();
    release();
    await Promise.all([draining, stopped]);
    expect(writes).toHaveBeenCalledTimes(3);
  } finally {
    sample.mockRestore();
    writes.mockRestore();
    await service.stop();
  }
});

test('invalid UTF-8 in a checkpoint fails closed even when journal skip is selected', async () => {
  const baseDir = await directory();
  const config = { ...slowTimers, baseDir, durability: 'always' as const };
  const service = new KvService(config);
  await service.start();
  try {
    await service.set('k', 'malformed-checkpoint');
  } finally {
    await service.stop();
  }
  const path = join(baseDir, 'checkpoint.json');
  const malformed = Buffer.from(await Bun.file(path).arrayBuffer());
  malformed[malformed.indexOf('malformed-checkpoint')] = 0xff;
  await Bun.write(path, malformed);
  const next = new KvService({ ...config, corruptRecordPolicy: 'skip' });
  await expect(next.start()).rejects.toMatchObject({ code: 'KV_CHECKPOINT_INVALID' });
  expect(Buffer.from(await Bun.file(path).arrayBuffer()).equals(malformed)).toBe(true);
});
