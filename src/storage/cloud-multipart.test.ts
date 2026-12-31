/** Deterministic scheduling and failure tests. No external provider required. */
import { expect, test } from 'bun:test';
import { resolveStorageCloud } from './cloud-config';
import { CloudMultipartBudget, MAX_PART_BYTES, uploadCloudParts } from './cloud-multipart';
import { createCloudTransport } from './cloud-transport';
import { createCloudFixture } from './cloud-transport.test-fixture';

test('only explicit, bounded and immutable multipart settings are admitted', () => {
  const base = { buckets: {}, drives: {} };
  expect(resolveStorageCloud(base).multipart).toBeUndefined();
  const input = { concurrency: 3 };
  const config = resolveStorageCloud({ ...base, multipart: input });
  input.concurrency = 4;
  expect(config.multipart).toEqual({ concurrency: 3, maxInFlightBytes: MAX_PART_BYTES });
  expect(Object.isFrozen(config.multipart)).toBe(true);
  for (const multipart of [
    { concurrency: 0 }, { concurrency: 1.5 }, { concurrency: 5 }, { concurrency: 2, extra: true },
    { concurrency: 2, maxInFlightBytes: MAX_PART_BYTES - 1 },
    { concurrency: 2, maxInFlightBytes: MAX_PART_BYTES * 8 + 1 },
  ]) expect(() => resolveStorageCloud({ ...base, multipart })).toThrow();
});

test('reserve before allocation with FIFO fairness, immediate cancellation and reusable permits', async () => {
  const budget = new CloudMultipartBudget({ concurrency: 4 });
  const { signal } = new AbortController();
  const initial = await budget.reserve(MAX_PART_BYTES - 1, signal);
  const controller = new AbortController();
  const blocked = budget.reserve(MAX_PART_BYTES, controller.signal);
  let started = false;
  const next = budget.reserve(1, signal).then(release => { started = true; return release; });
  await Bun.sleep(0);
  expect(started).toBe(false);
  controller.abort();
  await expect(blocked).rejects.toThrow();
  const last = await next;
  expect(started).toBe(true);
  initial();
  initial();
  last();
  (await budget.reserve(MAX_PART_BYTES, signal))();
});

test('one shared window bounds admission even across many small part bodies and releases on abort', async () => {
  const budget = new CloudMultipartBudget({ concurrency: 4 });
  const controller = new AbortController();
  const active = await Promise.all(Array.from({ length: 8 }, () => budget.reserve(1, controller.signal)));
  const waiters = Array.from({ length: 8 }, () => budget.reserve(1, controller.signal));
  await expect(budget.reserve(1, controller.signal)).rejects.toThrow('Multipart capacity is unavailable');
  const drain = Promise.allSettled(waiters);
  controller.abort();
  expect((await drain).every(item => item.status === 'rejected')).toBe(true);
  for (const release of active) release();
  (await budget.reserve(MAX_PART_BYTES, new AbortController().signal))();
});

test('failed part stops further reads and joins every sibling before returning to cleanup', async () => {
  const budget = new CloudMultipartBudget({ concurrency: 2 });
  let pulled = 0;
  let settled = false;
  let closed = false;
  async function* source() {
    try {
      while (pulled < 4) { pulled++; yield new Uint8Array(1); }
    } finally { closed = true; }
  }
  const work = uploadCloudParts(4, 1, new AbortController().signal, budget, source, async (_, part, signal) => {
    if (part === 2) throw new Error('denied');
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    await Bun.sleep(1);
    settled = true;
    return 'ok';
  });
  await expect(work).rejects.toThrow('denied');
  expect(pulled).toBe(2);
  expect(settled).toBe(true);
  expect(closed).toBe(true);
  (await budget.reserve(MAX_PART_BYTES, new AbortController().signal))();
});

test('failed provider part cancels a stalled source and aborts the journaled upload without completion', async () => {
  const fixture = createCloudFixture();
  try {
    const budget = new CloudMultipartBudget({ concurrency: 2 });
    const transport = createCloudTransport(fixture.config(), budget);
    const pulling = Promise.withResolvers<void>();
    let stopped = false;
    let supplied = false;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (supplied) { pulling.resolve(); return; }
        supplied = true;
        controller.enqueue(new Uint8Array(8 * 1024 * 1024));
      },
      cancel() { stopped = true; },
    }, { highWaterMark: 0 });
    fixture.intercept = async request => {
      if (request.method !== 'PUT') return;
      await pulling.promise;
      return new Response('sensitive body', { status: 403 });
    };
    await expect(transport.write('failed', source, 8 * 1024 * 1024 + 1))
      .rejects.toThrow('Cloud storage request failed.');
    expect(stopped).toBe(true);
    expect(fixture.requests.map(r => r.method)).toEqual(['POST', 'PUT', 'DELETE']);
    expect(fixture.multipart.size).toBe(0);
    expect(fixture.objects.size).toBe(0);
    (await budget.reserve(MAX_PART_BYTES, new AbortController().signal))();
  } finally { fixture.stop(); }
});

test('an authorization failure after parallel PUTs skips completion and aborts the multipart handle', async () => {
  const fixture = createCloudFixture();
  try {
    const budget = new CloudMultipartBudget({ concurrency: 2 });
    const transport = createCloudTransport(fixture.config('s3'), budget);
    const bytes = new Uint8Array(8 * 1024 * 1024 + 1);
    let replies = 0;
    fixture.beforePartReply = async () => { replies++; };
    let checks = 0;
    const result = transport.write('revoked', new Blob([bytes]).stream(), bytes.length,
      undefined, undefined, undefined, () => {
        checks++;
        throw new Error('authority revoked');
      });
    await expect(result).rejects.toThrow('Cloud storage request failed.');
    expect(checks).toBe(1);
    expect(replies).toBe(2);
    expect(fixture.requests.map(r => r.method)).toEqual(['POST', 'PUT', 'PUT', 'DELETE']);
    expect(fixture.objects.size).toBe(0);
    expect(fixture.multipart.size).toBe(0);
  } finally { fixture.stop(); }
});

test('queued uploads pull no input until reserved and abort before a single part is read', async () => {
  const budget = new CloudMultipartBudget({ concurrency: 2 });
  const controller = new AbortController();
  const release = await budget.reserve(MAX_PART_BYTES, controller.signal);
  let reads = 0;
  const transfer = uploadCloudParts(2, 1, controller.signal, budget, async function* () {
    reads++;
    yield new Uint8Array(1);
  }, async () => 'ok');
  controller.abort();
  await expect(transfer).rejects.toThrow();
  expect(reads).toBe(0);
  release();
  (await budget.reserve(MAX_PART_BYTES, new AbortController().signal))();
});

test('cancelling one upload leaves a concurrent same-key transfer on a different bucket intact', async () => {
  const fixture = createCloudFixture();
  const cancelled = new AbortController();
  const ready = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const deadline = AbortSignal.timeout(3_000);
  const unblock = () => { ready.resolve(); finish.resolve(); };
  deadline.addEventListener('abort', unblock, { once: true });
  try {
    const budget = new CloudMultipartBudget({ concurrency: 2 });
    const a = createCloudTransport(fixture.config('r2', 'first-bucket'), budget);
    const b = createCloudTransport(fixture.config('s3', 'second-bucket'), budget);
    let held = 0;
    fixture.beforePartReply = async (_, request) => {
      if (new URL(request.url).pathname.startsWith('/first-bucket/')) {
        if (++held === 2) ready.resolve();
        await finish.promise;
      } else {
        cancelled.abort();
        finish.resolve();
      }
    };
    const size = 8 * 1024 * 1024 + 13;
    const discarded = a.write('shared-key', new Blob([new Uint8Array(size)]).stream(), size,
      AbortSignal.any([cancelled.signal, deadline])).then(() => 'committed', () => 'rejected');
    await ready.promise;
    const kept = new Uint8Array(size).fill(7);
    const receipt = await b.write('shared-key', new Blob([kept]).stream(), size, deadline);
    expect(await discarded).toBe('rejected');
    expect(held).toBe(2);
    expect(receipt.versionId).toBeTruthy();
    expect(fixture.objects.size).toBe(1);
    const bytes = fixture.objects.get('second-bucket/shared-key')!;
    expect(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'))
      .toBe(new Bun.CryptoHasher('sha256').update(kept).digest('hex'));
    expect(fixture.multipart.size).toBe(0);
  } finally {
    deadline.removeEventListener('abort', unblock);
    cancelled.abort();
    unblock();
    fixture.stop();
  }
});
