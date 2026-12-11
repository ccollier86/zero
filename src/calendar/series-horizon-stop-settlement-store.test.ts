/** Signed realm and ledger checks, synthetic SQLite MEMORY only. */
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import { runDatabaseRealmCommand, type DatabaseRealm } from '../databases/database-realm';
import { jobOccurrenceId } from '../jobs/model';
import { jobSourceId, jobSourceScheduleId } from '../jobs/source-model';
import { Migrator } from '../migrations/migrator';
import { readCalendarRejection } from './error';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_RECOVERY_TABLES as recovery } from './realm-series-horizon-recovery-migration';
import { CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES as t, migrateCalendarSeriesHorizonSettlement } from './realm-series-horizon-settlement-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { captureCalendarSeriesCompilationSource, compileCalendarSeriesBatch, continueCalendarSeriesCompilationWindow,
  restoreCalendarSeriesCompilationCursor } from './series-compilation';
import { calendarSeriesForwardSourceProjectionInput } from './series-forward-source-projection';
import { CALENDAR_SERIES_HORIZON_STOP_COMMAND, type CalendarSeriesHorizonStopReceipt } from './series-horizon-cutoff';
import { calendarSeriesHorizonEnrollmentRunId, type CalendarSeriesHorizonDueCandidate, type CalendarSeriesHorizonPage } from './series-horizon-enrollment-store';
import { CALENDAR_SERIES_HORIZON_MAX_SLICES, calendarSeriesHorizonCreateKey, calendarSeriesHorizonSourceIdentity,
  calendarSeriesHorizonPublishedWindow, normalizeCalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { calendarSeriesHorizonRecoveryRealm as old } from './series-horizon-recovery-realm';
import { calendarSeriesHorizonSettlementRealm as realm } from './series-horizon-settlement-realm';
import { calendarSeriesHorizonStopCancelKey, type CalendarSeriesHorizonStopSettlement,
  type CalendarSeriesHorizonStopSettlementEvidence, type CalendarSeriesHorizonStopSliceFact } from './series-horizon-stop-settlement-store';
import { CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY,
  CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND, CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_COMMAND as certCommand,
  CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_QUERY as certQuery } from './series-native-transport';
import type { CalendarSeriesForwardPublishedSourceSnapshot } from './series-native-source';
import { advanceCalendarSeriesProjection, createCalendarSeriesProjection, inspectCalendarSeriesProjection } from './series-projection';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';
import { calendarHash } from './validation';

function install(database: Database, selected: DatabaseRealm) {
  const migrator = new Migrator({ database, dbPath: ':memory:', createBackups: false, log() {}, migrations: selected.migrations,
    migrationTableStages: selected.migrationTableStages });
  try { return migrator.run(selected.version.padStart(3, '0')); } finally { migrator.dispose(); }
}
function fixture(selected: DatabaseRealm = realm, resources = 1) {
  return seriesMaterializationWriterFixture({ count: 3, resources, windowUntil: '2030-01-02' }, { realm: selected, install(database) { install(database, selected); } });
}
function prepare(f: ReturnType<typeof fixture>) {
  f.begin();
  let cursor = f.projection, complete = false;
  for (let step = 0; step < 16; step++) {
    const next = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT).step;
    cursor = next.cursor;
    if (next.progress.checkpoint.phase === 'complete') { f.prepare(); f.publish(); f.cleanup(); complete = true; break; }
  }
  if (!complete) throw new Error('Synthetic recurring publication did not complete');
  const owner = f.ownerRecord;
  const page = f.query(CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, {
    owner, request: { kind: 'due', throughMs: f.beginPayload.windowUntilMs, limit: 1 },
  }) as unknown as CalendarSeriesHorizonPage<CalendarSeriesHorizonDueCandidate>;
  const { seriesId, sourcePublicationId, nominalUntil, windowUntilMs, ...frontier } = page.items[0]!;
  const runId = calendarSeriesHorizonEnrollmentRunId(owner, { seriesId, ...frontier }), now = Date.now();
  const input = normalizeCalendarSeriesHorizonJobInput({ kind: 'calendar-series-horizon-v1', seriesId, createdAtMs: now, dueAtMs: now, expiresAtMs: now + 60_000,
    slice: 0, frontier, window: { runId, sourcePublicationId, nominalFrom: nominalUntil, nominalUntil: '2030-01-03', windowFromMs: windowUntilMs,
      windowUntilMs: windowUntilMs + 86_400_000 } });
  const source = calendarSeriesHorizonSourceIdentity(owner), registration = { id: jobSourceId(source), generation: 3, revision: 5, state: 'active', policyHash: calendarHash('synthetic-policy') };
  const command = (name: string, input: unknown) => {
    try {
      const result = runDatabaseRealmCommand(f.realm, f.reactive, name, cloneDatabaseSerializableValue(input), f.transport.writerPolicy as never);
      return (result as unknown as { value: unknown }).value;
    } catch (error) { throw readCalendarRejection(error) ?? error; }
  };
  const signed = (name: typeof CALENDAR_SERIES_HORIZON_ENROLL_COMMAND | typeof CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND | typeof certCommand, payload: unknown) =>
    command(name, f.transport.sealHorizonControl(owner, name, cloneDatabaseSerializableValue(payload)).envelope);
  signed(CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, { input, registration });
  const stop = (expectedRunRevision: number | null = null) => command(CALENDAR_SERIES_HORIZON_STOP_COMMAND,
    { actor: f.actor, expectedOwnerId: owner.owner_id, requestId: 'synthetic-stop', seriesId, runId, expectedEnrollmentRevision: 1,
      expectedRunRevision }) as CalendarSeriesHorizonStopReceipt;
  const query = (request = { seriesId, runId }, selectedOwner = owner) => {
    try { return f.query(certQuery, { owner: selectedOwner, request }) as unknown as CalendarSeriesHorizonStopSettlement | null; }
    catch (error) { throw readCalendarRejection(error) ?? error; }
  };
  const evidence = (receiptId: string, calendar: CalendarSeriesHorizonStopSettlementEvidence['calendar'] = 'not-started'): CalendarSeriesHorizonStopSettlementEvidence => {
    const slices = Array.from({ length: CALENDAR_SERIES_HORIZON_MAX_SLICES }, (_, slice): CalendarSeriesHorizonStopSliceFact => {
      const createKey = calendarSeriesHorizonCreateKey({ ...input, slice }), scheduleId = jobSourceScheduleId(source, createKey);
      const cancelled = { slice, createKey, scheduleId, cancelKey: calendarSeriesHorizonStopCancelKey(receiptId, runId, slice),
        occurrenceId: jobOccurrenceId(scheduleId, 1, input.dueAtMs) };
      if (slice === 0) return { kind: 'cancelled-settled', ...cancelled, instanceId: '00000000-0000-4000-8000-000000000001' };
      if (slice === 1) return { kind: 'cancelled-no-start', ...cancelled };
      return { slice, kind: 'create-missing', createKey };
    });
    return { seriesId, runId, receiptId, calendar, slices };
  };
  return { owner, source, input, stop, query, signed, command, evidence };
}

test('029 refuses populated 028 and requires its exact marker without modifying prior ledger or schema', () => {
  expect(realm.migrationChecksums.slice(0, -1)).toEqual([...old.migrationChecksums]);
  expect(realm.migrationTableStages?.slice(0, -1)).toEqual([...(old.migrationTableStages ?? [])]);
  const empty = new Database(':memory:');
  try {
    expect(install(empty, old)).toContain('028');
    const schema = () => empty.query('SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY name').all();
    const before = schema(), names = new Set(before.map(row => (row as { name: string }).name));
    expect(install(empty, realm)).toEqual(['029']);
    expect(schema().filter(row => names.has((row as { name: string }).name))).toEqual(before);
    expect(empty.query(`SELECT id,version FROM ${t.state}`).all()).toEqual([{ id: 'application', version: 29 }]);
  } finally { empty.close(); }
  const wrong = new Database(':memory:');
  try {
    expect(() => migrateCalendarSeriesHorizonSettlement(wrong)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    wrong.run(`CREATE TABLE ${recovery.state}(id TEXT PRIMARY KEY, version INTEGER NOT NULL)`);
    wrong.run(`INSERT INTO ${recovery.state} VALUES('application',28),('unexpected',28)`);
    expect(() => migrateCalendarSeriesHorizonSettlement(wrong)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    expect(wrong.query('SELECT name FROM main.sqlite_schema WHERE name=?').get(t.state)).toBeNull();
  } finally { wrong.close(); }
  const f = fixture(old);
  try {
    prepare(f).stop();
    const history = () => ({ schema: f.db.query('SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY name').all(),
      versions: f.db.query('SELECT version,checksum FROM _migrations ORDER BY version').all(), sequence: f.reactive.currentSeq,
      stop: [cutoff.requests, cutoff.stops, recovery.queue].map(name => f.db.query(`SELECT * FROM ${name}`).all()) });
    const before = history();
    expect(() => install(f.db, realm)).toThrow();
    expect(history()).toEqual(before);
  } finally { f.close(); }
}, 30_000);

test('029 only accepts a signed closed attestation for the exact stopped run and replays its original receipt', () => {
  const f = fixture();
  try {
    const { owner, input, stop, query, evidence, signed, command } = prepare(f), { seriesId, window: { runId } } = input;
    const assertEmpty = () => { expect(f.db.query(`SELECT count(*) AS n FROM ${t.certificates}`).get()).toEqual({ n: 0 }); };
    expect(query()).toBeNull();
    expect(() => signed(certCommand, evidence('f'.repeat(64)))).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    const { receiptId, acceptedAtMs } = stop(), proof = evidence(receiptId);
    expect(() => command(certCommand, proof)).toThrow();
    expect(() => signed(certCommand, { ...proof, receiptId: 'f'.repeat(64) })).toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(() => signed(certCommand, { ...proof, slices: proof.slices.slice(1) })).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
    expect(() => signed(certCommand, { ...proof, slices: [...proof.slices, { ...proof.slices[0]! }] })).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
    expect(() => signed(certCommand, { ...proof, slices: [...proof.slices].reverse() })).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
    expect(() => signed(certCommand, { ...proof, slices: [{ ...proof.slices[0]!, handlerInput: {} }, ...proof.slices.slice(1)] }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
    expect(() => signed(certCommand, { ...proof, slices: [proof.slices[0]!, {
      ...proof.slices[1]!, kind: 'cancelled-settled', instanceId: '00000000-0000-4000-8000-000000000001',
    }, ...proof.slices.slice(2)] })).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
    expect(() => signed(certCommand, { ...proof, slices: [{ ...proof.slices[0]!, occurrenceId: 'occ_' + 'f'.repeat(64) }, ...proof.slices.slice(1)] }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(() => signed(certCommand, { ...proof, slices: [{ ...proof.slices[0]!, scheduleId: 'job_' + 'f'.repeat(64) }, ...proof.slices.slice(1)] }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(() => signed(certCommand, { ...proof, slices: [{ ...proof.slices[0]!, createKey: 'f'.repeat(64) }, ...proof.slices.slice(1)] }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(() => signed(certCommand, { ...proof, slices: [{ ...proof.slices[0]!, cancelKey: 'f'.repeat(64) }, ...proof.slices.slice(1)] }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(() => signed(certCommand, { ...proof, calendar: 'aborted' })).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
    assertEmpty();

    const accepted = signed(certCommand, proof) as CalendarSeriesHorizonStopSettlement;
    expect(accepted).toEqual({ seriesId, runId, receiptId, calendar: 'not-started', certificateDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      acceptedAtMs: expect.any(Number), counts: { createMissing: 30, cancelledNoStart: 1, cancelledSettled: 1 }, physicalSettlement: 'settled', retry: 'not-approved' });
    expect(query()).toEqual(accepted);
    expect(query({ seriesId: 'unrelated-series', runId })).toBeNull();
    expect(query({ seriesId, runId }, { ...owner, root_hash: 'f'.repeat(64) })).toBeNull();
    expect(() => query({ seriesId, runId }, { ...owner, owner_id: 'wrong-owner' })).toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
    const rows = f.db.query(`SELECT * FROM ${t.certificates}`).all();
    expect(rows).toHaveLength(1);
    expect(() => f.db.run(`UPDATE ${t.certificates} SET certificate_digest=? WHERE id=?`, ['f'.repeat(64), runId])).toThrow(/immutable/);
    expect(() => f.db.run(`DELETE FROM ${t.certificates} WHERE id=?`, [runId])).toThrow(/immutable/);
    expect(() => f.db.run(`INSERT OR REPLACE INTO ${t.certificates} SELECT * FROM ${t.certificates} WHERE id=?`, [runId])).toThrow(/exact retained cutoff/);
    expect(() => f.db.run(`INSERT OR REPLACE INTO ${t.state} VALUES ('application',29)`)).toThrow(/immutable/);
    expect(JSON.stringify(rows)).not.toContain('00000000-0000-4000-8000-000000000001');
    expect(JSON.stringify(rows)).not.toContain('verificationKey');
    expect(JSON.stringify(rows)).not.toContain('windowFromMs');
    signed(CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND, { runId, receiptId, expectedRevision: 1, calendar: 'not-started', jobs: 'observed', nextAtMs: acceptedAtMs + 1 });
    const seq = f.reactive.currentSeq;
    expect(signed(certCommand, proof)).toEqual(accepted);
    expect(f.reactive.currentSeq).toBe(seq);
    expect(() => signed(certCommand, { ...proof, slices: [{ ...proof.slices[0]!, instanceId: '00000000-0000-4000-8000-000000000002' }, ...proof.slices.slice(1)] }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(f.db.query(`SELECT * FROM ${t.certificates}`).all()).toEqual(rows);
    expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 30_000);

test('029 refuses an active run or aborted hidden work, and only records exact local cleanup', () => {
  const f = fixture(realm, 2);
  try {
    const { owner, input, stop, query, evidence, signed } = prepare(f), { seriesId, window } = input, { runId } = window;
    const readerInput = calendarSeriesForwardSourceProjectionInput(owner, f.snapshot.policyGeneration,
      calendarSeriesHorizonPublishedWindow(input), realm.fingerprint);
    const observed = f.query('calendar.series.run', readerInput) as unknown as CalendarSeriesForwardPublishedSourceSnapshot;
    const source = captureCalendarSeriesCompilationSource(observed.snapshot, { maxResources: 16, maxParticipants: 100 }), previous = observed.continuation;
    const oldRange = (previous.checkpoint as { range: { from: string; until: string } }).range;
    const restored = restoreCalendarSeriesCompilationCursor(source, oldRange, previous.checkpoint, previous.progressDigest);
    const batch = compileCalendarSeriesBatch(source, continueCalendarSeriesCompilationWindow(source, restored, { from: window.nominalFrom, until: window.nominalUntil }));
    let cursor = createCalendarSeriesProjection(source, batch.contribution, batch.evidence.batchDigest, { runId });
    f.execute(f.transport.sealSource(source, 'calendar.series.run.begin', 'horizon-begin', cloneDatabaseSerializableValue({
      ...window, kind: 'horizon', initialProgressDigest: previous.progressDigest,
      initialProjectionCheckpoint: inspectCalendarSeriesProjection(cursor).checkpoint,
    })));
    for (let steps = 0; steps < 16; steps++) {
      const next = advanceCalendarSeriesProjection(cursor, { rowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT });
      cursor = next.cursor;
      f.execute(f.transport.sealProjection(source, cursor, next.stepDigest));
      if (next.progress.checkpoint.phase === 'complete') break;
    }
    const current = () => f.db.query<{ revision: number; state: string }, [string]>(`SELECT revision,state FROM ${native.runState} WHERE id=?`).get(runId)!;
    const local = () => f.query('calendar.series.run', { scopeId: owner.scope_id, ownerId: owner.owner_id, seriesId, runId });
    const { receiptId } = stop(current().revision), proof = evidence(receiptId, 'aborted');
    expect(() => signed(certCommand, proof)).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
    expect(() => signed(certCommand, { ...proof, calendar: 'not-started' })).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
    expect(query()).toBeNull();
    const original = f.db.query<{ source_binding_json: string }, [string]>(`SELECT source_binding_json FROM ${native.runs} WHERE id=?`).get(runId)!;
    const retire = (key: string, limit: number) => f.execute(f.transport.sealRetirement(JSON.parse(original.source_binding_json), key,
      { runId, expectedRevision: current().revision, limit }));
    retire('horizon-abort-bounded', 1);
    expect(local()).toMatchObject({ status: 'known', state: { state: 'aborted' }, cleanupPending: true });
    expect(() => signed(certCommand, proof)).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
    expect(query()).toBeNull();
    retire('horizon-abort-cleanup', 128);
    expect(local()).toMatchObject({ status: 'known', state: { state: 'aborted' }, cleanupPending: false });
    expect(signed(certCommand, proof)).toMatchObject({ runId, receiptId, calendar: 'aborted', physicalSettlement: 'settled', retry: 'not-approved' });
    expect(signed(certCommand, proof)).toEqual(query());
    expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 30_000);
