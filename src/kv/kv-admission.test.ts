import { expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KvService, ManualKvClock } from './index';

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

const overloaded = { code: 'KV_OVERLOADED', metadata: { journaled: false } };

test('set rejects invalid options asynchronously and releases its reservation', async () => {
  const service = new KvService({ durability: 'memory', maxPendingMutations: 1 });
  await service.start();
  try {
    const failed = service.set('key', 1, { get kind(): never { throw new Error('bad kind'); } });
    await expect(failed).rejects.toThrow('bad kind');
    expect(service.backlog()).toMatchObject({ pendingMutations: 0, pendingBytes: 0 });
    expect((await service.set('key', 2)).version).toBe(1);
  } finally { await service.stop(); }
});

test('pending limits must be positive safe integers', () => {
  for (const bad of [0, -1, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, null as never]) {
    expect(() => new KvService({ maxPendingMutations: bad })).toThrow('maxPendingMutations');
    expect(() => new KvService({ maxPendingBytes: bad })).toThrow('maxPendingBytes');
  }
});

test('a paused checkpoint bounds mutations before preparing snapshots and preserves every admitted version', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'kv-load-'));
  const config = { durability: 'always' as const, baseDir, maxPendingMutations: 128 };
  const service = new KvService(config);
  const entered = barrier(), resume = barrier();
  const publish = service.checkpointStore.write.bind(service.checkpointStore);
  const save = spyOn(service.checkpointStore, 'write').mockImplementationOnce(async (...args) => {
    entered.release();
    await resume.wait;
    return publish(...args);
  });
  try {
    await service.start();
    await service.set('ok', 'committed');
    const checkpoint = service.checkpoint();
    await entered.wait;
    const writes = Array.from({ length: 128 }, (_, i) => service.set('key-' + (i % 96), i));
    expect(service.backlog().pendingMutations).toBe(128);
    let prepared = false;
    const rejected = new Proxy({}, { ownKeys() { prepared = true; return []; } });
    for (let i = 0; i < 200; i++) await expect(service.set('queued', rejected)).rejects.toMatchObject(overloaded);
    await expect(service.increment('counter')).rejects.toMatchObject(overloaded);
    await expect(service.delete('ok')).rejects.toMatchObject(overloaded);
    await expect(service.expire('ok', 1)).rejects.toMatchObject(overloaded);
    expect(prepared).toBe(false);
    expect(service.get<string>('ok')).toBe('committed');
    expect(service.backlog()).toMatchObject({ pendingMutations: 128, rejected: 203 });
    expect(service.status().sequence).toBe(1);
    await service.flush();
    const stop = service.stop();
    await expect(service.set('stopped', 1)).rejects.toMatchObject({ code: 'KV_SERVICE_STOPPING' });
    resume.release();
    await checkpoint;
    const results = await Promise.all(writes);
    expect(results.map(r => r.version).sort((a,b) => a-b)).toEqual(Array.from({ length: 128 }, (_, i) => i + 2));
    await stop;
    expect(service.backlog()).toMatchObject({ pendingMutations: 0, pendingBytes: 0 });
    const reopened = new KvService(config);
    await reopened.start();
    try {
      expect(reopened.status()).toMatchObject({ sequence: 129, entries: 97 });
      expect(reopened.get('queued')).toBeUndefined();
      for (let i = 0; i < 96; i++) expect(reopened.get<number>('key-' + i)).toBe(i < 32 ? i + 96 : i);
    } finally { await reopened.stop(); }
  } finally {
    resume.release();
    save.mockRestore();
    await service.stop();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('pending UTF-8 bytes include nested values, release on failure and never examine a losing CAS', async () => {
  const service = new KvService({ durability: 'memory', maxPendingBytes: 25 });
  await service.start();
  try {
    const a = service.set('a', { k: ['🎧'] });
    expect(service.backlog()).toMatchObject({ pendingMutations: 1, pendingBytes: 15 });
    await expect(service.set('b', '0123456789')).rejects.toMatchObject(overloaded);
    const seed = await a;
    expect(service.backlog().pendingBytes).toBe(0);
    const untrusted = { get attempt(): number { throw new Error('unexpected read'); } };
    expect((await service.compareAndSet('a', null, untrusted)).ok).toBe(false);
    await expect(service.compareAndSet('a', seed.version, 'x'.repeat(23))).rejects.toMatchObject({ code: 'KV_LIMIT_INVALID' });
    await expect(service.set('b', untrusted)).rejects.toMatchObject({ code: 'KV_VALUE_INVALID' });
    await expect(service.set('c', { a: [Infinity] })).rejects.toMatchObject({ code: 'KV_VALUE_INVALID' });
    await expect(service.getOrSet('d', () => 'y'.repeat(80))).rejects.toMatchObject({ code: 'KV_LIMIT_INVALID' });
    expect(service.backlog()).toMatchObject({ pendingBytes: 0, pendingMutations: 0 });
    expect((await service.set('b', 'x'.repeat(22))).version).toBe(2);
    expect(service.get<{ k: string[] }>('a')).toEqual({ k: ['🎧'] });
  } finally { await service.stop(); }
});

test('counters charge one numeric result before append and release it on settlement', async () => {
  const service = new KvService({ durability: 'memory', maxPendingBytes: 10 });
  await service.start();
  try {
    const tooLarge = { code: 'KV_LIMIT_INVALID' };
    await expect(service.increment('abc')).rejects.toMatchObject(tooLarge);
    await expect(service.counters.decrement('abc')).rejects.toMatchObject(tooLarge);
    expect(service.status().sequence).toBe(0);
    expect(service.has('abc')).toBe(false);

    const first = service.counters.increment('a', 3);
    expect(service.backlog().pendingBytes).toBe(9);
    // A second key fits, but both numeric results cannot be pending together.
    const second = service.decrement('b');
    await expect(second).rejects.toMatchObject(overloaded);
    expect(await first).toBe(3);
    expect(service.has('b')).toBe(false);
    const exact = service.decrement('é', 2);
    expect(service.backlog().pendingBytes).toBe(10);
    expect(await exact).toBe(-2);
    expect(service.status().sequence).toBe(2);
    expect(service.backlog()).toMatchObject({ rejected: 3, pendingMutations: 0, pendingBytes: 0 });
  } finally { await service.stop(); }
});

test('loaders are counted before dispatch and do not prevent pruning or cache hits', async () => {
  const clock = new ManualKvClock(100);
  const service = new KvService({ durability: 'memory', maxPendingMutations: 1, clock });
  const gate = barrier();
  await service.start();
  try {
    await service.set('keep', true);
    await service.set('expires', true, { ttlMs: 25 });
    let calls = 0;
    const load = service.getOrSet('pending', async () => {
      calls++;
      await gate.wait;
      throw new Error('loader failed');
    });
    await expect(service.getOrSet('other', () => ++calls)).rejects.toMatchObject(overloaded);
    expect(await service.getOrSet('keep', () => { calls++; return false; })).toBe(true);
    expect(calls).toBe(1);
    clock.advance(1000);
    expect(service.status().entries).toBe(1);
    gate.release();
    await expect(load).rejects.toThrow('loader failed');
    expect(service.backlog()).toMatchObject({ pendingBytes: 0, pendingMutations: 0 });
    expect(await service.getOrSet('pending', () => 3)).toBe(3);
  } finally {
    gate.release();
    await service.stop();
  }
});
