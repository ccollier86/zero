/** Actual native private realm MEMORY reads after canonical publication. No
 * physical actor, durable Jobs installation or UTC coverage qualification. */
import { expect, spyOn, test } from 'bun:test';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession } from '../databases/database-read-query-capability';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import { runDatabaseRealmQuery } from '../databases/database-realm';
import { Migrator } from '../migrations/migrator';
import { captureCalendarSeriesCompilationSource, compileCalendarSeriesBatch, continueCalendarSeriesCompilationWindow,
  restoreCalendarSeriesCompilationCursor } from './series-compilation';
import { CALENDAR_SERIES_FORWARD_APPEND_TABLES as forward } from './realm-series-forward-append-migration';
import { calendarSeriesChildrenRealm } from './series-children-realm';
import { calendarSeriesForwardAppendRealm as forwardRealm } from './series-forward-append-realm';
import { CALENDAR_SERIES_FORWARD_SOURCE_QUERY, calendarSeriesForwardSourceProjectionInput } from './series-forward-source-projection';
import { createCalendarSeriesForwardPublishedSourceReader, createCalendarSeriesPublishedSourceReader,
  type CalendarSeriesForwardPublishedFrontier, type CalendarSeriesPublishedWindow } from './series-native-source';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { calendarJson } from './validation';
import { CalendarError, readCalendarRejection, type CalendarErrorCode } from './error';
import { seriesMaterializationWriterFixture as fixture } from './test-support/series-materialization-writer-fixture';

function publish(f: ReturnType<typeof fixture>, rowLimit?: number) {
  f.begin(); let cursor = f.projection;
  for (let step = 0; ; step++) {
    if (step > 1000) throw new Error('Synthetic projection budget exceeded');
    const next = f.stage(cursor, rowLimit); cursor = next.step.cursor;
    if (next.step.progress.checkpoint.phase === 'complete') break;
  }
  f.prepare(); f.publish(); f.cleanup();
}
function rejects(read: () => unknown, code: CalendarErrorCode) {
  try { read(); throw new Error('Expected native snapshot refusal'); }
  catch (error) { expect(error).toBeInstanceOf(CalendarError); expect((error as CalendarError).code).toBe(code); }
}

test('published source resumes original COUNT through one native head read after human preparation expires, without extending the native job deadline', () => {
  const f = fixture({ count: 20 }); let clock: ReturnType<typeof spyOn<typeof Date, 'now'>> | undefined;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Temporal');
  try {
    publish(f);
    const later = f.snapshot.preparationExpiresAtMs + 1000, nativeWindow: CalendarSeriesPublishedWindow = {
      runId: 'next-native-run', seriesId: f.snapshot.seriesId, sourcePublicationId: f.beginPayload.sourcePublicationId,
      createdAtMs: later, expiresAtMs: later + 60_000,
    };
    clock = spyOn(Date, 'now').mockReturnValue(later); const stop = new AbortController(); let checks = 0;
    const reader = createCalendarSeriesPublishedSourceReader({ owner: f.ownerRecord, policyGeneration: f.snapshot.policyGeneration, signal: stop.signal,
      assertOwnerCurrent(owner) { expect(calendarJson(owner)).toBe(calendarJson(f.ownerRecord)); },
      assertSeriesAuthorityCurrent(policy) { expect(policy).toBe(f.snapshot.policyGeneration); },
      assertWindowCurrent(window) { checks++; expect(window).toEqual(nativeWindow); },
    }, nativeWindow);
    const before = f.db.serialize();
    Object.defineProperty(globalThis, 'Temporal', { configurable: true, get() { throw new Error('PRIVATE_ENGINE_NOT_LOADED'); } });
    const result = withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => reader(context));
    if (descriptor) Object.defineProperty(globalThis, 'Temporal', descriptor); else Reflect.deleteProperty(globalThis, 'Temporal');
    expect(result.snapshot.preparationId).toBe(nativeWindow.runId);
    expect(result.snapshot.preparationExpiresAtMs).toBe(nativeWindow.expiresAtMs);
    expect(result.snapshot.basePublicationId).toBe(nativeWindow.sourcePublicationId);
    expect(result.snapshot.generationId).toBe(f.snapshot.generationId); expect(result.snapshot.grant).toEqual(f.snapshot.grant);
    expect(checks).toBe(2); expect(f.db.serialize()).toEqual(before);
    const source = captureCalendarSeriesCompilationSource(result.snapshot, { maxResources: 16, maxParticipants: 100 });
    const checkpoint = result.continuation.checkpoint as { range: { from: string; until: string } };
    const restored = restoreCalendarSeriesCompilationCursor(source, checkpoint.range, checkpoint, result.continuation.progressDigest);
    const next = compileCalendarSeriesBatch(source, continueCalendarSeriesCompilationWindow(source, restored, { from: '2030-01-04', until: '2030-01-07' }));
    expect(next.evidence.candidates).toHaveLength(3); expect(next.evidence.progress.checkpoint.rruleCount).toBe(6);
    expect(next.evidence.progress.continuation?.previousDigest).toBe(result.continuation.progressDigest);
    clock.mockReturnValue(later + 1000);
    expect(withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => reader(context)).snapshot.preparationExpiresAtMs).toBe(nativeWindow.expiresAtMs);
    expect(f.db.query('SELECT count(*) AS n FROM _calendar_series_receipts').get()).toEqual({ n: 1 });
    clock.mockReturnValue(nativeWindow.expiresAtMs);
    rejects(() => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => reader(context)), 'CALENDAR_NOT_READY');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'Temporal', descriptor); else Reflect.deleteProperty(globalThis, 'Temporal');
    clock?.mockRestore(); f.close();
  }
}, 30_000);

test('a retained native window cannot read an unpublished source, foreign publication or a retired durable-window authority', () => {
  const f = fixture({ count: 20 });
  try {
    const now = Date.now(), window: CalendarSeriesPublishedWindow = { runId: 'next-native-run', seriesId: f.snapshot.seriesId,
      sourcePublicationId: f.beginPayload.sourcePublicationId, createdAtMs: now, expiresAtMs: now + 60_000 };
    let permitted = true;
    const dependencies = { owner: f.ownerRecord, policyGeneration: f.snapshot.policyGeneration, signal: new AbortController().signal,
      assertOwnerCurrent(owner: typeof f.ownerRecord) { if (calendarJson(owner) !== calendarJson(f.ownerRecord)) throw new CalendarError('CALENDAR_STATE_INVALID'); },
      assertSeriesAuthorityCurrent(policy: string) { if (policy !== f.snapshot.policyGeneration) throw new CalendarError('CALENDAR_FORBIDDEN'); },
      assertWindowCurrent() { if (!permitted) throw new CalendarError('CALENDAR_FORBIDDEN'); } };
    const reader = createCalendarSeriesPublishedSourceReader(dependencies, window);
    const read = (selected = reader) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => selected(context));
    rejects(() => read(), 'CALENDAR_NOT_READY'); publish(f); expect(read().continuation.progressDigest).toHaveLength(64);
    rejects(() => read(createCalendarSeriesPublishedSourceReader(dependencies, { ...window, sourcePublicationId: 'foreign-publication' })), 'CALENDAR_NOT_READY');
    permitted = false; const before = f.db.serialize(); rejects(() => read(), 'CALENDAR_FORBIDDEN'); expect(f.db.serialize()).toEqual(before);
  } finally { f.close(); }
}, 30_000);

test('a legacy publication cannot use the protected reader or supply its 025 marker through TEMP lookalikes', () => {
  const f = fixture({ count: 20 });
  try {
    publish(f);
    const now = Date.now(), window: CalendarSeriesPublishedWindow = { runId: 'protected-forward-run', seriesId: f.snapshot.seriesId,
      sourcePublicationId: f.beginPayload.sourcePublicationId, createdAtMs: now, expiresAtMs: now + 60_000 };
    const dependencies = { owner: f.ownerRecord, policyGeneration: f.snapshot.policyGeneration, signal: new AbortController().signal,
      assertOwnerCurrent() {}, assertSeriesAuthorityCurrent() {}, assertWindowCurrent() {} };
    const legacy = createCalendarSeriesPublishedSourceReader(dependencies, window);
    const protectedReader = createCalendarSeriesForwardPublishedSourceReader(dependencies, window);
    const read = <T>(reader: (context: Parameters<typeof legacy>[0]) => T) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), reader);
    expect(read(legacy).snapshot.exceptionRevision).toBe(0);
    rejects(() => read(protectedReader), 'CALENDAR_NOT_READY');
    f.db.run(`CREATE TEMP TABLE ${forward.state}(id TEXT PRIMARY KEY,version INTEGER)`);
    f.db.run(`CREATE TEMP TABLE ${forward.witnesses}(id TEXT PRIMARY KEY)`);
    f.db.run(`INSERT INTO temp.${forward.state} VALUES('application',25)`);
    const before = f.db.serialize();
    rejects(() => read(protectedReader), 'CALENDAR_NOT_READY');
    expect(f.db.serialize()).toEqual(before);
    f.db.run(`CREATE TABLE main.${forward.state}(id TEXT PRIMARY KEY,version INTEGER)`);
    f.db.run(`CREATE TABLE main.${forward.witnesses}(id TEXT PRIMARY KEY)`);
    f.db.run(`INSERT INTO main.${forward.state} VALUES('application',25)`);
    const lookalike = f.db.serialize();
    rejects(() => read(protectedReader), 'CALENDAR_NOT_READY');
    expect(read(legacy).snapshot.exceptionRevision).toBe(0);
    expect(f.db.serialize()).toEqual(lookalike);
  } finally { f.close(); }
}, 30_000);

test('the fixed 025 reader detaches the actual view and continuation frontier without Temporal or a write', () => {
  const f = fixture({ count: 20 }, { realm: forwardRealm, install(db) {
    const migrator = new Migrator({ database: db, dbPath: ':memory:', createBackups: false, log() {},
      migrations: forwardRealm.migrations, migrationTableStages: forwardRealm.migrationTableStages });
    try { expect(migrator.run('025')).toEqual(['022', '023', '024', '025']); } finally { migrator.dispose(); }
  } });
  const temporal = Object.getOwnPropertyDescriptor(globalThis, 'Temporal');
  try {
    publish(f, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT);
    const now = Date.now(), window: CalendarSeriesPublishedWindow = { runId: 'protected-forward-run', seriesId: f.snapshot.seriesId,
      sourcePublicationId: f.beginPayload.sourcePublicationId, createdAtMs: now, expiresAtMs: now + 60_000 };
    const exact = f.db.query<Omit<CalendarSeriesForwardPublishedFrontier, 'nominalUntil' | 'windowUntilMs'>, [string]>(`SELECT
      p.current_view_id AS viewId,v.publication_id AS viewPublicationId,v.revision AS viewRevision,
      p.pointer_revision AS pointerRevision,p.content_revision AS contentRevision,p.exception_revision AS exceptionRevision
      FROM _calendar_series_child_view_current p JOIN _calendar_series_child_views v ON v.id=p.current_view_id WHERE p.id=?`).get(window.seriesId);
    if (!exact) throw new Error('Synthetic selected frontier was not published');
    let checks = 0;
    const reader = createCalendarSeriesForwardPublishedSourceReader({ owner: f.ownerRecord, policyGeneration: f.snapshot.policyGeneration,
      signal: new AbortController().signal, assertOwnerCurrent() {}, assertSeriesAuthorityCurrent() {},
      assertWindowCurrent(admitted) { expect(admitted).toEqual(window); checks++; } }, window);
    const before = f.db.serialize();
    Object.defineProperty(globalThis, 'Temporal', { configurable: true, get() { throw new Error('protected readonly source must not load Temporal'); } });
    const result = withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), reader);
    expect(result.frontier).toEqual({ ...exact, nominalUntil: f.beginPayload.nominalUntil, windowUntilMs: f.beginPayload.windowUntilMs });
    expect(result.snapshot.exceptionRevision).toBe(result.frontier.exceptionRevision);
    expect(result.continuation.runId).toBe(f.runId);
    expect(result.snapshot.preparationId).toBe(window.runId);
    expect(result.snapshot.preparationExpiresAtMs).toBe(window.expiresAtMs);
    expect(Object.isFrozen(result.frontier)).toBe(true); expect(Object.isFrozen(result.continuation.checkpoint)).toBe(true);
    // The private tagged branch reuses the historical registered name. There
    // is no new actor query capability and no change to accepted owner tuples.
    expect(forwardRealm.fingerprint).toBe('sha256:73e8db600b9cf4a8651eee61a5f870bd3159d2f189b317004c131a1e9b566bec');
    const projectedInput = calendarSeriesForwardSourceProjectionInput(f.ownerRecord, f.snapshot.policyGeneration, window, forwardRealm.fingerprint);
    const runActorQuery = (input: Parameters<typeof runDatabaseRealmQuery>[3]) => {
      try { return withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => runDatabaseRealmQuery(forwardRealm, context,
        CALENDAR_SERIES_FORWARD_SOURCE_QUERY, input)); }
      catch (error) { throw readCalendarRejection(error) ?? error; }
    };
    expect(runActorQuery(projectedInput)).toEqual(cloneDatabaseSerializableValue(result));
    expect(runActorQuery({ scopeId: f.ownerRecord.scope_id, ownerId: f.ownerRecord.owner_id, seriesId: window.seriesId, runId: f.runId }))
      .toMatchObject({ status: 'known' });
    rejects(() => runActorQuery({ ...projectedInput, legacy: true }), 'CALENDAR_INPUT_INVALID');
    rejects(() => runActorQuery({ ...projectedInput, owner: { ...projectedInput.owner,
      realm_fingerprint: calendarSeriesChildrenRealm.fingerprint } }), 'CALENDAR_FORBIDDEN');
    rejects(() => runActorQuery({ ...projectedInput, window: { ...projectedInput.window, createdAtMs: 1, expiresAtMs: 2 } }), 'CALENDAR_NOT_READY');
    expect(checks).toBe(2); expect(f.db.serialize()).toEqual(before);
  } finally {
    if (temporal) Object.defineProperty(globalThis, 'Temporal', temporal); else Reflect.deleteProperty(globalThis, 'Temporal');
    f.close();
  }
}, 30_000);

test('an exact 025 marker cannot promote a retained 022 source grant into successor horizon authority', () => {
  const f = fixture({ count: 20 }, { realm: calendarSeriesChildrenRealm, install(db) {
    const migrator = new Migrator({ database: db, dbPath: ':memory:', createBackups: false, log() {},
      migrations: calendarSeriesChildrenRealm.migrations, migrationTableStages: calendarSeriesChildrenRealm.migrationTableStages });
    try { expect(migrator.run('022')).toEqual(['022']); } finally { migrator.dispose(); }
  } });
  try {
    publish(f, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT);
    const migrator = new Migrator({ database: f.db, dbPath: ':memory:', createBackups: false, log() {},
      migrations: forwardRealm.migrations, migrationTableStages: forwardRealm.migrationTableStages });
    try { expect(migrator.run('025')).toEqual(['023', '024', '025']); } finally { migrator.dispose(); }
    const now = Date.now(), window: CalendarSeriesPublishedWindow = { runId: 'historical-source-forward-run', seriesId: f.snapshot.seriesId,
      sourcePublicationId: f.beginPayload.sourcePublicationId, createdAtMs: now, expiresAtMs: now + 60_000 };
    const owner = Object.freeze({ ...f.ownerRecord, realm_fingerprint: forwardRealm.fingerprint });
    const reader = createCalendarSeriesForwardPublishedSourceReader({ owner, policyGeneration: f.snapshot.policyGeneration,
      signal: new AbortController().signal, assertOwnerCurrent(selected) { expect(selected).toEqual(owner); },
      assertSeriesAuthorityCurrent() {}, assertWindowCurrent() {} }, window);
    const before = f.db.serialize();
    rejects(() => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), reader), 'CALENDAR_STATE_INVALID');
    expect(f.db.serialize()).toEqual(before);
  } finally { f.close(); }
}, 30_000);
