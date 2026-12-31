/**
 * Run once per candidate in a fresh Bun process. Requires an existing disposable
 * scratch root. Exercises an actual Fabric writer, excluding coordinator IPC.
 * Never accepts a database path or reads an application configuration.
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseActorRuntime } from '../src/databases/database-actor-runtime';
import { DATABASE_ACTOR_OPERATIONS as ops } from '../src/databases/database-actor-protocol';
import { probeDatabaseActorLiveness } from '../src/databases/database-actor-liveness';
import { prepareDatabaseBindingIdentity } from '../src/databases/database-binding-identity';
import { createDatabaseRef, prepareDatabaseFile } from '../src/databases/database-file';
import { databaseActorFixtureRealm as fixture } from '../src/databases/test-fixtures/database-actor-realm';
import { defineDatabaseRealm } from '../src/databases/database-realm';
import type { DatabaseExecutorValue } from '../src/databases/database-executor';

const [mode, sizeArg = '16', countArg = '25', workload = 'create'] = Bun.argv.slice(2);
const count = Number(countArg), size = Number(sizeArg);
const scratch = Bun.env.PROJECT_SCRATCH_DIR;
if (!scratch || !['hot', 'wal', 'warm', 'preset'].includes(mode) || !['create', 'receipt'].includes(workload) ||
    !Number.isInteger(count) || count < 1 ||
    count > 1_000 || !Number.isInteger(size) || size < 1 || size > 200 || (mode === 'hot' && size * count > 4_096)) {
  throw new Error('Set PROJECT_SCRATCH_DIR and supply hot|wal|warm|preset, MiB, count and create|receipt. Limit total HOT samples to 4096 MiB.');
}
const realm = workload === 'create' ? fixture : defineDatabaseRealm({
  name: 'receipt-benchmark', version: '1', tables: fixture.tables, queries: fixture.queries,
  commands: { status() { return true; } },
});
// Resolve the new helper only for the preset so hot and wal also run on the original checkout.
const preset = mode === 'preset'
  ? (await import('../src/frontend/server/database-topology-config')).createFabricWalConfig({ readers: false })
  : undefined;

async function io() {
  if (process.platform !== 'linux') return null;
  try {
    const text = await Bun.file('/proc/self/io').text();
    const match = /^wchar:\s*(\d+)/m.exec(text);
    return match ? Number(match[1]) : null;
  } catch { return null; }
}

function percentiles(ms: number[]) {
  ms.sort((l, r) => l - r);
  const at = (p: number) => +ms[Math.ceil(p * ms.length) - 1]!.toFixed(3);
  return { n: ms.length, p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

const root = await mkdtemp(join(scratch, 'fabric-io-'));
try {
  const file = prepareDatabaseFile(root, 'benchmark');
  const databaseRef = createDatabaseRef(file.id);
  const identity = prepareDatabaseBindingIdentity({ filePath: file.path, fileIdentity: file.identity,
    databaseRef, realmName: realm.name, initialize: true });
  const seed = new Database(file.path);
  // Use allocated b-tree pages, independent of the row used in the measurements.
  try {
    seed.exec('CREATE TABLE synthetic_padding(data BLOB)');
    seed.transaction(() => {
      const insert = seed.query('INSERT INTO synthetic_padding VALUES(zeroblob(1048576))');
      for (let i = 0; i < size; i++) insert.run();
    })();
  } finally { seed.close(); }
  const bytes = Bun.file(file.path).size;
  const maxBytes = 256 * 1024 * 1024;
  const actor = new DatabaseActorRuntime({ role: 'writer', realm });
  const exec = (kind: 'read' | 'write', operation: DatabaseExecutorValue) =>
    actor.handle({ operation: ops.execute, kind, payload: { databaseRef, operation } });
  try {
    const lease = probeDatabaseActorLiveness(root);
    const at = Bun.nanoseconds();
    actor.handle({ operation: ops.bindWriter, kind: 'write', payload: {
      databaseRef, filePath: file.path, fileIdentity: { ...file.identity }, instanceId: identity.instanceId,
      actorLiveness: { ...lease, fileIdentity: { ...lease.fileIdentity } }, realmFingerprint: realm.fingerprint,
      placement: mode === 'hot' ? { mode: 'hot', durability: 'on-write', maxBytes } : { mode: 'file' },
      sqlite: mode === 'hot' ? {} : preset?.sqlite ?? { synchronous: 'FULL', cacheSize: -16384, mmapSize: 0,
        ...(mode === 'warm' ? { walWorkingSetBytes: maxBytes, adaptiveCheckpoint: true } : {}) },
    } });
    const openMs = (Bun.nanoseconds() - at) / 1e6;
    const read = () => exec('read', { type: 'query', name: 'todos.count', input: null });
    const write = (i: number) => exec('write', workload === 'receipt'
      ? { type: 'command', name: 'status', input: null, idempotencyKey: 'item-' + i }
      : { type: 'mutate', idempotencyKey: 'item-' + i,
          mutation: { type: 'create', table: 'todos', row: { id: String(i), title: 'Synthetic' } } });
    write(0);
    read();
    const startBytes = await io(), cpu = process.cpuUsage();
    const writes = [], reads = [];
    for (let i = 1; i <= count; i++) {
      const started = Bun.nanoseconds();
      const committed = write(i) as { replayed: boolean };
      const afterWrite = Bun.nanoseconds();
      const result = read() as { value: { count: number } };
      const afterRead = Bun.nanoseconds();
      if (committed.replayed !== false || result.value.count !== (workload === 'receipt' ? 0 : i + 1)) {
        throw new Error('Commit or read visibility failure');
      }
      writes.push((afterWrite - started) / 1e6);
      reads.push((afterRead - afterWrite) / 1e6);
      await Bun.sleep(0);
    }
    const used = process.cpuUsage(cpu);
    const endBytes = await io();
    const replay = write(count) as { replayed: boolean };
    if (!replay.replayed) throw new Error('Receipt replay failure');
    console.log(JSON.stringify({ mode, workload, bun: Bun.version, bytes, openMs: +openMs.toFixed(2),
      writeMs: percentiles(writes), registeredReadMs: percentiles(reads),
      cpuMs: (used.user + used.system) / 1000, rss: process.memoryUsage.rss(),
      writeSyscallBytesPerPair: endBytes !== null && startBytes !== null ? (endBytes - startBytes) / count : null }));
  } finally { actor.close(); }
} finally { await rm(root, { recursive: true, force: true }); }
