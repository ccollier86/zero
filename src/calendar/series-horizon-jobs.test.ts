/** Actual source Jobs/native realm writer and sealed Torrent workflows in SQLite
 * MEMORY. Only Calendar's physical owner and bounded materialization are doubled. */
import { expect, test } from 'bun:test';
import { serviceDataScopeKey } from '../auth/service-data-scope';
import { JobsError } from '../jobs/error';
import { jobsRealm } from '../jobs/realm';
import { jobSourcePrincipal, jobSourceScheduleId, type JobSourceScheduleReceipt } from '../jobs/source-model';
import { memorySourceJobsFixture, untilMemoryJobs, type MemoryJobsOperation } from '../jobs/test-support/memory-source-fixture';
import type { WorkflowInstanceRecord } from '../workflows/types';
import { CalendarError } from './error';
import {
  CALENDAR_SERIES_HORIZON_MAX_SLICES, calendarSeriesHorizonCreateKey, type CalendarSeriesHorizonJobInput,
} from './series-horizon-job-input';
import {
  CALENDAR_SERIES_HORIZON_JOB, CALENDAR_SERIES_HORIZON_SEMANTICS,
  calendarSeriesHorizonSourceContract, executeCalendarSeriesHorizonJob, registerCalendarSeriesHorizonWorkflow, scheduleCalendarSeriesHorizon,
} from './series-horizon-jobs';
import { calendarHash } from './validation';

type Dependencies = Parameters<typeof executeCalendarSeriesHorizonJob>[0];
type Runner = Dependencies['run'];
type Activity = Parameters<typeof registerCalendarSeriesHorizonWorkflow>[1];
const REGISTER = 'jobs.source.register', CREATE = 'jobs.source.schedule.create';
const ACTIVATE_KEY = 'synthetic-horizon-original-activation';
const MAX_WAIT_MS = 10_000;

function input(now: number, slice = 0, dueDelay = 2_000): CalendarSeriesHorizonJobInput {
  return {
    kind: 'calendar-series-horizon-v1', seriesId: 'synthetic-series', createdAtMs: now, dueAtMs: now + dueDelay,
    expiresAtMs: now + 90_000, slice,
    frontier: { headId: 'synthetic-frontier', headRevision: 7, progressDigest: 'd'.repeat(64),
      viewId: 'synthetic-selected-view', pointerRevision: 4, contentRevision: 7, exceptionRevision: 2 },
    window: { runId: 'synthetic-original-window', sourcePublicationId: 'synthetic-source-publication',
      nominalFrom: '2030-01-03', nominalUntil: '2030-01-15',
      windowFromMs: Date.parse('2030-01-03T00:00:00.000Z'), windowUntilMs: Date.parse('2030-01-15T00:00:00.000Z') },
  };
}

async function fixture(options: { run: Runner; afterWrite?: (operation: MemoryJobsOperation) => void; slice?: number; dueDelay?: number }) {
  let execute: Activity | undefined;
  const memory = await memorySourceJobsFixture({ nativeWriter: true, definition: CALENDAR_SERIES_HORIZON_JOB, afterWrite: options.afterWrite,
    registerWorkflow(registry) {
      registerCalendarSeriesHorizonWorkflow(registry, context => {
        if (!execute) throw new Error('Synthetic horizon executor has not been installed.');
        return execute(context);
      });
    },
  });
  try {
    const original = input(memory.now(), options.slice, options.dueDelay);
    const policyVersion = 'synthetic-horizon-policy-v1';
    const source = memory.source({ identity: { domain: 'calendar.series-horizon', databaseId: 'calendar:' + calendarHash('application') },
      policyVersion, semanticsVersion: CALENDAR_SERIES_HORIZON_SEMANTICS });
    const registration = await source.api.registration.activate({ expectedRevision: 0, idempotencyKey: ACTIVATE_KEY, pinInput: original });
    const principal = jobSourcePrincipal(registration.id);
    const system = memory.bridge.system({ principal, reason: 'Synthetic sealed horizon Jobs qualification', scope: source.scope });
    const workflow = memory.bridge.pinRegistered(system, CALENDAR_SERIES_HORIZON_JOB.workflow.name, original, CALENDAR_SERIES_HORIZON_JOB.workflow.version);
    const contract = calendarSeriesHorizonSourceContract({ id: source.identity.databaseId, owner_id: source.identity.ownerId,
      root_hash: source.identity.rootHash, scope_id: source.identity.scopeId, realm_fingerprint: jobsRealm.fingerprint, established: 1 }, policyVersion, workflow);
    const contexts: Parameters<Activity>[0][] = [], runs: CalendarSeriesHorizonJobInput[] = [], activityErrors = new Map<string, unknown>();
    let fresh = true;
    const assertCurrent = () => { expect(memory.stats()).toMatchObject({ activeLeases: 0, backendLeases: 0 }); };
    const assertFresh = () => { if (!fresh) throw new CalendarError('CALENDAR_POLICY_STALE'); };
    execute = context => {
      contexts.push(context);
      expect(context.zero).toBeNull();
      expect(context.execution).toMatchObject({ kind: 'system', principal, scopeKind: 'application', scopeId: 'application', tenantId: null });
      return executeCalendarSeriesHorizonJob({ source: contract, jobs: source.api,
        inspect: (id, scope) => memory.workflows.getInstance(id, scope), assertCurrent, assertFresh, now: memory.now,
        async run(work, authority) {
          expect(memory.stats()).toMatchObject({ activeLeases: 0, backendLeases: 0 });
          expect(authority.signal).toBeInstanceOf(AbortSignal);
          authority.assertCurrent();
          runs.push(work); return options.run(work, authority);
        },
      }, context).catch(error => { activityErrors.set(context.instanceId, error); throw error; });
    };
    const schedule = (work = original) => scheduleCalendarSeriesHorizon(source.api, registration, work);
    const jobsRows = (table: string) => memory.rows(source.scope, table);
    const receipts = () => memory.torrentDb.prepare('SELECT count(*) AS n FROM _workflow_system_start_receipts').get() as { n: number };
    const instances = () => memory.torrentDb.list('workflow_instances') as unknown as WorkflowInstanceRecord[];
    const instanceForSlice = (slice: number) => instances().find(row => row.input !== null && JSON.parse(row.input).slice === slice);
    const outcome = async (slice: number) => {
      await untilMemoryJobs(() => instanceForSlice(slice)?.status === 'completed', MAX_WAIT_MS);
      return JSON.parse(instanceForSlice(slice)!.output!);
    };
    const tickAt = async (instant: number) => { expect(instant).toBeGreaterThanOrEqual(memory.now()); memory.advance(instant - memory.now()); await memory.tick(); };
    const scope = source.scope;
    return { memory, original, source, registration, scope, system, workflow, contexts, runs, activityErrors, schedule, jobsRows, receipts,
      outcome, tickAt, setStale() { fresh = false; }, close: () => memory.close() };
  } catch (error) { await memory.close(); throw error; }
}

test('the native source Jobs runner starts two exact sealed horizon slices under the original immutable due instant', async () => {
  const f = await fixture({ async run(work, authority) {
    authority.assertFresh(); return { state: work.slice === 0 ? 'pending' : 'published' };
  } });
  try {
    expect(CALENDAR_SERIES_HORIZON_JOB.origin).toBe('source');
    const first = await f.schedule();
    expect(first).toMatchObject({ id: jobSourceScheduleId(f.source.identity, calendarSeriesHorizonCreateKey(f.original)),
      sourceId: f.registration.id, generation: 1, policyGeneration: f.registration.generation });
    const selected = await f.source.api.schedules.get(first.id);
    expect(selected.admission).toMatchObject({ actorId: null, principal: null, input: f.original, timing: { at: new Date(f.original.dueAtMs).toISOString() },
      source: { id: f.registration.id, generation: f.registration.generation }, workflow: f.workflow });
    expect(await f.schedule()).toEqual(first);
    expect(f.jobsRows('job_schedules')).toHaveLength(1);
    await f.tickAt(f.original.dueAtMs - 1);
    expect(f.contexts).toHaveLength(0); expect(f.receipts()).toEqual({ n: 0 });

    await f.tickAt(f.original.dueAtMs);
    expect(await f.outcome(0)).toMatchObject({ state: 'advanced', slice: 0, runId: f.original.window.runId });
    const nextId = String(f.jobsRows('job_schedules').find(row => row.id !== first.id)?.id);
    const nextSchedule = await f.source.api.schedules.get(nextId);
    const next = nextSchedule.admission.input as unknown as CalendarSeriesHorizonJobInput;
    expect(next).toEqual({ ...f.original, slice: 1 });
    expect(nextId).toBe(jobSourceScheduleId(f.source.identity, calendarSeriesHorizonCreateKey(next)));
    expect(nextSchedule.admission.timing).toMatchObject({ at: new Date(next.dueAtMs).toISOString() });
    await f.tickAt(next.dueAtMs);
    expect(await f.outcome(1)).toMatchObject({ state: 'published', slice: 1, runId: f.original.window.runId });
    const occurrence = { generation: 1, scheduledAt: f.original.dueAtMs };
    const evidence = [await f.source.api.executions.get(first.id, occurrence), await f.source.api.executions.get(nextId, occurrence)];
    expect(evidence.map(row => row?.instanceId)).toEqual(f.contexts.map(context => context.instanceId));
    expect(new Set(evidence.map(row => row?.instanceId)).size).toBe(2);
    expect(f.runs).toEqual([f.original, next]); expect(f.receipts()).toEqual({ n: 2 });
    await f.tickAt(next.dueAtMs + 60_000);
    expect(f.jobsRows('_jobs_occurrences')).toHaveLength(2); expect(f.jobsRows('job_schedules')).toHaveLength(2);
    expect(f.jobsRows('_jobs_occurrences').map(row => row.terminal_status)).toEqual(['completed', 'completed']);
    expect(f.memory.commands.filter(x => x.name === REGISTER)).toHaveLength(1);
    expect(f.memory.failures).toEqual([]);
  } finally { await f.close(); }
}, 45_000);

test('the source recovers lost initial and successor schedule acknowledgments via their original Jobs receipt', async () => {
  let uncertain = 0;
  const f = await fixture({ afterWrite(operation) {
    if (operation.name === CREATE) { uncertain++; throw new JobsError('JOBS_OUTCOME_UNKNOWN'); }
  }, async run(work, authority) { authority.assertFresh(); return { state: work.slice === 0 ? 'pending' : 'published' }; } });
  try {
    const first = await f.schedule();
    expect(uncertain).toBe(1);
    expect(await f.source.api.schedules.reconcileCreate(calendarSeriesHorizonCreateKey(f.original))).toEqual(first);
    await f.tickAt(f.original.dueAtMs);
    expect(await f.outcome(0)).toMatchObject({ state: 'advanced' });
    expect(uncertain).toBe(2);
    const followupId = String(f.jobsRows('job_schedules').find(row => row.id !== first.id)?.id);
    const followup = await f.source.api.schedules.get(followupId);
    const next = followup.admission.input as unknown as CalendarSeriesHorizonJobInput;
    expect(next).toEqual({ ...f.original, slice: 1 });
    const replay: JobSourceScheduleReceipt = await f.schedule(next);
    expect(replay).toEqual(followup.receipt);
    expect(await f.source.api.schedules.reconcileCreate(calendarSeriesHorizonCreateKey(next))).toEqual(replay);
    await expect(f.schedule({ ...next, expiresAtMs: next.expiresAtMs + 1 })).rejects.toMatchObject({ code: 'JOBS_INTENT_CONFLICT' });
    expect(f.memory.commands.filter(x => x.name === CREATE)).toHaveLength(2); expect(uncertain).toBe(2);
    await f.tickAt(next.dueAtMs);
    expect(await f.outcome(1)).toMatchObject({ state: 'published' });
    expect(f.runs.map(work => work.slice)).toEqual([0, 1]); expect(f.receipts()).toEqual({ n: 2 });
  } finally { await f.close(); }
}, 45_000);

test('ordinary Jobs and a sealed native start with the same principal, graph and input cannot impersonate the original horizon occurrence', async () => {
  const f = await fixture({ async run() { return { state: 'source-complete' }; } });
  try {
    const request = f.memory.request();
    await expect(request.enqueue(CALENDAR_SERIES_HORIZON_JOB, f.original, { idempotencyKey: 'ordinary-source-attempt', ownership: 'service' }))
      .rejects.toMatchObject({ code: 'JOBS_FORBIDDEN' });
    const created = await f.schedule();
    expect((await request.schedules.list()).items).toEqual([]);
    await expect(request.schedules.get(created.id)).rejects.toMatchObject({ code: 'JOBS_NOT_FOUND' });
    expect(await f.source.api.executions.get(created.id, { generation: 1, scheduledAt: f.original.dueAtMs })).toBeNull();
    await f.tickAt(f.original.dueAtMs);
    expect(await f.outcome(0)).toMatchObject({ state: 'source-complete' });
    const originalEvidence = await f.source.api.executions.get(created.id, { generation: 1, scheduledAt: f.original.dueAtMs });
    expect(originalEvidence).toMatchObject({ instanceId: f.contexts[0]!.instanceId, scheduledAt: f.original.dueAtMs, generation: 1 });
    // The original Jobs/Torrent receipt now exists and all other activity
    // inputs match. Only the unqualified Torrent instance identity differs.
    const unrelated = await f.memory.bridge.enqueue(f.system, f.workflow, f.original, 'synthetic-unrelated-horizon-start', 'synthetic-unrelated-horizon-binding', () => {});
    await untilMemoryJobs(() => f.contexts.some(context => context.instanceId === unrelated.instanceId), MAX_WAIT_MS);
    await untilMemoryJobs(() => f.memory.workflows.getSteps(unrelated.instanceId, f.scope)[0]?.status === 'failed', MAX_WAIT_MS);
    expect(f.activityErrors.get(unrelated.instanceId)).toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    expect(await f.source.api.executions.get(created.id, { generation: 1, scheduledAt: f.original.dueAtMs })).toEqual(originalEvidence);
    expect(f.runs).toEqual([f.original]); expect(f.jobsRows('job_schedules')).toHaveLength(1);
    expect(serviceDataScopeKey(f.scope)).toBe('application');
  } finally { await f.close(); }
}, 45_000);

for (const scenario of [
  { state: 'aborted', expected: { state: 'aborted' }, last: false },
  { state: 'needs-review', expected: { state: 'needs-review', reason: 'blocked' }, last: false },
  { state: 'pending', expected: { state: 'needs-review', reason: 'slice-limit' }, last: true },
] as const) test(`horizon ${scenario.expected.state}/${scenario.state} leaves no automatic successor Jobs schedule`, async () => {
  const f = await fixture({ slice: scenario.last ? CALENDAR_SERIES_HORIZON_MAX_SLICES - 1 : 0,
    async run(_work, authority) {
      authority.assertFresh();
      return scenario.state === 'needs-review' ? { state: 'needs-review', reason: 'blocked' } : { state: scenario.state };
    },
  });
  try {
    await f.schedule(); await f.tickAt(f.original.dueAtMs);
    expect(await f.outcome(f.original.slice)).toMatchObject({ ...scenario.expected, runId: f.original.window.runId, slice: f.original.slice });
    await f.tickAt(f.original.expiresAtMs + 1);
    expect(f.runs).toEqual([f.original]); expect(f.receipts()).toEqual({ n: 1 });
    expect(f.jobsRows('job_schedules')).toHaveLength(1); expect(f.jobsRows('_jobs_occurrences')).toHaveLength(1);
    expect(f.memory.commands.filter(x => x.name === CREATE)).toHaveLength(1);
  } finally { await f.close(); }
}, 45_000);

test('a current sealed slice reports stale review when live policy changes after work and before successor admission', async () => {
  let retireLocalPolicy = () => {};
  const f = await fixture({ async run(_work, authority) {
    authority.assertFresh(); retireLocalPolicy(); return { state: 'pending' };
  } });
  try {
    retireLocalPolicy = f.setStale;
    await f.schedule(); await f.tickAt(f.original.dueAtMs);
    expect(await f.outcome(0)).toEqual({ runId: f.original.window.runId, slice: 0, state: 'needs-review', reason: 'stale' });
    expect(await f.source.api.registration.get()).toEqual(f.registration);
    expect(f.runs).toEqual([f.original]); expect(f.jobsRows('job_schedules')).toHaveLength(1);
    expect(f.memory.commands.filter(x => x.name === CREATE)).toHaveLength(1);
  } finally { await f.close(); }
}, 45_000);

test('a bounded slice that reaches the original deadline reports expired review without extending the window', async () => {
  let expireWindow = () => {};
  const f = await fixture({ dueDelay: 89_000, async run(_work, authority) {
    authority.assertFresh(); expireWindow(); return { state: 'pending' };
  } });
  try {
    expireWindow = () => f.memory.advance(f.original.expiresAtMs - f.memory.now());
    await f.schedule(); await f.tickAt(f.original.dueAtMs);
    expect(await f.outcome(0)).toEqual({ runId: f.original.window.runId, slice: 0, state: 'needs-review', reason: 'expired' });
    expect(f.memory.now()).toBe(f.original.expiresAtMs);
    expect(f.runs).toEqual([f.original]); expect(f.jobsRows('job_schedules')).toHaveLength(1);
    expect(f.memory.commands.filter(x => x.name === CREATE)).toHaveLength(1);
  } finally { await f.close(); }
}, 45_000);
