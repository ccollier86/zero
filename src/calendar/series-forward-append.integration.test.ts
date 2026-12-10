/** Actual registered 025 writers, signed owners and native SQLite MEMORY only.
 * The trusted parent execution/COMMIT adapter is local; no file, actor process,
 * SYSTEM custody or UTC availability certificate is claimed. */
import { expect, test } from 'bun:test';
import { trustedSystemServiceDataScope } from '../auth/service-data-scope';
import { DatabaseError } from '../databases/database-error';
import { cloneDatabaseSerializableValue, type DatabaseSerializableValue } from '../databases/database-operations';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession, type DatabaseReadQueryContext } from '../databases/database-read-query-capability';
import { runDatabaseRealmCommand, type DatabaseRealm } from '../databases/database-realm';
import { DatabaseRuntime } from '../databases/database-runtime';
import { DatabaseWriterOperationEngine } from '../databases/database-writer-engine';
import { Migrator } from '../migrations/migrator';
import { LoggingActorSource, normalizeLoggingActorSourceBinding } from '../logging/logging-actor-source';
import { LoggingSourceOutbox } from '../logging/logging-source-outbox';
import { loggingContext, loggingEvent } from '../logging/test-support/logging-fixture';
import { createPlatformSQLiteService } from '../persistence';
import type { CalendarRequestAuthority } from './authority';
import { CalendarError, readCalendarRejection } from './error';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_FORWARD_APPEND_TABLES as a } from './realm-series-forward-append-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarSeriesAdoptedEditRealm } from './series-adopted-edit-realm';
import { createCalendarSeriesChildEditBroker } from './series-child-edit-broker';
import { readCalendarSeriesChildTarget } from './series-child-reader';
import { readCalendarSelectedSeriesOccupancy } from './series-children-occupancy';
import { captureCalendarSeriesCompilationSource } from './series-compilation';
import { calendarSeriesForwardAppendRealm as forwardRealm } from './series-forward-append-realm';
import { CALENDAR_SERIES_FORWARD_SOURCE_QUERY, calendarSeriesForwardSourceProjectionInput } from './series-forward-source-projection';
import type { CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import type { CalendarSeriesHorizonAttemptAuthority, CalendarSeriesHorizonJobResult } from './series-horizon-jobs';
import type { CalendarSeriesHorizonEnrollment, CalendarSeriesHorizonEnrollmentOptions, CalendarSeriesHorizonEnrollmentStore } from './series-horizon-enrollment-store';
import type { CalendarIntegrationOwner } from './integration-runtime';
import { runCalendarSeriesHorizonSlice } from './series-horizon-task';
import {
  createCalendarSeriesMaterializationController, settleCalendarSeriesMaterialization,
  type CalendarSeriesMaterializationWindow,
} from './series-materialization-controller';
import { createCalendarSeriesForwardPublishedSourceReader, type CalendarSeriesForwardPublishedSourceSnapshot, type CalendarSeriesPublishedWindow } from './series-native-source';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { createCalendarSeriesNativeOwner, type CalendarSeriesNativeAttemptAuthority, type CalendarSeriesNativeOwnerDependencies } from './series-runtime-owner';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';

const BEGIN = 'calendar.series.run.begin', STAGE = 'calendar.series.run.stage', PUBLISH = 'calendar.series.run.publish';
const limits = { maxResources: 16, maxParticipants: 100 };
const day = (date: string) => Date.parse(date + 'T00:00:00.000Z');
const slot = (date: string, hour = 10) => `${date}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const jan1 = '2030-01-01', jan2 = '2030-01-02', jan3 = '2030-01-03', jan4 = '2030-01-04', jan5 = '2030-01-05';

function fixture(options: { resources?: number; count?: number; realm?: DatabaseRealm; start?: string; until?: string } = {}) {
  const stop = new AbortController(), sqlite = createPlatformSQLiteService({ mode: 'ephemeral', emitTelemetry: false });
  const realm = options.realm ?? forwardRealm, redrive = realm.version === '30', settlement = redrive || realm.version === '29', recovery = settlement || realm.version === '28',
    cutoff = recovery || realm.version === '27',
    enrollment = cutoff || realm.version === '26';
  let base: ReturnType<typeof seriesMaterializationWriterFixture> | undefined, nativeOwner: ReturnType<typeof createCalendarSeriesNativeOwner> | undefined;
  let runtime: DatabaseRuntime | undefined, engine: DatabaseWriterOperationEngine | undefined;
  const close = () => {
    try { nativeOwner?.close(); }
    finally {
      stop.abort();
      try { engine?.close(); }
      finally { try { runtime?.close(); } finally { try { base?.close(); } finally { sqlite.close(); } } }
    }
  };
  try {
    const f = base = seriesMaterializationWriterFixture({ resources: options.resources ?? 2, count: options.count ?? 5, windowUntil: options.until ?? jan3,
      ...(options.start ? { start: options.start } : {}) }, { realm, database: sqlite.raw,
      install(db) {
        const migrator = new Migrator({ dbPath: ':memory:', database: db, createBackups: false, log() {}, migrations: realm.migrations,
          migrationTableStages: realm.migrationTableStages });
        try {
          expect(migrator.run(realm.version.padStart(3, '0'))).toEqual(
            ['022', '023', '024', '025', ...(enrollment ? ['026'] : []), ...(cutoff ? ['027'] : []), ...(recovery ? ['028'] : []),
              ...(settlement ? ['029'] : []), ...(redrive ? ['030'] : [])]);
        } finally { migrator.dispose(); }
      } });
    expect(realm.migrationChecksums.slice(0, 24)).toEqual([...calendarSeriesAdoptedEditRealm.migrationChecksums]);
    expect(f.db.query('SELECT version,checksum FROM _migrations ORDER BY version').all()).toEqual([...realm.migrationChecksums]);
    f.begin();
    let cursor = f.projection, complete = false;
    for (let i = 0; i < 100; i++) {
      const { step } = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT); cursor = step.cursor;
      if (step.progress.checkpoint.phase === 'complete') { complete = true; break; }
    }
    if (!complete) throw new Error('Synthetic initial source did not materialize');
    f.prepare(); f.publish(); f.cleanup();
    const appRuntime = runtime = DatabaseRuntime.open({ id: 'synthetic-forward-native-writer', role: 'service', sqlite, ownsSQLite: false,
      tables: realm.tables, migrations: realm.migrations, migrationTableStages: realm.migrationTableStages });
    const writer = engine = new DatabaseWriterOperationEngine({ realm, runtime, writerPolicy: f.transport.writerPolicy as never });
    const calls: { name: string; input: DatabaseSerializableValue; result?: DatabaseSerializableValue }[] = [];
    let refuseNextPublish: (() => void) | undefined;
    let beforeCommit: ((name: string) => void) | undefined;
    const query = (name: string, input: DatabaseSerializableValue) => {
      try { return writer.execute({ type: 'query', name, input }).value; }
      catch (error) { throw readCalendarRejection(error) ?? error; }
    };
    const command = (name: string, input: DatabaseSerializableValue, op: { requestId?: string; guard: () => void; finalCommitGuard?: () => void }) => {
      const call: typeof calls[number] = { name, input }; calls.push(call);
      op.guard();
      try {
        const result = writer.execute({ type: 'command', name, input, idempotencyKey: op.requestId! }, undefined, () => {
          op.guard(); op.finalCommitGuard?.();
          beforeCommit?.(name);
          if (name === PUBLISH && refuseNextPublish) {
            const observe = refuseNextPublish; refuseNextPublish = undefined;
            observe();
            throw new DatabaseError('DATABASE_AUTHORITY_CHANGED', 'Synthetic final publish authority changed.', { outcome: 'not-committed' });
          }
          return undefined;
        });
        return call.result = (result.value as { output: { value: DatabaseSerializableValue } }).output.value;
      } catch (error) {
        if (error instanceof DatabaseError && error.code === 'DATABASE_AUTHORITY_CHANGED' && error.outcome === 'not-committed') {
          throw new CalendarError('CALENDAR_FORBIDDEN', error.outcome);
        }
        throw readCalendarRejection(error) ?? error;
      }
    };
    const ownerCurrent = (current: typeof f.ownerRecord) => { expect(current).toEqual(f.ownerRecord); };
    const policyCurrent = (generation: string) => { expect(generation).toBe(f.snapshot.policyGeneration); };
    const makeOwner = (attempt?: CalendarSeriesNativeAttemptAuthority) => createCalendarSeriesNativeOwner({
      profile: redrive ? 'horizon-redrive-v1' : settlement ? 'horizon-settlement-v1' : recovery ? 'horizon-recovery-v1' : cutoff ? 'horizon-cutoff-v1'
        : enrollment ? 'horizon-enrollment-v1' : 'forward-child-append-v1',
      owner: f.ownerRecord,
      transport: f.transport, signal: stop.signal, assertOwnerCurrent: ownerCurrent,
      assertSeriesPolicyCurrent: (_scope, value) => policyCurrent(value),
      ...(attempt ? { attempt } : {}),
      async execute<T>(...args: Parameters<CalendarSeriesNativeOwnerDependencies['execute']>): Promise<T> {
        const [kind, name, input, op] = args; op.guard();
        return (kind === 'query' ? query(name, input) : command(name, input, op)) as T;
      },
    });
    const owner = nativeOwner = makeOwner();
    const scope = trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: f.actor.scopeId.slice(7) });
    const authority: CalendarRequestAuthority = { actor: f.actor, scope, signal: stop.signal, guard() {}, async confirm() { this.guard(); } };
    const edits = createCalendarSeriesChildEditBroker({ owner: f.ownerRecord, transport: f.transport, signal: stop.signal, limits,
      assertOwnerCurrent: ownerCurrent, assertSeriesPolicyCurrent: (_scope, generation) => policyCurrent(generation),
      async query(name, input, options) { options.guard(); return query(name, input); },
      async command(name, input, options) { return command(name, input, options); },
    });
    const read = <T>(fn: (context: DatabaseReadQueryContext) => T) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), fn);
    const rows = (table: string) => f.db.query<Record<string, unknown>, []>(`SELECT * FROM ${table} ORDER BY id`).all();
    const state = (runId: string) => f.db.query<{ revision: number; state: string; phase: string; candidate_count: number }, [string]>(`SELECT revision,state,phase,candidate_count FROM ${n.runState} WHERE id=?`).get(runId);
    const identity = (nominalDate: string) => f.db.query<{ appointment_id: string }, [string]>(`SELECT appointment_id FROM ${c.heads} WHERE nominal_key=?`).get(`timed-v1:${nominalDate}T10:00:00.000`)!.appointment_id;
    const child = (id: string) => read(context => readCalendarSeriesChildTarget(context, f.actor, id, 'manage'));
    const occupancy = (r: string, date: string, hour?: number) => read(context => readCalendarSelectedSeriesOccupancy(context, {
      scopeId: f.actor.scopeId, resourceIds: [r], occupiedStartMs: Date.parse(slot(date, hour)),
      occupiedEndMs: Date.parse(slot(date, hour)) + 3_600_000, nowMs: Date.now(),
    }));
    const move = (key: string, id: string, revision: number, date: string, hour: number) => edits.editOne(authority, key, {
      operation: 'replace', appointmentId: id, expectedChildRevision: revision,
      template: { resourceIds: [f.resources[0]!], title: 'Synthetic moved occurrence', participants: [], appointmentType: null, visit: null },
      interval: { kind: 'timed-v1', startAt: slot(date, hour), endAt: slot(date, hour + 1), timeZone: 'UTC', bufferBeforeMinutes: 0, bufferAfterMinutes: 0 },
    });
    const cancel = (key: string, id: string, revision: number) => edits.editOne(authority, key, { operation: 'cancel', appointmentId: id, expectedChildRevision: revision });
    const snapshot = () => ({ bytes: f.db.serialize(), seq: appRuntime.db.currentSeq });
    const horizon = (runId: string, from: string, until: string, patch?: Partial<CalendarSeriesMaterializationWindow>) => {
      const now = Date.now(), retained: CalendarSeriesPublishedWindow = { runId, seriesId: f.snapshot.seriesId,
        sourcePublicationId: f.beginPayload.sourcePublicationId, createdAtMs: now, expiresAtMs: now + 600_000 };
      const reader = createCalendarSeriesForwardPublishedSourceReader({ owner: f.ownerRecord, signal: stop.signal, policyGeneration: f.snapshot.policyGeneration,
        assertOwnerCurrent: ownerCurrent, assertSeriesAuthorityCurrent: policyCurrent, assertWindowCurrent: current => { expect(current).toEqual(retained); } }, retained);
      const sourceRead = read(reader), source = captureCalendarSeriesCompilationSource(sourceRead.snapshot, limits);
      const window = { runId, sourcePublicationId: retained.sourcePublicationId, nominalFrom: from, nominalUntil: until,
        windowFromMs: day(from), windowUntilMs: day(until), ...patch };
      const controller = () => createCalendarSeriesMaterializationController({ owner, transport: f.transport, source, window, continuation: sourceRead.continuation });
      const job: CalendarSeriesHorizonJobInput = { kind: 'calendar-series-horizon-v1', seriesId: retained.seriesId, window,
        createdAtMs: retained.createdAtMs, dueAtMs: retained.createdAtMs, expiresAtMs: retained.expiresAtMs, slice: 0,
        frontier: { headId: sourceRead.continuation.headId, headRevision: sourceRead.continuation.headRevision,
          progressDigest: sourceRead.continuation.progressDigest, viewId: sourceRead.frontier.viewId, pointerRevision: sourceRead.frontier.pointerRevision,
          contentRevision: sourceRead.frontier.contentRevision, exceptionRevision: sourceRead.frontier.exceptionRevision } };
      return { ...sourceRead, window, job, run: (maxCommands = 32) => controller().run({ maxCommands }) };
    };
    const runJob = async (input: CalendarSeriesHorizonJobInput,
      options: { now?: number; forbidSource?: boolean; authority?: CalendarSeriesHorizonAttemptAuthority } = {}) => {
      const attempt = options.authority ?? { owner: f.ownerRecord, signal: stop.signal, assertCurrent() {}, assertFresh() {
        if (options.forbidSource) throw new Error('Terminal or expired work attempted fresh Calendar authority.');
      } };
      const bounded = makeOwner(attempt);
      try {
        return await runCalendarSeriesHorizonSlice({ owner: bounded, transport: f.transport, limits, authority: attempt,
          ...(options.now === undefined ? {} : { now: () => options.now! }),
          async readSource(window) {
            attempt.assertFresh();
            return query(CALENDAR_SERIES_FORWARD_SOURCE_QUERY, calendarSeriesForwardSourceProjectionInput(f.ownerRecord, f.snapshot.policyGeneration,
              window, realm.fingerprint)) as unknown as CalendarSeriesForwardPublishedSourceSnapshot;
          },
        }, input);
      } finally { bounded.close(); }
    };
    const retire = async (runId: string) => {
      await owner.retire({ runId, seriesId: f.snapshot.seriesId, expectedRevision: state(runId)!.revision, logicalKey: `abort-${runId}`, limit: 1 });
      return settleCalendarSeriesMaterialization(owner, { runId, seriesId: f.snapshot.seriesId, maxCommands: 8 });
    };
    const replay = (name: string, runId: string) => {
      const previous = calls.find(call => call.name === name && call.result !== undefined && (call.input as { payload?: { runId?: string } }).payload?.runId === runId);
      if (!previous || previous.result === undefined) throw new Error('Missing accepted synthetic signed packet');
      // Bypass only Fabric's separate transport receipt cache; exercise the
      // actual registered domain replay and same retained signed envelope.
      expect(runDatabaseRealmCommand(realm, appRuntime.db, name, previous.input, f.transport.writerPolicy as never)).toEqual({ ok: true, value: previous.result });
    };
    function refusePublish(observe: () => void) { refuseNextPublish = observe; }
    return { f, owner, rows, state, identity, child, occupancy, move, cancel, snapshot, horizon, retire, replay, refusePublish, calls, runJob, close,
      command, query, makeOwner, beforeCommit(hook?: (name: string) => void) { beforeCommit = hook; },
      logging() {
        const tenantId = owner.scope.tenantId;
        const binding = normalizeLoggingActorSourceBinding({ records: false, workflow: true, policyVersion: 'calendar-horizon-stop-test',
          scope: tenantId === null ? { kind: 'application', tenantId } : { kind: 'tenant', tenantId }, sourceQueue: { maxEvents: 1 } });
        const outbox = new LoggingSourceOutbox(appRuntime.db, binding.sourceQueue), source = new LoggingActorSource(appRuntime.db, binding);
        const attribution = { ...loggingContext(tenantId), actor: { kind: 'user' as const, id: f.actor.userId, sessionId: 'synthetic-stop-session', initiatorId: null } };
        return { source, attribution, fill: () => outbox.enqueue({ ...loggingEvent('synthetic-audit-pressure', tenantId), sourceId: outbox.sourceId }) };
      },
    };
  } catch (error) { close(); throw error; }
}

test('025 appends only contiguous nominal work, respects moved occupancy and settles the exact winning frontier', async () => {
  const f = fixture();
  try {
    const first = f.identity(jan1), second = f.identity(jan2), resource = f.f.resources[0]!;
    const immutable = () => ['calendar_series', '_calendar_series_generations', '_calendar_series_grants', '_calendar_series_publications', c.viewPublications].map(f.rows);
    const original = immutable();
    expect(await f.move('move-into-next-window', first, 1, jan3, 10)).toMatchObject({ id: first, revision: 2 });
    const conflicting = f.horizon('blocked-by-moved-child', jan3, jan4);
    expect(conflicting.frontier).toMatchObject({ nominalUntil: jan3, windowUntilMs: day(jan3), exceptionRevision: 1 });
    expect(await conflicting.run(1)).toMatchObject({ state: 'pending', commands: 1 });
    const beforeConflict = f.snapshot();
    await expect(conflicting.run(1)).rejects.toMatchObject({ code: 'CALENDAR_BOOKING_CONFLICT' });
    expect(f.snapshot()).toEqual(beforeConflict);
    expect(f.occupancy(resource, jan3)).toMatchObject({ currentConflict: true, pendingConflict: false });
    expect(await f.retire(conflicting.window.runId)).toMatchObject({ state: 'aborted', cleanupPending: false });

    expect(await f.move('move-to-later-effective-slot', first, 2, jan4, 14)).toMatchObject({ id: first, revision: 3 });
    expect(await f.cancel('cancel-other-base-child', second, 1)).toMatchObject({ id: second, revision: 2, operation: 'series.child.cancelled' });
    const oldHeads = f.rows(c.heads), oldResources = f.rows(c.resources);
    const winner = f.horizon('winning-window', jan3, jan4), competitor = f.horizon('competing-window', jan3, jan4);
    expect(winner.frontier).toMatchObject({ nominalUntil: jan3, windowUntilMs: day(jan3), exceptionRevision: 3 });
    expect(competitor.continuation).toEqual(winner.continuation);
    const quiet = f.snapshot();
    await expect(f.horizon('skip-a-day', jan4, jan5).run(1)).rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
    await expect(f.horizon('shift-utc-boundary', jan3, jan4, { windowFromMs: day(jan3) + 1 }).run(1)).rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
    expect(f.snapshot()).toEqual(quiet);

    expect(await winner.run()).toMatchObject({ state: 'published', cleanupPending: false });
    expect(f.state(winner.window.runId)).toMatchObject({ candidate_count: 1, state: 'published' });
    expect(f.rows(a.witnesses)).toContainEqual(expect.objectContaining({ id: winner.window.runId, nominal_from: jan3, nominal_until: jan4,
      view_id: winner.frontier.viewId, pointer_revision: winner.frontier.pointerRevision, exception_revision: 3,
      continuation_revision: winner.continuation.headRevision, prior_progress_id: winner.continuation.progressId,
      prior_progress_digest: winner.continuation.progressDigest }));
    expect(f.rows(n.continuationHeads)).toEqual([expect.objectContaining({ run_id: winner.window.runId, revision: winner.continuation.headRevision + 1 })]);
    const afterWinner = f.snapshot();
    await expect(competitor.run(1)).rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
    expect(f.state(competitor.window.runId)).toBeNull();
    f.replay(PUBLISH, winner.window.runId);
    expect(await winner.run()).toMatchObject({ commands: 0, state: 'published', cleanupPending: false });
    expect(f.snapshot()).toEqual(afterWinner);

    const next = f.horizon('next-window', jan4, jan5);
    expect(next.frontier).toMatchObject({ nominalUntil: jan4, windowUntilMs: day(jan4), exceptionRevision: 3 });
    expect(await next.run()).toMatchObject({ state: 'published', cleanupPending: false });
    expect(f.rows(c.heads).filter(row => row.appointment_id === first || row.appointment_id === second)).toEqual(oldHeads);
    expect(f.rows(c.resources).filter(row => row.appointment_id === first || row.appointment_id === second)).toEqual(oldResources);
    expect(f.identity(jan3)).not.toBe(first); expect(f.identity(jan4)).not.toBe(first);
    expect(f.child(first)).toMatchObject({ status: 'confirmed', booking: { interval: { startAt: slot(jan4, 14) } } });
    expect(f.child(second)).toMatchObject({ status: 'cancelled', booking: { interval: { startAt: slot(jan2) } } });
    expect(f.occupancy(resource, jan1).currentConflict).toBe(false);
    expect(f.occupancy(resource, jan2).currentConflict).toBe(false);
    expect(f.occupancy(resource, jan3).currentConflict).toBe(true);
    expect(f.occupancy(resource, jan4).currentConflict).toBe(true);
    expect(f.occupancy(resource, jan4, 14).currentConflict).toBe(true);
    expect(immutable()).toEqual(original); expect(f.rows(n.claims)).toEqual([]);
    expect(f.f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 60_000);

test('025 resumes a multi-step forward window after a late publication refusal leaves the prior frontier intact', async () => {
  const f = fixture({ resources: 8, count: 20 });
  try {
    const id = f.identity(jan1), nativeResource = f.f.resources[0]!;
    expect(await f.move('create-multipage-exception', id, 1, jan1, 14)).toMatchObject({ id, revision: 2 });
    const lookahead = f.horizon('multi-step-window', jan3, '2030-01-15'), runId = lookahead.window.runId;
    const livePhase = () => {
      const raw = f.f.db.query<{ publication_cursor_json: string }, [string]>(`SELECT publication_cursor_json FROM ${n.runState} WHERE id=?`).get(runId);
      return raw ? JSON.parse(raw.publication_cursor_json).phase as string | undefined : undefined;
    };
    for (let i = 0; i < 64 && livePhase() !== 'ready'; i++) expect(await lookahead.run(1)).toMatchObject({ state: 'pending', commands: 1 });
    expect(livePhase()).toBe('ready');
    const stages = f.rows(c.batches).filter(row => row.run_id === runId && row.phase === 'stage');
    expect(stages.length).toBeGreaterThan(1);
    const projectionRows = f.calls.flatMap(call => {
      const { payload } = call.input as { payload?: { runId?: string; rowCount?: number } };
      return call.name === STAGE && payload?.runId === runId ? [payload.rowCount!] : [];
    });
    expect(projectionRows).toHaveLength(stages.length);
    expect(projectionRows.every(rows => rows > 0 && rows <= CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT)).toBe(true);
    expect(projectionRows.reduce((sum, rows) => sum + rows, 0)).toBeGreaterThan(CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT);
    expect(f.rows(n.receipts).filter(row => row.run_id === runId).every(row => Number(row.row_count) <= 256)).toBe(true);
    expect(f.state(runId)).toMatchObject({ state: 'preparing', phase: 'pending', candidate_count: 12 });
    expect(f.occupancy(nativeResource, jan3)).toMatchObject({ currentConflict: false, pendingConflict: true });
    const before = f.snapshot(), frontier = f.rows(n.continuationHeads), current = f.rows(c.current), witnesses = f.rows(a.witnesses), receipts = f.rows(n.receipts);
    let late = 0;
    f.refusePublish(() => {
      late++;
      expect(f.f.db.inTransaction).toBe(true);
      expect(f.state(runId)).toMatchObject({ state: 'published', phase: 'current' });
      expect(f.rows(n.continuationHeads)).toEqual([expect.objectContaining({ run_id: runId, revision: lookahead.continuation.headRevision + 1 })]);
      expect(f.rows(n.receipts)).toContainEqual(expect.objectContaining({ run_id: runId, phase: 'publish' }));
    });
    await expect(lookahead.run(1)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN', outcome: 'not-committed' });
    expect(late).toBe(1); expect(f.snapshot()).toEqual(before);
    expect(f.rows(n.continuationHeads)).toEqual(frontier); expect(f.rows(c.current)).toEqual(current);
    expect(f.rows(a.witnesses)).toEqual(witnesses); expect(f.rows(n.receipts)).toEqual(receipts);
    expect(livePhase()).toBe('ready');

    expect(await lookahead.run()).toMatchObject({ state: 'published', cleanupPending: false });
    const attempts = f.calls.filter(call => call.name === PUBLISH && (call.input as { payload?: { runId?: string } }).payload?.runId === runId);
    const key = (call: typeof attempts[number]) => (call.input as { logicalKey: string }).logicalKey;
    expect(attempts).toHaveLength(2); expect(key(attempts[1]!)).toBe(key(attempts[0]!));
    expect(f.rows(n.receipts).filter(row => row.run_id === runId && row.phase === 'publish')).toEqual([expect.objectContaining({ logical_key: key(attempts[0]!) })]);
    expect(f.rows(n.continuationHeads)).toEqual([expect.objectContaining({ run_id: runId, revision: lookahead.continuation.headRevision + 1 })]);
    expect(f.rows(a.witnesses)).toEqual(witnesses);
    expect(f.child(id)).toMatchObject({ childRevision: 2, booking: { interval: { startAt: slot(jan1, 14) } } });
    expect(f.occupancy(nativeResource, jan3)).toMatchObject({ currentConflict: true, pendingConflict: false });
    expect(f.f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 90_000);

test('025 cannot advance an old exception epoch after staging but the exact receipt and retirement remain available', async () => {
  const f = fixture();
  try {
    const first = f.identity(jan1), second = f.identity(jan2), resource = f.f.resources[0]!;
    await f.move('begin-with-real-exception', first, 1, jan1, 14);
    const stale = f.horizon('stale-after-exception', jan3, jan5);
    expect(stale.snapshot.exceptionRevision).toBe(1);
    expect(await stale.run(2)).toMatchObject({ state: 'pending', commands: 2 });
    const stagedState = f.state(stale.window.runId)!;
    const stagedVersions = f.rows(n.versions).filter(row => row.run_id === stale.window.runId);
    const stagedWitnesses = f.rows(a.witnesses);
    expect(stagedState).toMatchObject({ state: 'preparing', candidate_count: 2 });
    expect(stagedVersions).toHaveLength(2);
    expect(stagedWitnesses).toEqual([expect.objectContaining({ id: stale.window.runId, exception_revision: 1 })]);
    expect(f.rows(n.claims).filter(row => row.run_id === stale.window.runId)).toHaveLength(4);
    expect(f.occupancy(resource, jan3)).toMatchObject({ currentConflict: false, pendingConflict: true });

    await f.cancel('alter-exception-during-stage', second, 1);
    expect(f.child(second).status).toBe('cancelled');
    const beforeStale = f.snapshot(), retained = f.rows(n.continuationHeads);
    f.replay(BEGIN, stale.window.runId); f.replay(STAGE, stale.window.runId);
    await expect(stale.run(1)).rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
    expect(f.snapshot()).toEqual(beforeStale); expect(f.state(stale.window.runId)).toEqual(stagedState);

    expect(await f.retire(stale.window.runId)).toMatchObject({ state: 'aborted', cleanupPending: false });
    expect(f.rows(n.claims)).toEqual([]); expect(f.rows(n.cellBuilders)).toEqual([]);
    expect(f.rows(c.heads).filter(row => row.native_run_id === stale.window.runId)).toEqual([]);
    expect(f.rows(n.versions).filter(row => row.run_id === stale.window.runId)).toEqual(stagedVersions);
    expect(f.rows(a.witnesses)).toEqual(stagedWitnesses);
    expect(f.rows(n.continuationHeads)).toEqual(retained);
    expect(f.occupancy(resource, jan3)).toEqual({ currentConflict: false, pendingConflict: false, reconciliationNeeded: false });
    const fresh = f.horizon('retry-same-window-new-epoch', jan3, jan5);
    expect(fresh.snapshot.exceptionRevision).toBe(2);
    expect(fresh.continuation.headRevision).toBe(stale.continuation.headRevision);
    expect(await fresh.run()).toMatchObject({ state: 'published', cleanupPending: false });
    expect(f.child(first)).toMatchObject({ status: 'confirmed', booking: { interval: { startAt: slot(jan1, 14) } } });
    expect(f.child(second).status).toBe('cancelled');
    expect(f.f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 60_000);

test('a scheduled Calendar slice retires only its stale or expired original run and reconciles publication without fresh authority', async () => {
  const subject = fixture();
  try {
    const first = subject.identity(jan1), second = subject.identity(jan2);
    await subject.move('horizon-slice-first-exception', first, 1, jan1, 14);
    const stale = subject.horizon('horizon-slice-staled', jan3, jan4);
    expect(await stale.run(2)).toMatchObject({ state: 'pending' });
    expect(subject.rows(n.claims)).toHaveLength(2);
    await subject.cancel('horizon-slice-second-exception', second, 1);
    const originalHead = subject.rows(n.continuationHeads);
    expect(await subject.runJob(stale.job)).toEqual({ state: 'needs-review', reason: 'stale' });
    expect(subject.state(stale.window.runId)).toMatchObject({ state: 'aborted' });
    expect(subject.rows(n.claims)).toEqual([]);
    expect(subject.rows(n.continuationHeads)).toEqual(originalHead);

    const expired = subject.horizon('horizon-slice-expired', jan3, jan4);
    expect(await expired.run(2)).toMatchObject({ state: 'pending' });
    const beforeWrongDeadline = subject.snapshot(), wrongDeadline = expired.job.expiresAtMs - 1;
    await expect(subject.runJob({ ...expired.job, expiresAtMs: wrongDeadline }, { now: wrongDeadline, forbidSource: true }))
      .rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
    expect(subject.snapshot()).toEqual(beforeWrongDeadline);
    expect(await subject.runJob(expired.job, { now: expired.job.expiresAtMs, forbidSource: true })).toEqual({ state: 'needs-review', reason: 'expired' });
    expect(subject.state(expired.window.runId)).toMatchObject({ state: 'aborted' });
    expect(subject.rows(n.claims)).toEqual([]);
    expect(subject.rows(n.continuationHeads)).toEqual(originalHead);

    const fresh = subject.horizon('horizon-slice-current', jan3, jan4);
    const beforeForeign = subject.snapshot();
    await expect(subject.runJob(fresh.job, { authority: { owner: { ...subject.owner.owner, owner_id: 'synthetic-foreign-owner' },
      signal: subject.owner.signal, assertCurrent() {}, assertFresh() {},
    } })).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    expect(subject.snapshot()).toEqual(beforeForeign);
    expect(await subject.runJob(fresh.job)).toEqual({ state: 'published' });
    const published = subject.snapshot();
    expect(await subject.runJob(fresh.job, { now: fresh.job.expiresAtMs, forbidSource: true })).toEqual({ state: 'published' });
    expect(subject.snapshot()).toEqual(published);
    expect(subject.child(first)).toMatchObject({ booking: { interval: { startAt: slot(jan1, 14) } } });
    expect(subject.child(second).status).toBe('cancelled');
    expect(subject.rows(n.receipts).filter(row => row.run_id === fresh.window.runId && row.phase === 'publish')).toHaveLength(1);
    expect(subject.f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { subject.close(); }
}, 60_000);

test('native Jobs starts real Torrent slices that extend one signed 025 series and publish exactly once', async () => {
  const [{ memorySourceJobsFixture, untilMemoryJobs }, { createTrustedJobSource }, { jobSourceId, jobSourcePrincipal }, horizonJobs] =
    await Promise.all([import('../jobs/test-support/memory-source-fixture'), import('../jobs/source-authority'),
      import('../jobs/source-model'), import('./series-horizon-jobs')]);
  const subject = fixture({ resources: 8, count: 30 });
  let scheduling: Awaited<ReturnType<typeof memorySourceJobsFixture>> | undefined;
  try {
    const moved = subject.identity(jan1);
    await subject.move('jobs-native-retained-exception', moved, 1, jan1, 14);
    const planned = subject.horizon('jobs-native-retained-run', jan3, '2030-01-23'), work = planned.job;
    let execute: Parameters<typeof horizonJobs.registerCalendarSeriesHorizonWorkflow>[1] | undefined;
    const memory = scheduling = await memorySourceJobsFixture({ tenancy: 'multi', nativeWriter: true, definition: horizonJobs.CALENDAR_SERIES_HORIZON_JOB,
      registerWorkflow(registry) {
        horizonJobs.registerCalendarSeriesHorizonWorkflow(registry, context => {
          if (!execute) throw new Error('Synthetic Calendar worker is not installed.');
          return execute(context);
        });
      },
    });
    const scope = subject.owner.scope, record = subject.owner.owner, policyVersion = subject.f.snapshot.policyGeneration;
    const identity = { domain: 'calendar.series-horizon', databaseId: record.id, ownerId: record.owner_id, rootHash: record.root_hash, scopeId: record.scope_id };
    const pin = memory.bridge.pinRegistered(memory.bridge.system({ principal: jobSourcePrincipal(jobSourceId(identity)),
      scope, reason: 'Synthetic Jobs to signed Calendar qualification' }), horizonJobs.CALENDAR_SERIES_HORIZON_WORKFLOW, work, 1);
    const source = horizonJobs.calendarSeriesHorizonSourceContract(record, policyVersion, pin);
    const verify = () => {
      subject.owner.assertCurrent();
      expect(memory.stats()).toMatchObject({ activeLeases: 0, backendLeases: 0 });
    };
    const jobs = memory.service.forSource(createTrustedJobSource({ ...source, scope, definition: horizonJobs.CALENDAR_SERIES_HORIZON_JOB,
      signal: subject.owner.signal, assertOwnerCurrent: verify, async confirmOwnerCurrent() { verify(); },
      assertEligible: verify, async confirmEligible() { verify(); } }));
    execute = context => horizonJobs.executeCalendarSeriesHorizonJob({ source, jobs, inspect: (id, selected) => memory.workflows.getInstance(id, selected),
      now: memory.now, assertCurrent: verify, assertFresh: verify, run: (input, authority) => subject.runJob(input, { authority }),
    }, context);
    memory.advance(work.dueAtMs - memory.now());
    const registration = await jobs.registration.activate({ expectedRevision: 0, idempotencyKey: 'synthetic-native-horizon-policy', pinInput: work });
    await horizonJobs.scheduleCalendarSeriesHorizon(jobs, registration, work);
    const outcomes: CalendarSeriesHorizonJobResult[] = [];
    for (let slice = 0; slice < 8; slice++) {
      await memory.tick();
      const instance = () => memory.torrentDb.list('workflow_instances').find(row => typeof row.input === 'string' && JSON.parse(row.input).slice === slice);
      await untilMemoryJobs(() => ['completed', 'failed', 'cancelled'].includes(String(instance()?.status)), 20_000);
      expect(instance()!.status).toBe('completed');
      outcomes.push(JSON.parse(String(instance()!.output)) as CalendarSeriesHorizonJobResult);
      if (outcomes.at(-1)?.state !== 'advanced') break;
    }
    expect(outcomes[0]).toEqual({ state: 'advanced', runId: work.window.runId, slice: 0 });
    expect(outcomes.at(-1)).toEqual({ state: 'published', runId: work.window.runId, slice: outcomes.length - 1 });
    expect(memory.rows(scope, 'job_schedules')).toHaveLength(outcomes.length);
    expect(subject.rows(n.receipts).filter(row => row.run_id === work.window.runId && row.phase === 'publish')).toHaveLength(1);
    expect(subject.rows(n.continuationHeads)).toEqual([expect.objectContaining({ run_id: work.window.runId, revision: planned.continuation.headRevision + 1 })]);
    expect(subject.rows(n.claims)).toEqual([]);
    expect(subject.child(moved)).toMatchObject({ booking: { interval: { startAt: slot(jan1, 14) } } });
  } finally { try { await scheduling?.close(); } finally { subject.close(); } }
}, 90_000);

for (const scenario of ['unstarted', 'staged', 'published'] as const) {
  test('027 serializes audited stop against the original ' + scenario + ' horizon', async () => {
    const [{ calendarSeriesHorizonCutoffRealm: realm }, { calendarSeriesHorizonEnrollmentRealm: old },
      { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES: tables }, { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES: enrollment },
      { calendarSeriesHorizonEnrollmentRunId }, { calendarSeriesHorizonSourceIdentity }, { jobSourceId }, transport, control] = await Promise.all([
      import('./series-horizon-cutoff-realm'), import('./series-horizon-enrollment-realm'), import('./realm-series-horizon-cutoff-migration'),
      import('./realm-series-horizon-enrollment-migration'), import('./series-horizon-enrollment-store'), import('./series-horizon-job-input'),
      import('../jobs/source-model'), import('./series-native-transport'), import('./series-horizon-cutoff'),
    ]);
    expect(old.fingerprint).toBe('sha256:e632b812ae4ddf70ee303846eceaccb13e925b611212bcea876fc359dff3ccd4');
    expect(realm.migrationChecksums.slice(0, -1)).toEqual([...old.migrationChecksums]);
    const today = Date.now(), dayAfter = (n: number) => new Date(today + n * 86_400_000).toISOString().slice(0, 10);
    const f = fixture({ realm, start: dayAfter(1) + 'T10:00:00.000', until: dayAfter(3), count: 30,
      ...(scenario === 'staged' ? { resources: 8 } : {}) });
    let logs: ReturnType<typeof f.logging> | undefined;
    try {
      const owner = f.owner.owner, seriesId = f.f.snapshot.seriesId, actor = f.f.actor, child = f.identity(dayAfter(1));
      await f.move('027-moved', child, 1, dayAfter(1), 14);
      const due = f.rows(enrollment.due)[0]!;
      const runId = calendarSeriesHorizonEnrollmentRunId(owner,
        { seriesId, headId: String(due.head_id), headRevision: Number(due.head_revision) });
      const work = f.horizon(runId, dayAfter(3), dayAfter(17));
      const packet = f.f.transport.sealHorizonControl(owner, transport.CALENDAR_SERIES_HORIZON_ENROLL_COMMAND,
        cloneDatabaseSerializableValue({ input: work.job,
          registration: { id: jobSourceId(calendarSeriesHorizonSourceIdentity(owner)), state: 'active',
            generation: 1, revision: 1, policyHash: 'd'.repeat(64) } }));
      const execOptions = (requestId: string) => ({ requestId, guard: f.owner.assertCurrent });
      const name = control.CALENDAR_SERIES_HORIZON_STOP_COMMAND, queryName = control.CALENDAR_SERIES_HORIZON_STOP_RECEIPT_QUERY;
      const receiptInput = { actor, expectedOwnerId: owner.owner_id, requestId: 'stop-current-horizon' };
      if (scenario === 'unstarted') {
        const absent = f.snapshot();
        expect(() => f.command(name, cloneDatabaseSerializableValue({ ...receiptInput, seriesId, runId,
          expectedEnrollmentRevision: 1, expectedRunRevision: null }), execOptions('unenrolled-horizon')))
          .toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
        expect(f.snapshot()).toEqual(absent);
      }
      f.command(transport.CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, cloneDatabaseSerializableValue(packet.envelope), execOptions(packet.transportKey));
      if (scenario === 'staged') {
        expect(await work.run(2)).toMatchObject({ state: 'pending', commands: 2 });
        expect(f.rows(n.claims).some(row => row.run_id === runId)).toBe(true);
      }
      if (scenario === 'published') expect(await work.run()).toMatchObject({ state: 'published', cleanupPending: false });
      const input = { ...receiptInput, seriesId, runId, expectedEnrollmentRevision: 1, expectedRunRevision: f.state(runId)?.revision ?? null };
      const audit = logs = f.logging();
      const stop = (value = input, transportId = 'owner-stop-actual') => audit.source.run(audit.attribution,
        () => f.command(name, cloneDatabaseSerializableValue(value), execOptions(transportId)));
      const read = () => f.query(queryName, cloneDatabaseSerializableValue(receiptInput));
      const events = () => audit.source.control({}).rows.map(row => row.event);
      const before = f.snapshot();
      if (scenario === 'published') {
        expect(() => stop()).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
        expect(read()).toBeNull(); expect(f.snapshot()).toEqual(before); expect(events()).toHaveLength(0);
        return;
      }
      expect(() => stop({ ...input, expectedEnrollmentRevision: 2 }, 'wrong-enrollment')).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
      expect(() => stop({ ...input, actor: { ...actor, manageAll: false } }, 'not-manager')).toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
      expect(() => stop({ ...input, requestId: '027-moved' }, 'reuse-child-key')).toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
      expect(f.snapshot()).toEqual(before);
      if (scenario === 'staged') {
        f.beforeCommit(command => {
          if (command === name) throw new DatabaseError('DATABASE_AUTHORITY_CHANGED', 'Synthetic stop COMMIT refused.', { outcome: 'not-committed' });
        });
        expect(() => stop()).toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
        f.beforeCommit();
        expect(read()).toBeNull(); expect(f.snapshot()).toEqual(before); expect(events()).toHaveLength(0);
        audit.fill();
        const full = f.snapshot();
        expect(() => stop()).toThrow(expect.objectContaining({ code: 'DATABASE_BACKPRESSURE', outcome: 'not-committed' }));
        expect(read()).toBeNull(); expect(f.snapshot()).toEqual(full);
        expect(events().map(event => event.id)).toEqual(['synthetic-audit-pressure']);
        audit.source.control({ acknowledge: ['synthetic-audit-pressure'] });
      }
      const accepted = stop();
      expect(accepted).toEqual({ receiptId: expect.any(String), acceptedAtMs: expect.any(Number),
        runId, seriesId, state: 'stop-requested', runRevision: input.expectedRunRevision, enrollmentRevision: 1 });
      expect(read()).toEqual(accepted);
      expect(stop(input, 'same-human-key-new-transport')).toEqual(accepted);
      expect(() => stop({ ...input, expectedEnrollmentRevision: 2 }, 'different-human-intent')).toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
      expect(f.rows(tables.stops)).toEqual([expect.objectContaining({ id: runId, receipt_id: (accepted as { receiptId: string }).receiptId })]);
      expect(f.rows(tables.requests)).toHaveLength(1); expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({ action: 'calendar.series.horizon.stop-requested', target: { type: 'calendar.series', id: seriesId },
        actor: { kind: 'user', id: actor.userId, sessionId: 'synthetic-stop-session' }, outcome: 'succeeded', evidence: 'server-confirmed' });
      const afterStop = f.snapshot();
      if (scenario === 'unstarted') {
        await expect(f.move(receiptInput.requestId, child, 2, dayAfter(1), 15)).rejects.toMatchObject({ code: 'CALENDAR_INTENT_CONFLICT' });
        const lookalike = f.horizon('unretained-replacement-key', dayAfter(3), dayAfter(17));
        await expect(lookalike.run(1)).rejects.toMatchObject({ code: 'CALENDAR_NOT_READY' });
      }
      const callCount = f.calls.length;
      await expect(work.run(1)).rejects.toMatchObject({ code: 'CALENDAR_POLICY_STALE' });
      expect(f.calls.slice(callCount).map(call => call.name)).toEqual([scenario === 'staged' ? STAGE : BEGIN]);
      expect(f.snapshot()).toEqual(afterStop);
      if (scenario === 'staged') {
        const source = captureCalendarSeriesCompilationSource(work.snapshot, limits);
        for (const op of ['calendar.series.run.seal', PUBLISH] as const) {
          const forbidden = f.f.transport.sealSource(source, op, 'stopped-' + op, cloneDatabaseSerializableValue({ runId,
            expectedRevision: Number(input.expectedRunRevision), ...(op === PUBLISH ? {} : { limit: 128 }) }));
          expect(() => f.command(op, cloneDatabaseSerializableValue(forbidden.envelope), execOptions(forbidden.transportKey)))
            .toThrow(expect.objectContaining({ code: 'CALENDAR_POLICY_STALE' }));
        }
        expect(f.snapshot()).toEqual(afterStop);
        f.replay(BEGIN, runId); f.replay(STAGE, runId);
        expect(await f.retire(runId)).toMatchObject({ state: 'aborted', cleanupPending: false });
        expect(f.rows(n.claims).some(row => row.run_id === runId)).toBe(false);
        expect(read()).toEqual(accepted);
      } else expect(f.state(runId)).toBeNull();
      expect(f.child(child)).toMatchObject({ booking: { interval: { startAt: slot(dayAfter(1), 14) } } });
      expect(f.f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { try { logs?.source.close(); } finally { f.close(); } }
  }, 90_000);
}

for (const mode of ['026-restart', '027-stop-running', '027-stop-during-create', '028-unattended-stop',
  '029-attest-late-create', '029-attest-running', '030-redrive-late-create'] as const) test(mode + ' reconciles the original signed Jobs and Torrent horizon', async () => {
  const [{ memorySourceJobsFixture, untilMemoryJobs }, { calendarSeriesHorizonEnrollmentRealm }, { createCalendarSeriesHorizonIntegration },
    { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES: tables }, control, horizon] = await Promise.all([
    import('../jobs/test-support/memory-source-fixture'), import('./series-horizon-enrollment-realm'), import('./series-horizon-integration'),
    import('./realm-series-horizon-enrollment-migration'), import('./series-native-transport'), import('./series-horizon-jobs'),
  ]);
  const useCutoff = mode !== '026-restart', redrive = mode === '030-redrive-late-create',
    certify = redrive || mode === '029-attest-late-create' || mode === '029-attest-running',
    unattended = certify || mode === '028-unattended-stop',
    duringCreate = redrive || mode === '028-unattended-stop' || mode === '027-stop-during-create' || mode === '029-attest-late-create',
    { calendarSeriesHorizonCutoffRealm } = await import('./series-horizon-cutoff-realm'),
    { calendarSeriesHorizonRecoveryRealm } = await import('./series-horizon-recovery-realm'),
    { calendarSeriesHorizonSettlementRealm } = await import('./series-horizon-settlement-realm');
  const realm = redrive ? (await import('./series-horizon-redrive-realm')).calendarSeriesHorizonRedriveRealm
    : certify ? calendarSeriesHorizonSettlementRealm : unattended ? calendarSeriesHorizonRecoveryRealm
    : useCutoff ? calendarSeriesHorizonCutoffRealm : calendarSeriesHorizonEnrollmentRealm;
  const today = Date.now(), days = (n: number) => new Date(today + n * 86_400_000).toISOString().slice(0, 10);
  const subject = fixture({ realm, start: days(1) + 'T10:00:00.000', until: days(3), resources: 8, count: 30 });
  const execution = Promise.withResolvers<void>(), insideCreate = Promise.withResolvers<void>(), continueCreate = Promise.withResolvers<void>();
  let intake: Promise<unknown> | undefined;
  let scheduling: Awaited<ReturnType<typeof memorySourceJobsFixture>> | undefined;
  try {
    const record = subject.owner.owner, scope = subject.owner.scope, signal = subject.owner.signal;
    const { CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY: read, CALENDAR_SERIES_HORIZON_ENROLL_COMMAND: enroll,
      CALENDAR_SERIES_HORIZON_DISPATCH_COMMAND: settle, CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND: settleRecovery,
      CALENDAR_SERIES_HORIZON_STOP_RECOVERY_QUERY: readRecovery, CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_COMMAND: certifyStop,
      CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_QUERY: readSettlement } = control;
    const before = subject.identity(days(1));
    await subject.move('026-retained-exception', before, 1, days(1), 14);
    expect(subject.rows(tables.due)).toEqual([expect.objectContaining({ state: 'open', id: subject.f.snapshot.seriesId })]);
    const owner: CalendarIntegrationOwner = {
      owner: record, scope, signal, assertCurrent: subject.owner.assertCurrent,
      async verify(opts) { opts?.assertCurrent?.(); subject.owner.assertCurrent(); },
      async read() { throw new Error('No observation query expected in the horizon fixture.'); },
      async command() { throw new Error('No observation mutation expected in the horizon fixture.'); },
    };
    let refuseMapping = false;
    const mutate = async <T>(name: typeof enroll | typeof settle | typeof settleRecovery | typeof certifyStop, input: unknown, opts: CalendarSeriesHorizonEnrollmentOptions) => {
      opts.assertCurrent();
      if (name === settle && refuseMapping) { refuseMapping = false; throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN'); }
      const packet = subject.f.transport.sealHorizonControl(record, name, cloneDatabaseSerializableValue(input));
      return subject.command(name, cloneDatabaseSerializableValue(packet.envelope),
        { requestId: packet.transportKey, guard: opts.assertCurrent, finalCommitGuard: () => subject.f.transport.assertPacketCurrent(packet) }) as T;
    };
    const store: CalendarSeriesHorizonEnrollmentStore = {
      owner: record, signal, assertCurrent: owner.assertCurrent,
      async read<T>(request: unknown, opts: CalendarSeriesHorizonEnrollmentOptions) {
        opts.assertCurrent(); return subject.query(read, cloneDatabaseSerializableValue({ owner: record, request })) as T;
      },
      enroll: (input, opts) => mutate(enroll, input, opts),
      settleDispatch: (input, opts) => mutate(settle, input, opts),
      ...(unattended ? { stopRecovery: {
        async read<T>(request: unknown, opts: CalendarSeriesHorizonEnrollmentOptions) {
          opts.assertCurrent(); return subject.query(readRecovery, cloneDatabaseSerializableValue({ owner: record, request })) as T;
        },
        settle: <T>(input: unknown, opts: CalendarSeriesHorizonEnrollmentOptions) => mutate<T>(settleRecovery, input, opts),
      } } : {}),
      ...(certify ? { stopSettlement: {
        async read(request, opts) {
          opts.assertCurrent();
          return subject.query(readSettlement, cloneDatabaseSerializableValue({ owner: record, request })) as
            Awaited<ReturnType<NonNullable<CalendarSeriesHorizonEnrollmentStore['stopSettlement']>['read']>>;
        },
        certify: (input, opts) => mutate(certifyStop, input, opts),
      } satisfies NonNullable<CalendarSeriesHorizonEnrollmentStore['stopSettlement']> } : {}),
    };
    let execute: Parameters<typeof horizon.registerCalendarSeriesHorizonWorkflow>[1] | undefined, replacementAccepted = false;
    const memory = scheduling = await memorySourceJobsFixture({ tenancy: 'multi', nativeWriter: true, definition: horizon.CALENDAR_SERIES_HORIZON_JOB,
      registerWorkflow(registry) { horizon.registerCalendarSeriesHorizonWorkflow(registry, context => execute!(context)); },
      async beforeWrite(operation) {
        if (operation.name === 'jobs.source.schedule.create') expect(subject.rows(tables.intents)).toHaveLength(replacementAccepted ? 2 : 1);
        if (operation.name === 'jobs.source.schedule.create' && duringCreate) { insideCreate.resolve(); await continueCreate.promise; }
      },
    });
    memory.advance(Date.now() - memory.now());
    let coordinatorTime: number | undefined;
    const integration = createCalendarSeriesHorizonIntegration({ signal, jobs: { forSource: cap => memory.service.forSource(cap) }, workflows: memory.workflows,
      policyGeneration: subject.f.snapshot.policyGeneration, policy: { leadMs: 7 * 86_400_000, windowDays: 14, ttlMs: 600_000, retryMs: 1000 },
      ...(useCutoff ? { cutoffs: true as const } : {}),
      ...(unattended ? { unattendedStops: true as const, now: () => coordinatorTime ?? Date.now() } : {}),
      ...(certify ? { attestPhysicalStops: true as const } : {}),
      ...(redrive ? { redrive: true as const } : {}),
      runtime: () => ({ forSeriesHorizonEnrollment: () => store,
        forSeriesOwner: (_owner, attempt) => subject.makeOwner(attempt),
        async readSeriesForwardSource(_owner, window, opts) {
          opts.assertCurrent();
          return subject.query(CALENDAR_SERIES_FORWARD_SOURCE_QUERY, calendarSeriesForwardSourceProjectionInput(record,
            subject.f.snapshot.policyGeneration, window, realm.fingerprint)) as unknown as CalendarSeriesForwardPublishedSourceSnapshot;
        },
        runSeriesHorizonSlice: (_owner, input, authority) => subject.runJob(input, { authority }),
      }),
    });
    const mint = () => integration.lane.bind(owner, { signal, assertCurrent: owner.assertCurrent, assertFresh: owner.assertCurrent });
    let lane = mint();
    execute = async context => { await execution.promise; return lane.execute(context); };
    const review = (runId?: string, seriesId = subject.f.snapshot.seriesId) => integration.lane.inspect(owner,
      { seriesId, ...(runId === undefined ? {} : { runId }) }, { signal, assertCurrent: owner.assertCurrent, async confirmCurrent() {} });
    const stopRun = (work: CalendarSeriesHorizonJobInput) => subject.command('calendar.series.horizon.stop',
      cloneDatabaseSerializableValue({ actor: subject.f.actor, expectedOwnerId: record.owner_id, requestId: 'runtime-stop',
        seriesId: work.seriesId, runId: work.window.runId, expectedEnrollmentRevision: 1, expectedRunRevision: null }),
      { requestId: 'managed-stop-transport', guard: owner.assertCurrent });
    const reconcile = (work: CalendarSeriesHorizonJobInput) => integration.lane.recover!(owner, { seriesId: work.seriesId, runId: work.window.runId },
      { signal, assertCurrent: owner.assertCurrent, async confirmCurrent() {} });
    expect(await review()).toMatchObject({ selection: 'current-frontier', frontier: { state: 'open', runId: null },
      enrollment: null, materialization: null, jobs: [] });
    const snapshot = subject.snapshot();
    subject.beforeCommit(name => {
      if (name !== enroll) return;
      expect(subject.rows(tables.intents)).toHaveLength(1);
      throw new DatabaseError('DATABASE_AUTHORITY_CHANGED', 'Synthetic enrollment commit refused.', { outcome: 'not-committed' });
    });
    await expect(lane.run(signal)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    expect(subject.snapshot()).toEqual(snapshot);
    expect(memory.rows(scope, 'job_schedules')).toEqual([]);
    subject.beforeCommit();

    if (duringCreate) {
      intake = lane.run(signal); void intake.catch(() => {});
      await Promise.race([insideCreate.promise, intake.then(() => { throw new Error('Original Jobs create did not enter the test barrier.'); })]);
      const work = JSON.parse(String(subject.rows(tables.intents)[0]!.input_json)) as CalendarSeriesHorizonJobInput;
      expect(stopRun(work)).toMatchObject({ state: 'stop-requested' });
      expect(memory.rows(scope, 'job_schedules')).toEqual([]);
      continueCreate.resolve();
      expect(await intake).toMatchObject({ scheduled: 0 });
      expect(memory.rows(scope, 'job_schedules')).toHaveLength(1);
      if (unattended) {
        const state = () => subject.query(readRecovery, cloneDatabaseSerializableValue({ owner: record, request: { kind: 'item', runId: work.window.runId } }));
        expect(state()).toMatchObject({ state: 'pending', attempts: 0, calendar: 'unobserved', jobs: 'unobserved' });
        await memory.restartService(); lane = mint();
        const recovered: string[] = [];
        const turn = () => lane.recoverDue!(signal, async (runId, task) => { recovered.push(runId); await task(signal); });
        await turn();
        expect(recovered).toEqual([work.window.runId]);
        expect(memory.rows(scope, 'job_schedules')[0]).toMatchObject({ control: 'cancelled' });
        if (certify) {
          const selection = { seriesId: work.seriesId, runId: work.window.runId };
          const controls = { signal, assertCurrent: owner.assertCurrent };
          const certificate = await store.stopSettlement!.read(selection, controls);
          expect(certificate).toMatchObject({
            calendar: 'not-started', physicalSettlement: 'settled', retry: 'not-approved',
            counts: { createMissing: 31, cancelledNoStart: 1, cancelledSettled: 0 },
          });
          expect(state()).toMatchObject({ state: 'review', attempts: 1, nextAtMs: null });
          await turn(); expect(recovered).toHaveLength(1);
          expect(await reconcile(work)).toMatchObject({ calendar: 'not-started', jobs: { physicalSettlement: 'settled', cancelled: 1 } });
          if (redrive) {
            const { CALENDAR_SERIES_HORIZON_REDRIVE_COMMAND: command, CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_QUERY: getReceipt }
              = await import('./series-horizon-redrive-store');
            const source = await store.read<CalendarSeriesHorizonEnrollment>({ kind: 'redrive-intent', runId: work.window.runId }, controls);
            const intent = { seriesId: work.seriesId, previousRunId: work.window.runId,
              expectedEnrollmentRevision: source.revision, certificateDigest: certificate!.certificateDigest };
            await expect(integration.prepareRedrive!(owner, { ...intent, certificateDigest: 'a'.repeat(64) }, controls))
              .rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
            const plan = await integration.prepareRedrive!(owner, intent, controls);
            const body = { actor: subject.f.actor, expectedOwnerId: record.owner_id, requestId: 'manager-redrive', intent, ...plan };
            const audit = subject.logging(), events = () => audit.source.control({}).rows.map(row => row.event);
            const write = (x: typeof body, key: string) => audit.source.run(audit.attribution,
              () => subject.command(command, cloneDatabaseSerializableValue(x), { requestId: key, guard: owner.assertCurrent }));
            const beforeRedrive = subject.snapshot();
            subject.beforeCommit(name => {
              if (name === command) throw new DatabaseError('DATABASE_AUTHORITY_CHANGED', 'Synthetic redrive commit refused.', { outcome: 'not-committed' });
            });
            expect(() => write(body, 'managed-redrive-forbidden')).toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
            expect(subject.snapshot()).toEqual(beforeRedrive);
            expect(events()).toEqual([]);
            subject.beforeCommit();
            const accepted = write(body, 'managed-redrive-transport');
            const newRun = plan.plannedInput.window.runId;
            expect(accepted).toMatchObject({ ordinal: 2, previousRunId: work.window.runId, replacementRunId: newRun, state: 'accepted-for-dispatch' });
            const retainedSource = () => [tables.due, tables.intents, tables.dispatch, '_calendar_series_horizon_redrive_requests',
              '_calendar_series_horizon_redrive_activations'].map(subject.rows);
            const afterRedrive = retainedSource(), afterRedriveSeq = subject.snapshot().seq;
            expect(write(body, 'managed-redrive-lost-ack')).toEqual(accepted);
            expect(() => write({ ...body, requestId: 'not-the-same-request' }, 'managed-redrive-new-human-key'))
              .toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
            expect(retainedSource()).toEqual(afterRedrive);
            expect(subject.snapshot().seq).toBe(afterRedriveSeq);
            expect(events()).toEqual([expect.objectContaining({ action: 'calendar.series.horizon.redrive-accepted',
              actor: expect.objectContaining({ id: subject.f.actor.userId }), outcome: 'succeeded', evidence: 'server-confirmed',
              target: { type: 'calendar.series', id: work.seriesId } })]);
            expect(JSON.stringify(events())).not.toContain('registration');
            // This fixture has one private outbox slot. Acknowledge the
            // observed manager event before exercising native publication.
            audit.source.control({ acknowledge: [events()[0]!.id] });
            expect(subject.query(getReceipt, cloneDatabaseSerializableValue({ actor: subject.f.actor, expectedOwnerId: record.owner_id, requestId: body.requestId })))
              .toEqual(accepted);
            expect(await review()).toMatchObject({ frontier: { state: 'enrolled', runId: newRun }, enrollment: { state: 'pending' } });
            expect(await review(work.window.runId)).toMatchObject({ enrollment: { cutoff: { receiptId: certificate!.receiptId } } });
            expect(memory.rows(scope, 'job_schedules')).toHaveLength(1);
            replacementAccepted = true;
            execution.resolve();
            expect(await lane.run(signal)).toMatchObject({ scheduled: 1 });
            memory.advance(plan.plannedInput.dueAtMs - memory.now());
            for (let slice = 0; slice < 8; slice++) {
              await memory.tick();
              const instance = () => memory.torrentDb.list('workflow_instances').find(row => typeof row.input === 'string'
                && JSON.parse(row.input).slice === slice && JSON.parse(row.input).window.runId === newRun);
              await untilMemoryJobs(() => ['completed', 'failed', 'cancelled'].includes(String(instance()?.status)), 20_000);
              expect(instance()!.status).toBe('completed');
              const result = JSON.parse(String(instance()!.output)) as CalendarSeriesHorizonJobResult;
              if (result.state !== 'advanced') { expect(result.state).toBe('published'); break; }
            }
            expect(subject.state(newRun)).toMatchObject({ state: 'published', phase: 'current' });
            expect(subject.state(work.window.runId)).toBeNull();
            expect(subject.rows(n.receipts).filter(row => row.run_id === newRun && row.phase === 'publish')).toHaveLength(1);
            expect(events()).toEqual([expect.objectContaining({ action: 'calendar.series.materialization.published',
              actor: expect.objectContaining({ kind: 'system' }), outcome: 'succeeded', evidence: 'server-confirmed' })]);
            expect(subject.rows(n.claims)).toEqual([]);
            expect(subject.child(before)).toMatchObject({ booking: { interval: { startAt: slot(days(1), 14) } } });
            expect(subject.f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
          } else {
            expect(memory.commands.filter(op => op.name === 'jobs.source.schedule.create')).toHaveLength(1);
            expect(subject.state(work.window.runId)).toBeNull();
          }
          return;
        }
        expect(state()).toMatchObject({ state: 'pending', attempts: 1, calendar: 'not-started', jobs: 'observed', physicalSettlement: 'unverified' });
        await turn();
        expect(recovered).toHaveLength(1);
        coordinatorTime = work.expiresAtMs + 60_000;
        await turn();
        expect(recovered).toEqual([work.window.runId, work.window.runId]);
        expect(state()).toMatchObject({ state: 'review', attempts: 2, nextAtMs: null, physicalSettlement: 'unverified', retry: 'not-approved' });
      } else expect(await reconcile(work)).toMatchObject({
        calendar: 'not-started', retry: 'not-approved', jobs: { observed: 1, cancelled: 1, started: 0 },
      });
      await lane.run(signal);
      expect(memory.commands.filter(op => op.name === 'jobs.source.schedule.create')).toHaveLength(1);
      expect(subject.state(work.window.runId)).toBeNull();
      return;
    }

    refuseMapping = true;
    await expect(lane.run(signal)).rejects.toMatchObject({ code: 'CALENDAR_OUTCOME_UNKNOWN' });
    const retained = subject.rows(tables.intents)[0]!, work = JSON.parse(String(retained.input_json)) as CalendarSeriesHorizonJobInput;
    const originalSchedule = memory.rows(scope, 'job_schedules')[0]!;
    expect(subject.rows(tables.dispatch)).toEqual([expect.objectContaining({ state: 'pending', id: work.window.runId })]);
    expect(subject.state(work.window.runId)).toBeNull();
    memory.advance(work.dueAtMs - memory.now());
    await memory.restartService();
    lane = mint();
    let hydrations = 0;
    memory.service.bindNativeSourceHydrator(async (_scope, admission, dispatchSignal) => {
      const result = await lane.hydrate(admission, dispatchSignal);
      hydrations++; return result;
    });
    const beforeReview = subject.snapshot(), beforeReviewCommands = memory.commands.length;
    expect(await review()).toMatchObject({ snapshot: 'separate-calendar-jobs-torrent-observations',
      frontier: { state: 'enrolled', runId: work.window.runId }, enrollment: { state: 'pending', runId: work.window.runId },
      materialization: { state: 'not-observed', cleanupPending: null },
      jobs: [{ slice: 0, createAccepted: true, scheduleId: originalSchedule.id }] });
    expect(await review(work.window.runId, 'different-series')).toBeNull();
    expect(await review('different-run')).toBeNull();
    expect(subject.snapshot()).toEqual(beforeReview);
    expect(memory.commands).toHaveLength(beforeReviewCommands);
    expect(hydrations).toBe(0);

    for (let slice = 0; slice < 8; slice++) {
      await memory.tick();
      const instance = () => memory.torrentDb.list('workflow_instances').find(row => typeof row.input === 'string' && JSON.parse(row.input).slice === slice);
      if (slice === 0) {
        await untilMemoryJobs(() => instance()?.status === 'running', 20_000);
        const running = await review();
        expect(running).toMatchObject({ materialization: { state: 'not-observed' },
          jobs: [{ createAccepted: true, instanceId: instance()!.instance_id, workflowStatus: 'running' }, { slice: 1, createAccepted: false }] });
        expect(running!.jobs[0]).not.toHaveProperty('workerOutcome');
        if (useCutoff) {
          expect(stopRun(work)).toMatchObject({ state: 'stop-requested' });
          expect(await reconcile(work)).toMatchObject({ retry: 'not-approved', jobs: {
            observed: 1, cancelled: 1, started: 1, logicalUnsettled: 1, physicalSettlement: 'unverified',
          } });
          if (certify) expect(await store.stopSettlement!.read({ seriesId: work.seriesId, runId: work.window.runId },
            { signal, assertCurrent: owner.assertCurrent })).toBeNull();
          expect(instance()!.status).toBe('running');
        }
        execution.resolve();
      }
      await untilMemoryJobs(() => ['completed', 'failed', 'cancelled'].includes(String(instance()?.status)), 20_000);
      expect(instance()!.status).toBe('completed');
      const result = JSON.parse(String(instance()!.output)) as CalendarSeriesHorizonJobResult;
      if (useCutoff) {
        expect(result).toMatchObject({ state: 'needs-review', reason: 'operator-stop' });
        expect(await review(work.window.runId)).toMatchObject({ enrollment: { state: 'review', reviewCode: 'operator-stop', cutoff: { receiptId: expect.any(String) } } });
        expect(await reconcile(work)).toMatchObject({ calendar: 'not-started', retry: 'not-approved', jobs: {
          observed: 1, cancelled: 1, started: 1, physicalSettlement: certify ? 'settled' : 'unverified',
        } });
        if (certify) expect(await store.stopSettlement!.read({ seriesId: work.seriesId, runId: work.window.runId },
          { signal, assertCurrent: owner.assertCurrent })).toMatchObject({ counts: { createMissing: 31, cancelledNoStart: 0, cancelledSettled: 1 } });
        expect(await reconcile(work)).toMatchObject({ calendar: 'not-started', retry: 'not-approved', jobs: { observed: 1, cancelled: 1, started: 1 } });
        expect(subject.state(work.window.runId)).toBeNull(); expect(subject.rows(n.claims)).toEqual([]);
        expect(memory.commands.filter(op => op.name === 'jobs.source.schedule.create')).toHaveLength(1);
        expect(memory.commands.filter(op => op.name === 'jobs.source.schedule.change')).toHaveLength(1);
        return;
      }
      if (slice === 0) expect(result.state).toBe('advanced');
      if (result.state !== 'advanced') { expect(result.state).toBe('published'); break; }
    }
    expect(hydrations).toBe(1);
    expect(subject.rows(n.receipts).filter(row => row.run_id === work.window.runId && row.phase === 'publish')).toHaveLength(1);
    expect(subject.rows(tables.intents)).toEqual([retained]);
    expect(memory.commands.filter(op => op.name === 'jobs.source.register')).toHaveLength(1);
    await lane.run(signal);
    expect(subject.rows(tables.dispatch)).toEqual([expect.objectContaining({ state: 'scheduled', schedule_id: originalSchedule.id })]);
    expect(await store.read<CalendarSeriesHorizonEnrollment>({ kind: 'intent', runId: work.window.runId }, { signal, assertCurrent: owner.assertCurrent }))
      .toMatchObject({ input: work, state: 'scheduled' });
    const published = await review(work.window.runId);
    expect(published).toMatchObject({ selection: 'exact-run', enrollment: { state: 'scheduled', runId: work.window.runId },
      materialization: { state: 'published', cleanupPending: false } });
    expect(published!.jobs[0]).toMatchObject({ slice: 0, createAccepted: true, workflowStatus: 'completed', workerOutcome: { state: 'advanced' } });
    expect(published!.jobs.at(-2)).toMatchObject({ createAccepted: true, workflowStatus: 'completed', workerOutcome: { state: 'published' } });
    expect(published!.jobs.at(-1)).toEqual({ slice: published!.jobs.length - 1, createAccepted: false });
    expect(JSON.stringify(published)).not.toMatch(/sourcePublicationId|registration|progressDigest|policyHash|booking/);
    expect(subject.rows(n.claims)).toEqual([]);
    expect(subject.child(before)).toMatchObject({ booking: { interval: { startAt: slot(days(1), 14) } } });
    expect(subject.f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    const { calendarSeriesHorizonCutoffRealm: successor } = await import('./series-horizon-cutoff-realm');
    const readOldSource = () => ({
      schema: subject.f.db.query('SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY name').all(),
      applied: subject.f.db.query('SELECT * FROM _migrations ORDER BY version').all(),
      rows: [tables.due, tables.intents, tables.dispatch, n.continuationHeads, n.receipts, c.heads].map(subject.rows),
      sequence: subject.snapshot().seq,
    });
    const unchanged = readOldSource();
    const migrator = new Migrator({ dbPath: ':memory:', database: subject.f.db, createBackups: false, log() {},
      migrations: successor.migrations, migrationTableStages: successor.migrationTableStages });
    try {
      expect(() => migrator.run('027')).toThrow();
      expect(subject.f.db.query("SELECT 1 FROM _migrations WHERE version='027'").get()).toBeNull();
      expect(subject.f.db.query("SELECT 1 FROM sqlite_schema WHERE name GLOB '_calendar_series_cutoff_*'").get()).toBeNull();
      expect(migrator.status().find(row => row.version === '027')).toMatchObject({ applied: false, lastStatus: 'failed' });
      expect(readOldSource()).toEqual(unchanged);
    } finally { migrator.dispose(); }
  } finally { execution.resolve(); continueCreate.resolve(); await intake?.catch(() => undefined); try { await scheduling?.close(); } finally { subject.close(); } }
}, 90_000);
