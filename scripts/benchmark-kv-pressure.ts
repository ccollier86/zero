/** Synthetic KV comparison. Run unchanged in both checkouts on the same local volume. */
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { KvService } from '../src/kv/kv-service';

const scratch = Bun.env.PROJECT_SCRATCH_DIR;
if (!scratch) throw new Error('Set PROJECT_SCRATCH_DIR to a private scratch directory.');
const baseDir = await mkdtemp(join(scratch, 'kv-pressure-'));
try {
  const options = { baseDir, durability: 'always' as const, checkpointIntervalMs: 300_000 };
  const service = new KvService(options);
  let sequence = 0;
  const expected = new Map<string, number>();
  await service.start();
  try {
    for (const width of [1, 32]) {
      const times: number[] = [];
      const rounds = width === 1 ? 96 : 24;
      for (let i = -1; i < rounds; i++) {
        const start = performance.now();
        const replies = await Promise.all(Array.from({ length: width }, (_, index) => {
          const key = 'k' + index;
          const value = ++sequence;
          expected.set(key, value);
          return service.set(key, value);
        }));
        if (i >= 0) times.push(performance.now() - start);
        for (const [index, reply] of replies.entries()) {
          if (reply.version !== sequence - width + index + 1) throw new Error('Commit order mismatch.');
        }
      }
      times.sort((a, b) => a - b);
      const percentile = (p: number) => +times[Math.ceil(rounds * p) - 1]!.toFixed(3);
      console.log(JSON.stringify({ bun: Bun.version, width, rounds, batchMs: {
        p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99),
      }, mutationsPerSecond: Math.round(rounds * width * 1000 / times.reduce((a,b) => a+b)) }));
    }
    // Separate from the rate measurements. Submit more work during publication.
    const start = performance.now();
    const checkpoint = service.checkpoint();
    const tail = service.set('tail', ++sequence);
    await checkpoint;
    if ((await tail).version !== sequence) throw new Error('Checkpoint sequence mismatch.');
    console.log(JSON.stringify({ bun: Bun.version, checkpointAndTailMs: +(performance.now()-start).toFixed(3) }));
    expected.set('tail', sequence);
  } finally { await service.stop(); }
  const restored = new KvService(options);
  await restored.start();
  try {
    if (restored.status().sequence !== sequence) throw new Error('Restore sequence mismatch.');
    for (const [key, value] of expected) {
      if (restored.get<number>(key) !== value) throw new Error('Restore value mismatch.');
    }
  } finally { await restored.stop(); }
} finally { await rm(baseDir, { recursive: true, force: true }); }
