/** Synthetic two-file pressure and crash recovery through the real Fabric IPC fixture. */
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFabricWalConfig } from '../frontend/server/database-topology-config';
import { DatabaseCoordinator, type DatabaseCoordinatorLease } from './database-coordinator';
import { DATABASE_FILE_PLACEMENT_POLICY } from './database-placement';
import { SubprocessDatabaseExecutor } from './subprocess-database-executor';
import { databaseActorFixtureRealm } from './test-fixtures/database-actor-realm';

const childPath = join(import.meta.dir, 'test-fixtures/database-actor-child.ts');
const tenants = ['alpha', 'beta'] as const;
const batches = 32;
const width = 4;
const perRound = batches * width;

function insert(tenant: string, seq: number) {
  // Shared keys and row IDs must have independent receipts and payloads.
  return {
    type: 'mutate', idempotencyKey: 'insert-' + seq,
    mutation: { type: 'create', table: 'todos', row: { id: String(seq), title: tenant + '-' + seq } },
  };
}

function count(lease: DatabaseCoordinatorLease, mode: 'snapshot' | 'strong') {
  return lease.execute({ type: 'query', name: 'todos.count', input: null, consistency: { mode } });
}

async function compete(lease: DatabaseCoordinatorLease, tenant: string, start: number) {
  let lastSnapshot = start, lastStrong = start;
  for (let batch = 0; batch < batches; batch++) {
    const before = start + batch * width;
    const writes = Array.from({ length: width }, (_, offset) =>
      lease.execute(insert(tenant, before + offset + 1)));
    const snapshot = count(lease, 'snapshot');
    const strong = count(lease, 'strong');
    const [read, committed, current] = await Promise.all([snapshot, Promise.all(writes), strong]);
    for (const [offset, result] of committed.entries()) {
      expect(result).toMatchObject({ replayed: false, sequence: { seq: before + offset + 1 } });
    }
    const seen = read.sequence.seq;
    expect(seen).toBeGreaterThanOrEqual(Math.max(before, lastSnapshot));
    expect(seen).toBeLessThanOrEqual(before + width);
    expect(read.value).toEqual({ count: seen });
    expect(current.sequence.seq).toBeGreaterThan(lastStrong);
    expect(current).toEqual({ sequence: { seq: before + width }, value: { count: before + width } });
    lastSnapshot = seen;
    lastStrong = current.sequence.seq;
  }
}

async function verify(lease: DatabaseCoordinatorLease, tenant: string, head: number) {
  for (const mode of ['snapshot', 'strong'] as const) {
    expect(await count(lease, mode)).toEqual({ sequence: { seq: head }, value: { count: head } });
  }
  // Check every acknowledged receipt, then prove retries added no changes.
  for (let seq = 1; seq <= head; seq++) {
    const write = insert(tenant, seq);
    expect(await lease.execute(write)).toMatchObject({ replayed: true, sequence: { seq } });
    expect(await lease.execute({
      type: 'get', table: 'todos', id: String(seq), consistency: { mode: 'snapshot' },
    })).toEqual({ value: write.mutation.row, sequence: { seq: head } });
  }
  const changes = Array.from({ length: head }, (_, i) => ({
    seq: i + 1, table: 'todos', rowId: String(i + 1), row: insert(tenant, i + 1).mutation.row,
  }));
  expect(await lease.replay(0, 500)).toMatchObject({
    sequence: { seq: head }, value: { throughSeq: head, nextAfterSeq: null, changes },
  });
}

async function interruptUncommittedUpdate(
  lease: DatabaseCoordinatorLease, writer: SubprocessDatabaseExecutor, scratch: string,
) {
  // Bind the fault to this test's exact live writer object. No PID lookup or process-group signal.
  const child = (writer as unknown as { child: Bun.Subprocess }).child;
  const enteredPath = join(scratch, 'entered'), releasePath = join(scratch, 'release');
  const pending = lease.execute({
    type: 'command', name: 'test.blockingUpdate', idempotencyKey: 'interrupted',
    input: { id: '1', title: 'never committed', enteredPath, releasePath },
  }).then(() => null, (error: unknown) => error);
  try {
    const deadline = performance.now() + 5_000;
    while (!existsSync(enteredPath)) {
      if (performance.now() >= deadline) throw new Error('Fixture did not enter its transaction.');
      await Bun.sleep(10);
    }
    expect(child.exitCode).toBeNull();
    child.kill('SIGKILL');
    await child.exited;
    expect(child.signalCode).toBe('SIGKILL');
    expect(await pending).toMatchObject({ outcome: 'unknown' });
  } finally {
    writeFileSync(releasePath, 'release', { flag: 'wx' });
    await pending;
  }
}

test('FULL WAL isolates simultaneous readers, survives writer loss, and replays each receipt after reopen', async () => {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'fabric-wal-pressure-')));
  let safeToRemove = true;
  try {
    // Two active rounds and a final independent cold verification.
    for (let round = 0; round <= 2; round++) {
      const config = createFabricWalConfig(round === 1 ? { workingSetMiB: 16 } : {});
      expect(config.placement).toBe('file');
      expect(config.sqlite.synchronous).toBe('FULL');
      const writers = new Map<number, SubprocessDatabaseExecutor>();
      const coordinator = new DatabaseCoordinator({
        rootDirectory: join(scratch, 'managed'), realm: databaseActorFixtureRealm,
        placement: DATABASE_FILE_PLACEMENT_POLICY, readers: config.readers,
        // Cross many native checkpoint thresholds without relying on timer scheduling.
        sqlite: { ...config.sqlite, walAutocheckpoint: 32 },
        maxDatabases: 2, maxQueuedPerDatabase: 12, maxQueuedTotal: 24,
        operationTimeoutMs: 12_000, sweepIntervalMs: false,
        createExecutor: ({ role, slot }) => {
          const actor = new SubprocessDatabaseExecutor({
            command: [process.execPath, '--no-env-file', childPath, role, String(slot)],
            env: {}, role, slot, maxInFlight: 1, startupTimeoutMs: 5_000, operationTimeoutMs: 12_000,
          });
          if (role === 'writer') writers.set(actor.generation, actor);
          return actor;
        },
      });
      const leases: DatabaseCoordinatorLease[] = [];
      safeToRemove = false;
      try {
        coordinator.start();
        for (const tenant of tenants) leases.push(await coordinator.acquire(tenant));
        const entries = coordinator.diagnostics().databases;
        expect(entries).toHaveLength(2);
        for (const entry of entries) expect(entry.readerGeneration).toBeNumber();
        const head = round * perRound;
        const workload = leases.map(async (lease, i) => {
          if (head) await verify(lease, tenants[i]!, head);
          if (round < 2) await compete(lease, tenants[i]!, head);
        });
        const settled = await Promise.allSettled(workload);
        for (const result of settled) if (result.status === 'rejected') throw result.reason;
        if (round === 0) {
          const alpha = leases[0]!;
          const generation = entries.find(entry => entry.databaseRef === alpha.databaseRef)?.writerGeneration;
          const writer = generation == null ? undefined : writers.get(generation);
          if (!writer) throw new Error('No matching fixture writer.');
          await interruptUncommittedUpdate(alpha, writer, scratch);
          expect((await count(leases[1]!, 'strong')).value).toEqual({ count: perRound });
        }
      } finally {
        for (const lease of leases) lease.release();
        await coordinator.close();
        expect(coordinator.diagnostics().state).toBe('closed');
        safeToRemove = true;
      }
    }
  } finally {
    if (safeToRemove) rmSync(scratch, { recursive: true, force: true });
  }
}, 60_000);
