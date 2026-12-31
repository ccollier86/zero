/**
 * Synthetic, reproducible pager exercise. Separates warm-up and steady random
 * lookups, and crosses the native checkpoint threshold with FULL transactions.
 * Run one candidate per fresh process on the same local volume.
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createPlatformSQLiteService } from '../src/persistence';

const root = Bun.env.PROJECT_SCRATCH_DIR;
const variant = Bun.argv[2];
if (!root || !['plain', 'adaptive', 'warm'].includes(variant)) {
  throw new Error('Set PROJECT_SCRATCH_DIR and select plain, adaptive or warm.');
}
const dir = await mkdtemp(join(root, 'pager-bench-'));
try {
  const path = join(dir, 'pages.db');
  const seed = new Database(path);
  try {
    seed.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, revision INTEGER, data BLOB)');
    const insert = seed.query('INSERT INTO t VALUES (?, 0, zeroblob(3200))');
    seed.transaction(() => {
      for (let i = 1; i <= 16384; i++) insert.run(i);
    })();
  } finally { seed.close(); }

  const start = performance.now();
  const sql = createPlatformSQLiteService({
    mode: 'file', path, synchronous: 'FULL', cacheSize: -16_384, mmapSize: 0,
    emitTelemetry: false, adaptiveCheckpoint: variant !== 'plain',
    ...(variant === 'warm' ? { walWorkingSetBytes: 96 * 1024 ** 2 } : {}),
  });
  try {
    sql.start();
    const openMs = performance.now() - start;
    const read = sql.raw.query('SELECT substr(data, 2500, 16) AS sample FROM t WHERE id = ?');
    const write = sql.raw.query('UPDATE t SET revision = revision+1 WHERE id=?');
    let state = 12345;
    const key = () => ((state = Math.imul(1664525, state) + 1013904223 >>> 0) >>> 18) + 1;
    const lookups = () => {
      const times = [];
      for (let i = 0; i < 32768; i++) {
        const before = Bun.nanoseconds();
        const value = read.get(key()) as { sample: Uint8Array };
        times.push((Bun.nanoseconds() - before) / 1000);
        if (value.sample.byteLength !== 16) throw new Error('Incorrect row');
      }
      return timings(times);
    };
    const firstReadUs = lookups();
    const commitMs = [];
    const started = performance.now();
    for (let i = 0; i < 4096; i++) {
      const before = Bun.nanoseconds();
      write.run(key());
      sql.checkpoint!.noteWrite();
      commitMs.push((Bun.nanoseconds() - before) / 1e6);
      if (i % 16 === 15) await Bun.sleep(0);
    }
    const elapsedMs = performance.now() - started;
    const maintenance = sql.checkpoint!.diagnostics();
    const steadyReadUs = lookups();
    if (sql.raw.query('SELECT sum(revision) FROM t').values()[0]?.[0] !== 4096) {
      throw new Error('Lost a committed update');
    }
    console.log(JSON.stringify({ variant, bun: Bun.version, openMs, firstReadUs, steadyReadUs,
      commitMs: timings(commitMs), maintenance, elapsedMs, rss: process.memoryUsage.rss() }));
  } finally { sql.close(); }
} finally { await rm(dir, { recursive: true, force: true }); }

function timings(values: number[]) {
  values.sort((a, b) => a - b);
  const at = (q: number) => +values[Math.ceil(values.length * q) - 1]!.toFixed(3);
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}
