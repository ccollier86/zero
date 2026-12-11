import { expect, test } from 'bun:test';
import { applicationServiceDataScope } from '../auth/service-data-scope';
import { resolveAuthBehaviorConfig } from '../auth/auth-config';
import { AuthorizationKernel } from '../auth/authorization-kernel';
import type { TokenService } from '../auth/token-service';
import { ZERO_OBSERVABILITY_RUNTIME, ZERO_WORKFLOW_SERVICE } from '../runtime/service-keys';
import { ZeroAppRuntime } from '../runtime/zero-app-runtime';
import { SchedulerService } from '../scheduler';
import { createReactiveDB } from '../sync/reactive-db';
import { flow, step } from './workflow-dsl';
import { ZERO_WORKFLOW_READINESS } from './workflow-owner-recovery';
import { createWorkflowPluginRuntimeOwner, type WorkflowPluginConfig } from './workflow-plugin-runtime';
import { WorkflowService } from './workflow-service';

function fixture(config: Pick<WorkflowPluginConfig, 'register' | 'ensureAuthReady' | 'shutdownGraceMs' | 'onServiceCreated'> = {}) {
  let now = Date.now();
  const timers = new Set<() => void>();
  const db = createReactiveDB({ mode: 'memory' });
  const runtime = new ZeroAppRuntime();
  const scheduler = new SchedulerService();
  runtime.set(ZERO_OBSERVABILITY_RUNTIME, { sink: { emit() {} }, store: null, config: { console: false } });
  const kernel = new AuthorizationKernel(resolveAuthBehaviorConfig({ tenancy: 'single' }));
  const owner = createWorkflowPluginRuntimeOwner({
    db, runtime, scheduler, ...config,
    getTokenService: () => ({ async resolveAuthContext() { return null; } } as unknown as TokenService),
    authorization: { getAuthorizationKernel: () => kernel, getPropertyStore: () => ({ getProperties() { return {}; } }) },
  }, {
    runtimeOwnership: {
      now: () => now,
      heartbeatTimer: {
        schedule(callback) { timers.add(callback); return callback; },
        cancel(callback) { timers.delete(callback as () => void); },
      },
    },
  });
  return {
    db, owner, scheduler, runtime, timers, now: () => now,
    pause(fire = true) { now += 31_000; if (fire) for (const heartbeat of [...timers]) heartbeat(); },
    status() { return runtime.require(ZERO_WORKFLOW_READINESS)(); },
    async close() { await owner.stop(); await runtime.dispose(); await scheduler.close(); db.dispose(); },
  };
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 2500;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Expected ownership transition did not settle');
    await Bun.sleep(5);
  }
}

test('a missed 30s lease drains, recovers the same fulfillment and publishes one new owner', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const services: WorkflowService[] = [], attempts: string[] = [];
  const effects = new Set<string>();
  let registered = 0, authChecks = 0, aborted = false;
  const f = fixture({
    register(registry) {
      registered++;
      registry.registerActivity({ name: 'order.fulfill', handler: async context => {
        context.assertCurrentAuthority();
        if (!context.attemptId || !context.idempotencyKey || !context.signal) throw new Error('Missing execution identity');
        attempts.push(context.attemptId);
        effects.add(context.idempotencyKey);
        if (attempts.length === 1) {
          context.signal.addEventListener('abort', () => { aborted = true; });
          entered.resolve();
          await release.promise;
          return 'stale';
        }
        return 'fulfilled';
      } });
      registry.create({ name: 'fulfill', flow: flow(step('order', 'order.fulfill')) });
    },
    async ensureAuthReady() { authChecks++; },
    onServiceCreated(service) { services.push(service); },
  });
  const options = { principal: 'synthetic-orders', reason: 'Fulfill synthetic order', scope: applicationServiceDataScope(), idempotencyKey: 'order:1' };
  try {
    await f.owner.start();
    const stale = f.owner.requireReadyService();
    const receipt = await stale.enqueueAsSystemOnce('fulfill', {}, options);
    await entered.promise;
    f.pause();
    expect(aborted).toBeTrue();
    expect(f.runtime.get(ZERO_WORKFLOW_SERVICE)).toBeNull();
    expect(f.scheduler.has('workflow-retries')).toBeFalse();
    expect(f.timers.size).toBe(0);
    expect(f.status()).toBe('recovering');
    await expect(f.owner.initializeForRequest()).rejects.toMatchObject({ code: 'WORKFLOW_NOT_READY' });
    await Bun.sleep(220);
    expect(services).toHaveLength(1);
    release.resolve();
    await until(() => f.status() === 'ready');
    const fresh = f.owner.requireReadyService();
    await until(() => fresh.get(receipt.instanceId)?.status === 'completed');
    expect(fresh.get(receipt.instanceId)?.output).toBe('"fulfilled"');
    expect(await fresh.enqueueAsSystemOnce('fulfill', {}, options)).toEqual(receipt);
    expect(new Set(attempts).size).toBe(2);
    expect(effects.size).toBe(1);
    expect(services).toHaveLength(2);
    expect(registered).toBe(1);
    expect(authChecks).toBe(2);
    expect(f.timers.size).toBe(1);
    expect(f.scheduler.has('workflow-retries')).toBeTrue();
    expect(f.scheduler.has('workflow-timeouts')).toBeTrue();
    await stale.dispose();
    await expect(stale.enqueueAsSystemOnce('fulfill', {}, options)).rejects.toMatchObject({ status: 503 });
    expect(f.db.prepare('SELECT generation, released_at FROM _workflow_runtime_owner_lease').get()).toEqual({ generation: 2, released_at: null });
  } finally { release.resolve(); await f.close(); }
});

test('non-cooperative physical work leaves restart-required even after its late return', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0;
  const f = fixture({
    shutdownGraceMs: 10,
    register(registry) {
      registry.registerHandler('held', async () => {
        calls++; entered.resolve(); await release.promise; return 'too late';
      });
      registry.create({ name: 'held', steps: [{ name: 'held', handler: 'held' }] });
    },
  });
  try {
    await f.owner.start();
    const stale = f.owner.requireReadyService();
    const receipt = await stale.enqueueAsSystemOnce('held', {}, {
      principal: 'synthetic-orders', reason: 'Synthetic held callback', scope: applicationServiceDataScope(), idempotencyKey: 'order:2',
    });
    await entered.promise;
    f.pause();
    await until(() => f.status() === 'restart-required');
    release.resolve();
    await Bun.sleep(240);
    expect(f.status()).toBe('restart-required');
    expect(calls).toBe(1);
    expect(stale.get(receipt.instanceId)?.status).toBe('running');
    expect(f.timers.size).toBe(0);
    expect(f.runtime.get(ZERO_WORKFLOW_SERVICE)).toBeNull();
  } finally { release.resolve(); await f.close(); }
});

test('a competing live owner wins; stopping during contention never clears or reacquires its generation', async () => {
  let checks = 0;
  const f = fixture({ async ensureAuthReady() { checks++; } });
  let other: WorkflowService | undefined;
  try {
    await f.owner.start();
    f.pause();
    other = new WorkflowService(f.db, f.owner.registry, {
      runtimeOwnership: { now: f.now, heartbeat: false, ownerId: 'winner' },
    });
    await other.recoverInFlight();
    await until(() => checks >= 2);
    expect(f.status()).toBe('recovering');
    await f.owner.stop();
    const count = checks;
    await Bun.sleep(425);
    expect(checks).toBe(count);
    expect(other.pollTimeouts()).toBe(0);
    expect(f.db.prepare('SELECT owner_id, generation, released_at FROM _workflow_runtime_owner_lease').get())
      .toEqual({ owner_id: 'winner', generation: 2, released_at: null });
  } finally { await other?.dispose(); await f.close(); }
});

test('a stop while Guardian reloads prevents a late publication', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let checks = 0, published = 0;
  const f = fixture({
    async ensureAuthReady() { if (++checks === 2) { entered.resolve(); await release.promise; } },
    onServiceCreated() { published++; },
  });
  try {
    await f.owner.start();
    f.pause();
    await entered.promise;
    await f.owner.stop();
    release.resolve(); await Bun.sleep(10);
    expect(published).toBe(1);
    expect(f.runtime.get(ZERO_WORKFLOW_SERVICE)).toBeNull();
    expect(f.timers.size).toBe(0);
    expect(f.scheduler.has('workflow-retries')).toBeFalse();
  } finally { release.resolve(); await f.close(); }
});

test('an ownership fence tripped inside a rolled-back write does not poison the replacement', async () => {
  const f = fixture();
  try {
    await f.owner.start();
    const stale = f.owner.requireReadyService();
    f.pause(false);
    expect(() => f.db.transaction(() => stale.pollTimeouts())).toThrow(expect.objectContaining({ code: 'WORKFLOW_RUNTIME_LEASE_LOST' }));
    await until(() => f.status() === 'ready');
    expect(f.owner.requireReadyService()).not.toBe(stale);
    f.pause();
    await until(() => f.status() === 'ready');
    expect(f.db.prepare('SELECT generation FROM _workflow_runtime_owner_lease').get()).toEqual({ generation: 3 });
    expect(f.timers.size).toBe(1);
  } finally { await f.close(); }
});

test('failed rebinding retires the unpublished candidate and does not retry it', async () => {
  let publications = 0;
  const f = fixture({ onServiceCreated() { if (++publications > 1) throw new Error('Synthetic rebind failure'); } });
  try {
    await f.owner.start();
    f.pause();
    await until(() => f.status() === 'restart-required');
    expect(f.timers.size).toBe(0);
    expect(f.runtime.get(ZERO_WORKFLOW_SERVICE)).toBeNull();
    expect(f.scheduler.has('workflow-retries')).toBeFalse();
    expect(f.db.prepare('SELECT generation, released_at FROM _workflow_runtime_owner_lease').get())
      .toEqual({ generation: 2, released_at: f.now() });
  } finally { await f.close(); }
});
