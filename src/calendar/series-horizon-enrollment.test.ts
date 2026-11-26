/** Enrollment orchestration over a retained Calendar store double and the
 * actual Jobs source broker, SQLite MEMORY writer and sealed Torrent catalog.
 * The separate 026 integration exercises the persisted Calendar store itself. */
import { expect, test } from 'bun:test';
import { JobsError } from '../jobs/error';
import { jobsRealm } from '../jobs/realm';
import { jobSourceScheduleId, type JobSourceRegistration } from '../jobs/source-model';
import { memorySourceJobsFixture, type MemoryJobsOperation } from '../jobs/test-support/memory-source-fixture';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { normalizeCalendarTimedSeriesAuthoring } from './series-authoring';
import { runCalendarSeriesHorizonEnrollmentTurn } from './series-horizon-enrollment';
import { calendarSeriesHorizonEnrollmentRunId, type CalendarSeriesHorizonEnrollment as Retained,
  type CalendarSeriesHorizonEnrollmentOptions, type CalendarSeriesHorizonReviewCode } from './series-horizon-enrollment-store';
import { calendarSeriesHorizonCreateKey, type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { CALENDAR_SERIES_HORIZON_JOB, CALENDAR_SERIES_HORIZON_SEMANTICS, registerCalendarSeriesHorizonWorkflow } from './series-horizon-jobs';
import type { CalendarSeriesForwardPublishedSourceSnapshot, CalendarSeriesPublishedWindow } from './series-native-source';
import { calendarHash as hash } from './validation';

type Turn = Parameters<typeof runCalendarSeriesHorizonEnrollmentTurn>;
type Dependencies = Turn[0];
type Candidate = ReturnType<typeof candidate>;
type Read = { kind: 'due'; throughMs: number; limit: number } | { kind: 'pending'; throughMs: number; limit: number }
  | { kind: 'next'; leadMs: number };
type Enroll = { input: CalendarSeriesHorizonJobInput; registration: JobSourceRegistration }
  | { kind: 'review-due'; candidate: Candidate; reviewCode: CalendarSeriesHorizonReviewCode };
type Settlement = { intentId: string; expectedRevision: number } & ({ outcome: 'scheduled'; scheduleId: string }
  | { outcome: 'retry'; nextAtMs: number } | { outcome: 'review'; reviewCode: CalendarSeriesHorizonReviewCode });
const CREATE = 'jobs.source.schedule.create', REGISTER = 'jobs.source.register';
const ACTIVATE = 'synthetic-horizon-enrollment-activate', POLICY_VERSION = 'synthetic-enrollment-policy';
const day = (value: string) => Date.parse(value + 'T00:00:00.000Z');
const UTC_START = '2030-01-03';
const POLICY = { leadMs: 60_000, windowDays: 2, ttlMs: 60_000, retryMs: 1_000 };
const authoring = normalizeCalendarTimedSeriesAuthoring({ kind: 'timed-series-v1', recurrence: { kind: 'timed-local-v1',
  localStart: '2030-01-01T10:00:00.000', timeZone: 'UTC', fold: 'earlier', durationMilliseconds: 3_600_000,
  rule: { frequency: 'daily', interval: 1, end: { kind: 'after', count: 40 } } },
template: { resourceIds: ['resource'], title: 'Synthetic enrolled series', bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
  appointmentType: null, visit: null, participants: [] } }, { maxResources: 16, maxParticipants: 100 });

function candidate(seriesId: string, nominalUntil = UTC_START) {
  return { seriesId, sourcePublicationId: 'source-' + seriesId, headId: 'head-' + seriesId, headRevision: 7,
    progressDigest: hash(['prior-progress', seriesId]), windowUntilMs: day(nominalUntil), nominalUntil,
    viewId: 'view-' + seriesId, pointerRevision: 4, contentRevision: 7, exceptionRevision: 2 };
}

function snapshot(owner: CalendarOwnerRecord, row: Candidate, window: CalendarSeriesPublishedWindow): CalendarSeriesForwardPublishedSourceSnapshot {
  return { snapshot: { kind: 'calendar-series-source-snapshot-v1', scopeId: owner.scope_id, ownerId: owner.owner_id, rootHash: owner.root_hash,
    realmFingerprint: owner.realm_fingerprint, sourceId: 'source-id-' + row.seriesId, seriesId: row.seriesId, segmentId: 'segment-' + row.seriesId,
    segmentRecordId: 'segment-record-' + row.seriesId, generationId: 'generation-' + row.seriesId, sourceGeneration: 1, controlRevision: 1,
    exceptionRevision: row.exceptionRevision, preparationId: window.runId, basePublicationId: window.sourcePublicationId,
    planManifestDigest: hash('manifest'), preparationExpiresAtMs: window.expiresAtMs, intentDigest: hash('intent'), authoringDigest: hash(authoring),
    engineGeneration: hash('engine'), policyGeneration: hash(POLICY_VERSION), authoring,
    grant: { grantId: 'grant-' + row.seriesId, grantEpoch: 1, authorityDigest: hash('authority'), resourceDigest: hash(['resource']) },
    resourceRevisions: [{ id: 'resource', revision: 1 }] },
  frontier: { nominalUntil: row.nominalUntil, windowUntilMs: row.windowUntilMs, viewId: row.viewId, viewPublicationId: 'prior-view',
    pointerRevision: row.pointerRevision, contentRevision: row.contentRevision, exceptionRevision: row.exceptionRevision, viewRevision: row.contentRevision },
  continuation: { headId: row.headId, headRevision: row.headRevision, runId: 'prior-run', progressId: 'prior-progress',
    progressDigest: row.progressDigest, checkpoint: { status: 'range-complete' } } };
}

async function fixture(candidates: readonly Candidate[], options: {
  beforeJobsCreate?(operation: MemoryJobsOperation): void; afterJobsCreate?(operation: MemoryJobsOperation): void;
  beforeMapping?(row: Retained): void; alterSource?(row: Candidate, original: CalendarSeriesForwardPublishedSourceSnapshot): CalendarSeriesForwardPublishedSourceSnapshot;
} = {}) {
  const stop = new AbortController(), retained = new Map<string, Retained>(), reviewed = new Map<string, string>(),
    sourceReads: CalendarSeriesPublishedWindow[] = [], reads: Read[] = [];
  const memory = await memorySourceJobsFixture({ nativeWriter: true, definition: CALENDAR_SERIES_HORIZON_JOB,
    registerWorkflow(registry) { registerCalendarSeriesHorizonWorkflow(registry, async () => { throw new Error('Enrollment must not run Torrent.'); }); },
    beforeWrite(operation) {
      if (operation.name !== CREATE) return;
      const work = (operation.input as { admission: { input: CalendarSeriesHorizonJobInput } }).admission.input;
      expect(retained.get(work.window.runId)?.input).toEqual(work);
      options.beforeJobsCreate?.(operation);
    },
    afterWrite(operation) { if (operation.name === CREATE) options.afterJobsCreate?.(operation); },
  });
  try {
    memory.advance(day(UTC_START) - 5_000 - memory.now());
    const owner: CalendarOwnerRecord = { id: 'calendar:' + hash('application'), scope_id: 'application', owner_id: 'synthetic-owner',
      root_hash: 'a'.repeat(64), realm_fingerprint: jobsRealm.fingerprint, established: 1 };
    const makeSource = () => memory.source({ identity: { domain: 'calendar.series-horizon', databaseId: owner.id },
      policyVersion: POLICY_VERSION, semanticsVersion: CALENDAR_SERIES_HORIZON_SEMANTICS });
    let source = makeSource();
    const now = memory.now(), seed = candidates[0]!;
    const pinInput: CalendarSeriesHorizonJobInput = { kind: 'calendar-series-horizon-v1', seriesId: seed.seriesId, createdAtMs: now,
      dueAtMs: now, expiresAtMs: now + POLICY.ttlMs, slice: 0,
      window: { runId: 'q-horizon-pin', sourcePublicationId: seed.sourcePublicationId, windowFromMs: seed.windowUntilMs,
        windowUntilMs: day('2030-01-05'), nominalFrom: seed.nominalUntil, nominalUntil: '2030-01-05' },
      frontier: { headId: seed.headId, headRevision: seed.headRevision, progressDigest: seed.progressDigest, viewId: seed.viewId,
        pointerRevision: seed.pointerRevision, contentRevision: seed.contentRevision, exceptionRevision: seed.exceptionRevision } };
    const registration = await source.api.registration.activate({ expectedRevision: 0, idempotencyKey: ACTIVATE, pinInput });
    const store = (): Dependencies['store'] => {
      const available = () => candidates.filter(row => ![...retained.values()].some(item => item.input.seriesId === row.seriesId) && !reviewed.has(row.seriesId));
      const pending = () => [...retained.values()].filter(row => row.state === 'pending');
      const readPage = <T>(items: readonly T[], limit: number) => ({ items: items.slice(0, limit), more: items.length > limit });
      return { owner, signal: stop.signal, assertCurrent() { stop.signal.throwIfAborted(); },
        async read<T>(raw: unknown, operation: CalendarSeriesHorizonEnrollmentOptions): Promise<T> {
          operation.assertCurrent(); const request = raw as Read;
          reads.push(request);
          const value = request.kind === 'due'
            ? readPage(available().filter(row => row.windowUntilMs <= request.throughMs), request.limit)
            : request.kind === 'pending'
              ? readPage(pending().filter(row => row.nextAtMs !== null && row.nextAtMs <= request.throughMs), request.limit)
              : [ ...available().map(row => row.windowUntilMs - request.leadMs), ...pending().flatMap(row => row.nextAtMs === null ? [] : [row.nextAtMs]) ]
                .sort((a, b) => a - b)[0] ?? null;
          return value as T;
        },
        async enroll<T>(raw: unknown, operation: CalendarSeriesHorizonEnrollmentOptions): Promise<T> {
          operation.assertCurrent(); const request = raw as Enroll;
          if ('kind' in request && request.kind === 'review-due') {
            reviewed.set(request.candidate.seriesId, request.reviewCode);
            return null as T;
          }
          if (!('input' in request) || !('registration' in request)) throw new Error('Expected exact retained Calendar enrollment.');
          const input = request.input, id = input.window.runId;
          const old = retained.get(id);
          if (old) { expect(old.input).toEqual(input); return old as T; }
          const row: Retained = { input, registration: request.registration, state: 'pending', revision: 1, nextAtMs: input.createdAtMs, scheduleId: null, reviewCode: null };
          retained.set(id, row); return row as T;
        },
        async settleDispatch<T>(raw: unknown, operation: CalendarSeriesHorizonEnrollmentOptions): Promise<T> {
          operation.assertCurrent(); const request = raw as Settlement;
          const row = retained.get(request.intentId);
          if (!row || request.expectedRevision !== row.revision) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
          if (request.outcome === 'scheduled') options.beforeMapping?.(row);
          const next: Retained = request.outcome === 'scheduled' ? { ...row, revision: row.revision + 1, state: 'scheduled', scheduleId: request.scheduleId, nextAtMs: null }
            : request.outcome === 'retry' ? { ...row, revision: row.revision + 1, nextAtMs: request.nextAtMs }
              : { ...row, revision: row.revision + 1, state: 'review', reviewCode: request.reviewCode, nextAtMs: null };
          retained.set(request.intentId, next); return next as T;
        },
      };
    };
    let settlementStore = store();
    const turn = (turnOptions?: Turn[1]) => runCalendarSeriesHorizonEnrollmentTurn({ store: settlementStore, jobs: source.api,
      policy: POLICY, now: memory.now,
      async readForward(window) {
        sourceReads.push(window);
        const candidate = candidates.find(row => row.seriesId === window.seriesId);
        if (!candidate) throw new Error('Synthetic Calendar source missing.');
        const current = snapshot(owner, candidate, window);
        return options.alterSource?.(candidate, current) ?? current;
      },
    }, turnOptions);
    return { owner, memory, retained, reviewed, sourceReads, reads, registration, turn, jobs: () => source.api,
      originalSchedule: (work: CalendarSeriesHorizonJobInput) => jobSourceScheduleId(source.identity, calendarSeriesHorizonCreateKey(work)),
      jobsRows: (table: string) => memory.rows(source.scope, table),
      async restart() {
        await memory.restartService(); source = makeSource(); settlementStore = store();
        await source.api.hydration!.attach({ originalActivateKey: ACTIVATE, expectedRegistration: registration, pinInput });
      },
      async close() { stop.abort(); await memory.close(); },
    };
  } catch (error) { stop.abort(); await memory.close(); throw error; }
}

for (const afterExpiry of [false, true]) test(`retains a due window before Jobs and recovers its unacknowledged mapping ${afterExpiry ? 'at expiry' : 'before expiry'}`, async () => {
  let lostCreate = 0, lostMapping = 0;
  const row = candidate('series-recover');
  const f = await fixture([row], {
    afterJobsCreate() { if (!lostCreate++) throw new JobsError('JOBS_OUTCOME_UNKNOWN'); },
    beforeMapping() { if (!lostMapping++) throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN'); },
  });
  try {
    await expect(f.turn({ limit: 2 })).rejects.toMatchObject({ code: 'CALENDAR_OUTCOME_UNKNOWN' });
    expect(lostCreate).toBe(1); expect(lostMapping).toBe(1);
    const runId = calendarSeriesHorizonEnrollmentRunId(f.owner, row), before = f.retained.get(runId)!;
    expect(before).toMatchObject({ state: 'pending', scheduleId: null, input: { seriesId: row.seriesId, slice: 0,
      window: { runId, sourcePublicationId: row.sourcePublicationId, nominalFrom: UTC_START, nominalUntil: '2030-01-05',
        windowFromMs: day(UTC_START), windowUntilMs: day('2030-01-05') }, frontier: { headRevision: row.headRevision, progressDigest: row.progressDigest } } });
    expect(f.sourceReads).toHaveLength(1);
    expect(before.input.expiresAtMs - before.input.createdAtMs).toBe(POLICY.ttlMs);
    const scheduleId = f.originalSchedule(before.input), original = await f.jobs().schedules.get(scheduleId);
    expect(original.admission).toMatchObject({ input: before.input, timing: { kind: 'once', at: new Date(before.input.dueAtMs).toISOString(),
      maxLatenessMs: before.input.expiresAtMs - before.input.dueAtMs - 1 } });
    expect(f.jobsRows('job_schedules')).toHaveLength(1);

    f.memory.advance(afterExpiry ? before.input.expiresAtMs - f.memory.now() : POLICY.retryMs);
    await f.restart();
    expect(await f.jobs().registration.get()).toEqual(f.registration);
    expect(await f.turn({ limit: 2 })).toMatchObject({ enrolled: 0, scheduled: 1 });
    expect(f.retained.get(runId)).toMatchObject({ input: before.input, registration: f.registration, state: 'scheduled', scheduleId });
    expect(await f.jobs().schedules.get(scheduleId)).toEqual(original);
    expect(f.sourceReads).toHaveLength(1); expect(lostCreate).toBe(1); expect(lostMapping).toBe(2);
    expect(f.memory.commands.filter(operation => operation.name === CREATE)).toHaveLength(1);
    expect(f.memory.commands.filter(operation => operation.name === REGISTER)).toHaveLength(1);
    expect(await f.turn()).toMatchObject({ enrolled: 0, scheduled: 0, more: false });
    expect(f.jobsRows('_jobs_occurrences')).toEqual([]);
  } finally { await f.close(); }
}, 30_000);

test('a recoverable first enrollment does not block a second eligible series, and a bounded turn leaves later due work discoverable', async () => {
  const alpha = candidate('a-backoff'), beta = candidate('b-healthy'), gamma = candidate('c-later');
  let deferOnce = true;
  const f = await fixture([alpha, beta, gamma], { beforeJobsCreate(operation) {
    const work = (operation.input as { admission: { input: CalendarSeriesHorizonJobInput } }).admission.input;
    if (work.seriesId === alpha.seriesId && deferOnce) { deferOnce = false; throw new JobsError('JOBS_NOT_READY'); }
  } });
  try {
    const now = f.memory.now(), turn = await f.turn({ limit: 2 });
    expect(turn).toMatchObject({ enrolled: 2, scheduled: 1, retried: 1, more: true });
    expect(f.sourceReads.map(row => row.seriesId)).toEqual([alpha.seriesId, beta.seriesId]);
    const get = (row: Candidate) => f.retained.get(calendarSeriesHorizonEnrollmentRunId(f.owner, row));
    expect(get(alpha)).toMatchObject({ state: 'pending', nextAtMs: now + POLICY.retryMs });
    expect(get(beta)).toMatchObject({ state: 'scheduled' });
    expect(get(gamma)).toBeUndefined();
    expect(f.reads.filter(request => request.kind !== 'next').every(request => request.limit <= 2)).toBe(true);

    expect(await f.turn({ limit: 2 })).toMatchObject({ enrolled: 1, scheduled: 1 });
    expect(get(gamma)).toMatchObject({ state: 'scheduled' });
    expect(get(alpha)).toMatchObject({ state: 'pending' });
    const original = get(alpha)!.input;
    f.memory.advance(POLICY.retryMs);
    expect(await f.turn({ limit: 2 })).toMatchObject({ enrolled: 0, scheduled: 1 });
    expect(get(alpha)).toMatchObject({ state: 'scheduled', input: original, scheduleId: f.originalSchedule(original) });
    expect(f.sourceReads.map(row => row.seriesId)).toEqual([alpha.seriesId, beta.seriesId, gamma.seriesId]);
    expect(f.jobsRows('job_schedules')).toHaveLength(3);
    expect(f.jobsRows('_jobs_occurrences')).toEqual([]);
  } finally { await f.close(); }
}, 30_000);

test('never enrolls or schedules a candidate whose retained source frontier changed across the planning read', async () => {
  const stale = candidate('a-stale'), healthy = candidate('b-current');
  const f = await fixture([stale, healthy], { alterSource(row, snapshot) {
    return row.seriesId === stale.seriesId ? { ...snapshot, frontier: { ...snapshot.frontier, contentRevision: row.contentRevision + 1 } } : snapshot;
  } });
  try {
    const turn = await f.turn({ limit: 2 });
    expect(turn).toMatchObject({ enrolled: 1, scheduled: 1 });
    expect(f.retained.has(calendarSeriesHorizonEnrollmentRunId(f.owner, stale))).toBe(false);
    expect(f.reviewed.has(stale.seriesId)).toBe(false);
    expect(f.retained.get(calendarSeriesHorizonEnrollmentRunId(f.owner, healthy))).toMatchObject({ state: 'scheduled' });
    expect(f.sourceReads.map(row => row.seriesId)).toEqual([stale.seriesId, healthy.seriesId]);
    expect(f.memory.commands.filter(operation => operation.name === CREATE)).toHaveLength(1);
    expect(f.jobsRows('job_schedules')).toHaveLength(1);
  } finally { await f.close(); }
}, 30_000);

test('due discovery stays read-only until the exact lead threshold', async () => {
  const future = candidate('series-not-due', '2030-01-04');
  const f = await fixture([future]);
  try {
    const due = future.windowUntilMs - POLICY.leadMs;
    expect(await f.turn()).toMatchObject({ enrolled: 0, scheduled: 0, more: false, nextWakeAt: due });
    expect(f.sourceReads).toEqual([]); expect(f.retained.size).toBe(0); expect(f.jobsRows('job_schedules')).toEqual([]);
    f.memory.advance(due - f.memory.now() - 1);
    expect(await f.turn()).toMatchObject({ enrolled: 0, scheduled: 0, nextWakeAt: due });
    f.memory.advance(1);
    expect(await f.turn()).toMatchObject({ enrolled: 1, scheduled: 1 });
    expect(f.sourceReads).toHaveLength(1);
    const work = f.retained.get(calendarSeriesHorizonEnrollmentRunId(f.owner, future))!.input;
    expect(work).toMatchObject({ createdAtMs: due, dueAtMs: due, expiresAtMs: due + POLICY.ttlMs });
    expect((await f.jobs().schedules.get(f.originalSchedule(work))).admission.timing)
      .toMatchObject({ at: new Date(due).toISOString(), maxLatenessMs: POLICY.ttlMs - 1 });
  } finally { await f.close(); }
}, 30_000);

test('a retained dispatch with no original Jobs receipt enters review at expiry without a fresh create', async () => {
  const row = candidate('series-expired'); let attempted = 0;
  const f = await fixture([row], { beforeJobsCreate() { attempted++; throw new JobsError('JOBS_NOT_READY'); } });
  try {
    expect(await f.turn()).toMatchObject({ enrolled: 1, scheduled: 0, retried: 1 });
    const id = calendarSeriesHorizonEnrollmentRunId(f.owner, row), original = f.retained.get(id)!;
    expect(original.state).toBe('pending'); expect(attempted).toBe(1);
    const key = calendarSeriesHorizonCreateKey(original.input);
    expect(await f.jobs().schedules.reconcileCreate(key)).toBeNull();
    f.memory.advance(original.input.expiresAtMs - f.memory.now());
    expect(await f.turn()).toMatchObject({ enrolled: 0, scheduled: 0, retried: 0, reviewed: 1, nextWakeAt: null });
    expect(f.retained.get(id)).toMatchObject({ input: original.input, state: 'review', reviewCode: 'expired', scheduleId: null });
    expect(attempted).toBe(1); expect(f.sourceReads).toHaveLength(1); expect(f.jobsRows('job_schedules')).toEqual([]);
  } finally { await f.close(); }
}, 30_000);
