import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckpointManager } from './checkpoint-manager';
import { createPlatformSQLiteService } from './platform-sqlite';
import { validateWalWorkingSet } from './sqlite-connection';
import { resolveSQLiteStorageConfig } from './storage-config';
import { parseIoStall, StoragePressure } from './storage-pressure';
import { shouldCheckpoint } from './wal-maintenance';

let root: string | undefined;
async function ownedPath() {
  root = await mkdtemp(join(tmpdir(), 'zero-wal-'));
  return join(root, 'main.sqlite');
}
afterEach(async () => {
  if (root) await rm(root, { force: true, recursive: true });
  root = undefined;
});

const options = {
  mode: 'file', synchronous: 'FULL', walWorkingSetBytes: 2 ** 20, adaptiveCheckpoint: true,
  emitTelemetry: false,
} as const;

describe('native WAL working set', () => {
  test('rejects invalid combinations and leaves legacy modes alone', () => {
    for (const config of [{ mode: 'hot' }, { mode: 'ephemeral' }, { mmapSize: 1 },
      { synchronous: 'NORMAL' }, { walAutocheckpoint: 2 ** 31 }, { walWorkingSetBytes: 0 }, { walWorkingSetBytes: 2 ** 31 }]) {
      expect(() => resolveSQLiteStorageConfig({ ...options, ...config } as typeof options)).toThrow();
    }
    expect(resolveSQLiteStorageConfig({ mode: 'file' }).synchronous).toBe('NORMAL');
    expect(resolveSQLiteStorageConfig({ mode: 'hot' }).snapshotEnabled).toBe(true);
  });

  test('warms a populated file whose application owns a dbstat table', async () => {
    const path = await ownedPath();
    const original = createPlatformSQLiteService({ mode: 'file', path, emitTelemetry: false });
    try {
      original.raw.exec('CREATE TABLE dbstat (id INTEGER PRIMARY KEY); INSERT INTO dbstat VALUES (1)');
    } finally { original.close(); }

    const warmed = createPlatformSQLiteService({ ...options, path });
    try {
      expect(warmed.raw.query('SELECT id FROM dbstat').values()).toEqual([[1]]);
      warmed.raw.run('INSERT INTO dbstat VALUES (2)');
    } finally { warmed.close(); }

    const reopened = createPlatformSQLiteService({ ...options, path });
    try {
      expect(reopened.raw.query('SELECT id FROM dbstat ORDER BY id').values()).toEqual([[1], [2]]);
      expect(reopened.raw.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally { reopened.close(); }
  });

  test('opens populated HOT, enforces a page budget, preserves a rollback to HOT', async () => {
    const path = await ownedPath();
    const openHot = () => createPlatformSQLiteService({ mode: 'hot', path, snapshotPath: path, emitTelemetry: false });
    const hot = openHot();
    try {
      hot.raw.run('CREATE TABLE items (id INTEGER PRIMARY KEY, val BLOB)');
      hot.raw.run('INSERT INTO items VALUES (1, zeroblob(12000))');
    } finally { hot.close(); }
    const file = createPlatformSQLiteService({ ...options, path });
    try {
      const db = file.raw;
      const { page_size } = db.query('PRAGMA page_size').get() as { page_size: number };
      expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
      expect(db.query('PRAGMA synchronous').get()).toEqual({ synchronous: 2 });
      expect(db.query('PRAGMA mmap_size').get()).toEqual({ mmap_size: 0 });
      expect(db.query('PRAGMA cache_size').get()).toEqual({ cache_size: Math.floor(2 ** 20 / page_size) });
      expect(db.query('PRAGMA max_page_count').get()).toEqual({ max_page_count: Math.floor(2 ** 20 / page_size) });
      expect(() => db.run('INSERT INTO items VALUES (2, zeroblob(2097152))')).toThrow();
      db.run('INSERT INTO items VALUES (3, zeroblob(5000))');
      db.run('PRAGMA synchronous=NORMAL');
      expect(() => validateWalWorkingSet(db, 2 ** 20)).toThrow();
      db.run('PRAGMA synchronous=FULL');
    } finally { file.close(); }
    expect(() => createPlatformSQLiteService({ ...options, path, walWorkingSetBytes: 4096 })).toThrow();
    const rollback = openHot();
    try {
      expect(rollback.raw.query('SELECT id FROM items ORDER BY id').values()).toEqual([[1], [3]]);
      expect(rollback.raw.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally { rollback.close(); }
  });

  test('unexpected process death keeps the acknowledged transaction and rolls back its unfinished successor', async () => {
    const path = await ownedPath();
    const proc = Bun.spawn([process.execPath, '-e', `
      import { createPlatformSQLiteService } from ${JSON.stringify(join(import.meta.dir, 'platform-sqlite.ts'))};
      const s = createPlatformSQLiteService(${JSON.stringify({ ...options, path })});
      s.start();
      s.raw.exec("CREATE TABLE mutations (id INTEGER PRIMARY KEY); CREATE TABLE receipts (id INTEGER PRIMARY KEY);"
        + "BEGIN; INSERT INTO mutations VALUES(1); INSERT INTO receipts VALUES(1); COMMIT;"
        + "BEGIN; INSERT INTO mutations VALUES(2); INSERT INTO receipts VALUES(2);");
      process.kill(process.pid, 'SIGKILL');
    `], { stdout: 'ignore', stderr: 'pipe' });
    await proc.exited;
    expect(await new Response(proc.stderr).text()).toBe('');
    expect(proc.signalCode).toBe('SIGKILL');
    expect(await Bun.file(path + '-wal').exists()).toBe(true);
    const restored = createPlatformSQLiteService({ ...options, path });
    try {
      expect(restored.raw.query('SELECT * FROM mutations').values()).toEqual([[1]]);
      expect(restored.raw.query('SELECT * FROM receipts').values()).toEqual([[1]]);
      expect(restored.raw.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally { restored.close(); }
  });
});

describe('optional I/O feedback', () => {
  test('reads PSI, coalesces samples, backs off and recovers after a failed signal', async () => {
    expect(parseIoStall('some avg10=9.87 avg60=0.43 total=1')).toBe(9.87);
    expect(parseIoStall('full avg10=7.3 avg60=0.43 total=1')).toBeUndefined();
    expect(parseIoStall('some avg10=700 avg60=0.0 total=1')).toBeUndefined();
    let at = 0, samples = 0;
    const pressure = new StoragePressure('.', async () => {
      if (++samples > 1) throw new Error('no volume data');
      return { availableBytes: 2, totalBytes: 100 };
    }, () => at);
    expect(pressure.current()).toBe('normal');
    pressure.current();
    expect(await pressure.forMaintenance()).toBe('critical');
    expect(pressure.current()).toBe('critical');
    expect(pressure.spaceLimited).toBe(true);
    expect(samples).toBe(1);
    at += 16_000;
    expect(pressure.current()).toBe('normal');
    expect(samples).toBe(2);
    pressure.observe(0, true);
    expect(pressure.current()).toBe('critical');
    at += 20_000;
    for (let i = 0; i < 10; i++) pressure.observe(2);
    pressure.observe(65);
    expect(pressure.current()).toBe('busy');
    for (let i = 0; i < 10; i++) pressure.observe(2);
    expect(pressure.current()).toBe('normal');
  });

  test('refreshes pressure across long idle gaps without waiting forever for the OS', async () => {
    let now = 0;
    const p = new StoragePressure('.', async () => ({ stallPercent: now ? 35 : 0 }), () => now);
    expect(await p.forMaintenance()).toBe('normal');
    now += 30_000;
    expect(await p.forMaintenance()).toBe('critical');
    const stalled = new StoragePressure('.', () => new Promise(() => {}));
    expect(await stalled.forMaintenance()).toBe('normal');
  });

  test('on older SQLite versions only the regular PASSIVE timer runs', async () => {
    const sql: string[] = [];
    const db = { query(statement: string) {
      sql.push(statement);
      return { get: () => statement.startsWith('SELECT')
        ? { version: '3.50.0' } : { busy: 0, log: 1, checkpointed: 1 } };
    } } as unknown as Database;
    const m = new CheckpointManager(db, 25, 'PASSIVE', {
      adaptive: { filePath: 'unused', threshold: 200 }, emitTelemetry: false,
    });
    m.start();
    try {
      m.noteWrite();
      await waitUntil(() => sql.length >= 2);
      expect(sql.slice(0, 2)).toEqual(['SELECT sqlite_version() AS version', 'PRAGMA wal_checkpoint(PASSIVE)']);
    } finally { m.stop(); }
  });

  test('coalesces optional work while busy, drains on age and space limits', () => {
    const state = { pressure: 'normal', ageMs: 20, maxAgeMs: 60, pendingPages: 300, spaceLimited: false, threshold: 1000 } as const;
    expect(shouldCheckpoint(state)).toBe(true);
    expect(shouldCheckpoint({ ...state, pressure: 'busy' })).toBe(false);
    expect(shouldCheckpoint({ ...state, pressure: 'critical', ageMs: 61 })).toBe(true);
    expect(shouldCheckpoint({ ...state, pressure: 'critical', spaceLimited: true })).toBe(true);
    expect(shouldCheckpoint({ ...state, pendingPages: 0, spaceLimited: true })).toBe(false);
  });

  test('a pinned snapshot keeps its view, then PASSIVE drains and skips clean work', async () => {
    const path = await ownedPath();
    const s = createPlatformSQLiteService({ ...options, path });
    s.raw.run('CREATE TABLE items(id INTEGER PRIMARY KEY)');
    const r = new Database(path, { readonly: true });
    const checkpoint = new CheckpointManager(s.raw, 35, 'PASSIVE', {
      emitTelemetry: false, adaptive: { filePath: path, threshold: 1 },
    });
    try {
      r.run('BEGIN');
      expect(r.query('SELECT * FROM items').values()).toEqual([]);
      s.raw.run('INSERT INTO items VALUES(1)');
      checkpoint.start();
      checkpoint.noteWrite();
      await waitUntil(() => (checkpoint.diagnostics()?.attempts ?? 0) > 0);
      expect(checkpoint.diagnostics()?.pendingPages).toBeGreaterThan(0);
      expect(r.query('SELECT * FROM items').values()).toEqual([]);
      r.run('ROLLBACK');
      await waitUntil(() => checkpoint.diagnostics()?.pendingPages === 0);
      const attempts = checkpoint.diagnostics()?.attempts;
      await Bun.sleep(100);
      expect(checkpoint.diagnostics()?.attempts).toBe(attempts);
      expect(r.query('SELECT * FROM items').values()).toEqual([[1]]);
    } finally {
      checkpoint.stop();
      r.close();
      s.close();
    }
  });
});

async function waitUntil(done: () => boolean) {
  const timeout = performance.now() + 2_000;
  while (!done() && performance.now() < timeout) await Bun.sleep(10);
  expect(done()).toBe(true);
}
