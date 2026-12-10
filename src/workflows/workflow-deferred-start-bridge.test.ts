/** Exact sealed handoffs against the real Torrent runtime. Synthetic state only; no providers or app database. */
import { expect, test } from 'bun:test';
import { createReactiveDB } from '../sync/reactive-db';
import { applicationServiceDataScope, trustedSystemServiceDataScope } from '../auth/service-data-scope';
import { WorkflowService, getWorkflowGraphRuntime } from './workflow-service';
import { WorkflowRegistry } from './workflow-registry';
import { defineWorkflowTables } from './workflow-schema';
import { flow, requestAndWait, step } from './workflow-dsl';
import { workflowDeferredStarts } from './workflow-deferred-start-bridge';
import { WorkflowError } from './workflow-error';
import type { StepContext } from './types';

function fixture(multi = false) {
  const db = createReactiveDB({ mode: 'memory' }); defineWorkflowTables(db);
  const registry = new WorkflowRegistry(), calls = { count: 0 };
  registry.registerActivity({ name: 'synthetic.echo', version: '1', databaseCallable: true, handler: async context => { calls.count++; return context.input; } });
  registry.create({ name: 'synthetic.report', version: 1, flow: flow(step('echo', { name: 'synthetic.echo', version: '1' })) });
  registry.registerHandler('legacy', async () => ({})); registry.create({ name: 'legacy', steps: [{ name: 'old', handler: 'legacy', retries: 1 }] });
  const service = new WorkflowService(db, registry, { tenancyMode: multi ? 'multi' : 'single', wakeTimer: false });
  return { db, service, registry, calls, bridge: workflowDeferredStarts(service), async close() { await service.dispose(); db.dispose(); } };
}
test('authority seals bind the durable generation, receipts reconcile without a new effect, and wrong commands cannot poison recovery', async () => {
  const f = fixture();
  try {
    const authority = f.bridge.system({ principal: 'synthetic.scheduler', reason: 'Synthetic scheduled task', scope: applicationServiceDataScope() });
    const pin = f.bridge.pin(authority, 'synthetic.report', { value: 1 }, 1), seal = f.bridge.seal(authority, 'jobs:synthetic:1');
    expect(f.bridge.open(seal, 'jobs:synthetic:1')).toEqual(authority);
    expect(() => f.bridge.open(seal, 'jobs:synthetic:2')).toThrow();
    expect(() => f.bridge.open({ ...seal, authorityMac: '0'.repeat(64) }, 'jobs:synthetic:1')).toThrow();
    expect(() => f.bridge.pin(authority, 'legacy', {}, 1)).toThrow();
    expect(f.bridge.inspect(authority, pin, { value: 1 }, 'job:one', 'jobs:synthetic:1')).toBeNull();
    const receipt = await f.bridge.enqueue(authority, pin, { value: 1 }, 'job:one', 'jobs:synthetic:1', () => {});
    expect(f.bridge.inspect(authority, pin, { value: 1 }, 'job:one', 'jobs:synthetic:1')!.receipt).toEqual(receipt);
    expect(await f.bridge.enqueue(authority, pin, { value: 1 }, 'job:one', 'jobs:synthetic:1', () => {})).toEqual(receipt);
    expect(() => f.bridge.inspect(authority, pin, { value: 2 }, 'job:one', 'jobs:synthetic:1')).toThrow();
    expect(() => f.bridge.inspect(authority, pin, { value: 1 }, 'job:one', 'jobs:synthetic:2')).toThrow();
    expect(() => f.bridge.inspect(authority, { ...pin, fingerprint: '0'.repeat(64) }, { value: 1 }, 'job:one', 'jobs:synthetic:1')).toThrow();
    expect(f.calls.count).toBe(1);
    expect(f.db.prepare('SELECT count(*) AS n FROM _workflow_system_start_receipts').get()).toEqual({ n: 1 });
  } finally { await f.close(); }
});
test('new handoffs retain the final synchronous source fence and disposal retires even read-only recovery', async () => {
  const f = fixture();
  try {
    const authority = f.bridge.system({ principal: 'synthetic.scheduler', reason: 'Synthetic scheduled task' }), pin = f.bridge.pin(authority, 'synthetic.report', {}, 1);
    expect(() => f.bridge.enqueue(authority, pin, {}, 'job:one', 'jobs:one:1', () => { throw new WorkflowError('Synthetic revoked source', 'WORKFLOW_AUTHORITY_CHANGED', 409); })).toThrow();
    expect(() => f.bridge.enqueue(authority, pin, {}, 'job:one', 'jobs:one:1', async () => {})).toThrow();
    expect(f.db.prepare('SELECT count(*) AS n FROM workflow_instances').get()).toEqual({ n: 0 });
    expect(f.calls.count).toBe(0);
    await f.service.dispose();
    expect(() => f.bridge.inspect(authority, pin, {}, 'job:one', 'jobs:one:1')).toThrow();
  } finally { await f.close(); }
});
test('a newly shadowing tenant definition cannot replace an admitted global-code pin at dispatch', async () => {
  const f = fixture(true), alpha = trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: 'synthetic-alpha' }), beta = trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: 'synthetic-beta' });
  try {
    const authority = f.bridge.system({ principal: 'synthetic.scheduler', reason: 'Synthetic scheduled task', scope: alpha });
    const pin = f.bridge.pin(authority, 'synthetic.report', {}, 1), compiled = f.registry.getCompiledWorkflow('synthetic.report')!;
    getWorkflowGraphRuntime(f.service).versions.publish({ name: compiled.name, source: 'database', graphFormat: 'graph', schemaVersion: 1,
      graph: compiled.graph, version: 1, scope: { type: 'tenant', id: alpha.tenantId } });
    expect(() => f.bridge.enqueue(authority, pin, {}, 'job:one', 'jobs:one:1', () => {})).toThrow();
    expect(f.calls.count).toBe(0);
    const other = f.bridge.system({ principal: 'synthetic.scheduler', reason: 'Synthetic scheduled task', scope: beta });
    const otherPin = f.bridge.pin(other, 'synthetic.report', {}, 1);
    await f.bridge.enqueue(other, otherPin, {}, 'job:one', 'jobs:one:1', () => {});
    expect(f.bridge.inspect(authority, pin, {}, 'job:one', 'jobs:one:1')).toBeNull();
  } finally { await f.close(); }
});

function hold() {
  let release!: () => void, enter!: (value: StepContext) => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<StepContext>(resolve => { enter = resolve; });
  return { release, entered, async run(context: StepContext) { enter(context); await pending; } };
}

function physicalFixture(handler: (context: StepContext) => Promise<unknown>) {
  const db = createReactiveDB({ mode: 'memory' });
  db.getRawDatabase().run('PRAGMA temp_store=MEMORY');
  defineWorkflowTables(db);
  const registry = new WorkflowRegistry();
  registry.registerActivity({ name: 'synthetic.hold', version: '1', databaseCallable: false, handler });
  registry.create({ name: 'synthetic.hold', version: 1,
    flow: flow(step('hold', { name: 'synthetic.hold', version: '1' }, { timeoutMs: 100 })) });
  registry.create({ name: 'synthetic.wait', version: 1, flow: flow(requestAndWait('answer', 'answer.event')) });
  let now = Date.parse('2026-12-01T00:00:00Z');
  const options = { clock: { now: () => new Date(now) }, wakeTimer: false as const, shutdownGraceMs: 0 };
  const system = { principal: 'synthetic.scheduler', reason: 'Synthetic physical review' };
  const service = new WorkflowService(db, registry, options), bridge = workflowDeferredStarts(service), authority = bridge.system(system);
  return { db, registry, options, service, bridge, authority, system, advanceClock() { now += 100; },
    async close() {
      try { await service.dispose(); }
      finally { try { await service.drainPhysical(); } finally { db.dispose(); } }
    } };
}

for (const stop of ['cancel', 'timeout'] as const) test(`exact sealed physical settlement distinguishes ${stop} from actual body completion`, async () => {
  const target = hold(), unrelated = hold();
  let calls = 0;
  const f = physicalFixture(async context => { calls++; await (context.input === 'target' ? target : unrelated).run(context); });
  const input = 'target', binding = 'jobs:target:1', key = 'job:target';
  try {
    const pin = f.bridge.pinRegistered(f.authority, 'synthetic.hold', input, 1);
    const inspect = () => f.bridge.inspectPhysicalSettlement(f.authority, pin, input, key, binding);
    expect(inspect()).toBeNull();
    const receipt = await f.bridge.enqueue(f.authority, pin, input, key, binding, () => {});
    const context = await target.entered;
    expect(inspect()).toEqual({ receipt, status: 'running', physicalSettlement: 'unsettled' });
    await f.service.enqueueEventAsSystem(receipt.instanceId, 'unused.event', null, { ...f.system, idempotencyKey: 'event:queued' });
    const queue = () => f.db.prepare('SELECT queued_count FROM _workflow_event_usage WHERE instance_id = ?').get(receipt.instanceId);
    expect(queue()).toEqual({ queued_count: 1 });
    if (stop === 'cancel') f.service.cancel(receipt.instanceId);
    else { f.advanceClock(); expect(f.service.pollTimeouts()).toBe(1); }
    const status = stop === 'cancel' ? 'cancelled' : 'failed';
    expect(f.bridge.inspect(f.authority, pin, input, key, binding)).toEqual({ receipt, status });
    expect(context.signal!.aborted).toBe(true);
    expect(queue()).toEqual({ queued_count: 0 });
    expect(inspect()).toEqual({ receipt, status, physicalSettlement: 'unsettled' });
    expect(() => f.bridge.inspectPhysicalSettlement(f.authority, pin, input, key, 'jobs:wrong:1')).toThrow();
    expect(() => f.bridge.inspectPhysicalSettlement(f.authority, { ...pin, fingerprint: '0'.repeat(64) }, input, key, binding)).toThrow();

    // An unrelated, still-physical activity never delays this exact observation.
    const other = await f.bridge.enqueue(f.authority, pin, 'unrelated', 'job:other', 'jobs:other:1', () => {});
    const otherContext = await unrelated.entered;
    target.release();
    await f.service.advance(receipt.instanceId);
    expect(inspect()).toEqual({ receipt, status, physicalSettlement: 'settled' });
    expect(otherContext.signal!.aborted).toBe(false);
    expect(f.service.getInstance(other.instanceId)!.status).toBe('running');

    await expect(f.service.resume(receipt.instanceId)).rejects.toMatchObject({ code: 'WORKFLOW_STATE_INVALID' });
    await expect(f.service.sendEvent(receipt.instanceId, 'unused.event')).rejects.toMatchObject({ code: 'WORKFLOW_STATE_INVALID' });
    expect(await f.bridge.enqueue(f.authority, pin, input, key, binding, () => {})).toEqual(receipt);
    expect(inspect()?.physicalSettlement).toBe('settled');
    expect(calls).toBe(2);
  } finally { target.release(); unrelated.release(); await f.close(); }
});

test('a successor owner does not certify a previous owner’s still-running, logically cancelled activity', async () => {
  const body = hold(), f = physicalFixture(context => body.run(context));
  let successor: WorkflowService | undefined;
  try {
    const key = 'job:physical', binding = 'jobs:physical:1';
    const pin = f.bridge.pinRegistered(f.authority, 'synthetic.hold', {}, 1);
    const seal = f.bridge.seal(f.authority, binding);
    const receipt = await f.bridge.enqueue(f.authority, pin, {}, key, binding, () => {});
    const context = await body.entered;
    f.service.cancel(receipt.instanceId);
    await f.service.dispose();
    expect(context.signal!.aborted).toBe(true);
    expect(() => f.bridge.inspectPhysicalSettlement(f.authority, pin, {}, key, binding)).toThrow();

    successor = new WorkflowService(f.db, f.registry, f.options);
    await successor.recoverInFlight();
    const bridge = workflowDeferredStarts(successor), retained = bridge.open(seal, binding);
    const inspect = () => bridge.inspectPhysicalSettlement(retained, pin, {}, key, binding);
    expect(inspect()).toEqual({ receipt, status: 'cancelled', physicalSettlement: 'unverified' });
    expect(await bridge.enqueue(retained, pin, {}, key, binding, () => {})).toEqual(receipt);
    body.release();
    await f.service.drainPhysical();
    expect(inspect()?.physicalSettlement).toBe('unverified');
  } finally {
    body.release();
    try { await successor?.dispose(); }
    finally { try { await successor?.drainPhysical(); } finally { await f.close(); } }
  }
});

test('a completed exact sealed activity can settle after the frontier and attempt cleanup', async () => {
  const f = physicalFixture(async () => ({ completed: true }));
  try {
    const pin = f.bridge.pinRegistered(f.authority, 'synthetic.hold', {}, 1);
    const receipt = await f.bridge.enqueue(f.authority, pin, {}, 'job:done', 'jobs:done:1', () => {});
    await f.service.advance(receipt.instanceId);
    expect(f.bridge.inspectPhysicalSettlement(f.authority, pin, {}, 'job:done', 'jobs:done:1')).toEqual({
      receipt, status: 'completed', physicalSettlement: 'settled',
    });
  } finally { await f.close(); }
});

test('a sealed graph with interaction delivery or response behavior is not a fixed-activity settlement capability', async () => {
  const f = physicalFixture(async () => {});
  try {
    const pin = f.bridge.pinRegistered(f.authority, 'synthetic.wait', {}, 1);
    const receipt = await f.bridge.enqueue(f.authority, pin, {}, 'job:wait', 'jobs:wait:1', () => {});
    await f.service.advance(receipt.instanceId);
    expect(getWorkflowGraphRuntime(f.service).listInteractions(receipt.instanceId)).toHaveLength(1);
    f.service.cancel(receipt.instanceId);
    expect(f.bridge.inspectPhysicalSettlement(f.authority, pin, {}, 'job:wait', 'jobs:wait:1')).toEqual({
      receipt, status: 'cancelled', physicalSettlement: 'unverified',
    });
  } finally { await f.close(); }
});
