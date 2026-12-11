/** Each qualification is an owned SQLite MEMORY database. No generated output. */
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Migrator } from '../migrations/migrator';
import { jobSourceId } from '../jobs/source-model';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as e } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_HORIZON_REDRIVE_MIGRATION as migration, CALENDAR_SERIES_HORIZON_REDRIVE_TABLES as t,
  calendarSeriesHorizonRedriveTables, migrateCalendarSeriesHorizonRedrive } from './realm-series-horizon-redrive-migration';
import { CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES as settlement } from './realm-series-horizon-settlement-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { calendarSeriesHorizonEnrollmentRunId, type CalendarSeriesHorizonDueCandidate, type CalendarSeriesHorizonPage } from './series-horizon-enrollment-store';
import { calendarSeriesHorizonSourceIdentity, normalizeCalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { calendarSeriesHorizonSettlementRealm as prior } from './series-horizon-settlement-realm';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY } from './series-native-transport';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { insertMaterializationRow as insert, type MaterializationRow } from './test-support/series-materialization-fixture';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';
import { calendarHash as h, calendarJson } from './validation';

function install(db: Database, target: '029' | '030') {
  const migrator = new Migrator({ database: db, dbPath: ':memory:', createBackups: false, log() {},
    migrations: [...prior.migrations, migration],
    migrationTableStages: [...prior.migrationTableStages!, { version: '030', tables: calendarSeriesHorizonRedriveTables() }] });
  try { return migrator.run(target); } finally { migrator.dispose(); }
}
const fixture = (target: '029' | '030') => seriesMaterializationWriterFixture({ count: 3, windowUntil: '2030-01-02' }, {
  // Use 029 to mint the ordinary source/native cutover in this SQL-only test;
  // the 030 lineage and pointer constraints are exercised using raw SQL.
  realm: prior, install(db) { install(db, target); },
});
const row = (db: Database, table: string, id: string) => db.query<MaterializationRow, [string]>(`SELECT * FROM main.${table} WHERE id=?`).get(id);

test('030 preserves prior migration rows, rejects drift and refuses populated 029', () => {
  const db = new Database(':memory:');
  try {
    expect(() => migrateCalendarSeriesHorizonRedrive(db)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    install(db, '029');
    const history = db.query('SELECT version,checksum FROM _migrations ORDER BY version').all();
    const origin = db.query('SELECT sql FROM main.sqlite_schema WHERE name=?').get(`${e.intents}_origin`);
    expect(install(db, '030')).toEqual(['030']);
    expect(db.query("SELECT version,checksum FROM _migrations WHERE version<'030' ORDER BY version").all()).toEqual(history);
    expect(row(db, t.state, 'application')).toEqual({ id: 'application', version: 30 });
    expect(db.query('SELECT sql FROM main.sqlite_schema WHERE name=?').get(`${e.intents}_origin`)).not.toEqual(origin);
    expect(() => db.run(`UPDATE ${t.state} SET version=30 WHERE id='application'`)).toThrow('immutable');
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { db.close(); }

  const drifted = new Database(':memory:');
  try {
    install(drifted, '029');
    drifted.run(`DROP TRIGGER ${e.intents}_origin`);
    const before = drifted.query('SELECT * FROM main.sqlite_schema ORDER BY name').all();
    expect(() => migrateCalendarSeriesHorizonRedrive(drifted)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    expect(drifted.query('SELECT * FROM main.sqlite_schema ORDER BY name').all()).toEqual(before);
  } finally { drifted.close(); }

  const f = fixture('029');
  try {
    const before = f.db.query('SELECT * FROM main.sqlite_schema ORDER BY name').all();
    expect(() => migrateCalendarSeriesHorizonRedrive(f.db)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    expect(f.db.query('SELECT * FROM main.sqlite_schema ORDER BY name').all()).toEqual(before);
    expect(row(f.db, 'calendar_series', f.snapshot.seriesId)).not.toBeNull();
  } finally { f.close(); }
}, 30_000);

test('030 swaps only the selected certified attempt and cannot partially commit or fork it', () => {
  const f = fixture('030'), { db, ownerRecord: owner, actor } = f;
  try {
    f.begin();
    let cursor = f.projection, ended = false;
    for (let step = 0; step < 16; step++) {
      const next = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT).step;
      cursor = next.cursor;
      if (next.progress.checkpoint.phase !== 'complete') continue;
      f.prepare(); f.publish(); f.cleanup(); ended = true; break;
    }
    expect(ended).toBe(true);
    const due = f.query(CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, { owner,
      request: { kind: 'due', throughMs: f.beginPayload.windowUntilMs, limit: 1 } }) as unknown as CalendarSeriesHorizonPage<CalendarSeriesHorizonDueCandidate>;
    const { seriesId, sourcePublicationId, nominalUntil, windowUntilMs, ...frontier } = due.items[0]!;
    const original = calendarSeriesHorizonEnrollmentRunId(owner, { seriesId, ...frontier }), replacement = h('synthetic-first-redrive');
    const registration = { id: jobSourceId(calendarSeriesHorizonSourceIdentity(owner)), generation: 1, policyHash: h('policy'), revision: 1, state: 'active' };
    const at = Date.now();
    const descriptor = (id: string, created: number, selected = frontier) => normalizeCalendarSeriesHorizonJobInput({ kind: 'calendar-series-horizon-v1',
      slice: 0, seriesId, createdAtMs: created, dueAtMs: created, expiresAtMs: created + 60_000, frontier: selected,
      window: { runId: id, sourcePublicationId, nominalFrom: nominalUntil, nominalUntil: '2030-01-03', windowFromMs: windowUntilMs, windowUntilMs: windowUntilMs + 86_400_000 } });
    const createIntent = (input: ReturnType<typeof descriptor>) => insert(db, e.intents, { id: input.window.runId, scope_id: actor.scopeId,
      series_id: seriesId, head_id: frontier.headId, head_revision: frontier.headRevision, exception_revision: input.frontier.exceptionRevision,
      input_json: calendarJson(input), registration_json: calendarJson(registration) });
    const createDispatch = (id: string, created: number) => insert(db, e.dispatch, { id, scope_id: actor.scopeId, series_id: seriesId,
      state: 'pending', revision: 1, next_at_ms: created, schedule_id: null, review_code: null });
    const closed = descriptor(original, at), next = descriptor(replacement, at + 10);
    const switchTo = (id: string) => db.run(`UPDATE ${e.due} SET state='enrolled',intent_id=? WHERE id=?`, [id, seriesId]);
    db.transaction(() => {
      createIntent(closed);
      expect(() => createIntent(descriptor(h('duplicate-initial'), at))).toThrow('enrollment origin');
      createDispatch(original, at); switchTo(original);
    })();
    const person = { scope_id: actor.scopeId, owner_id: owner.owner_id, principal: actor.principal, user_id: actor.userId, series_id: seriesId };
    const stopId = h([actor.scopeId, actor.principal, 'stop']), certificate = h('settled-certificate');
    db.transaction(() => {
      insert(db, cutoff.requests, { ...person, id: stopId, request_id: 'stop', digest: h('stop'), run_id: original,
        enrollment_revision: 1, run_revision: null, accepted_ms: at + 1 });
      insert(db, cutoff.stops, { id: original, scope_id: actor.scopeId, series_id: seriesId, receipt_id: stopId });
      db.run(`UPDATE ${e.dispatch} SET state='review',revision=2,next_at_ms=NULL,review_code='operator-stop' WHERE id=?`, [original]);
    })();
    const request = { ...person, id: h([actor.scopeId, actor.principal, 'retry']), request_id: 'retry', digest: h('request-intent'), previous_run_id: original,
      replacement_run_id: replacement, ordinal: 2, head_id: frontier.headId, head_revision: frontier.headRevision,
      expected_enrollment_revision: 2, stop_receipt_id: stopId, certificate_digest: certificate, accepted_ms: at + 10 };
    expect(() => insert(db, t.requests, request)).toThrow('receipt origin'); // Known cutoff is not settlement.
    const certRow = { scope_id: actor.scopeId, owner_id: owner.owner_id, series_id: seriesId, id: original, receipt_id: stopId,
      owner_digest: h(['calendar-series-horizon-stop-settlement-v1', 'owner', owner.id, owner.owner_id, owner.scope_id, owner.root_hash, owner.realm_fingerprint]),
      queue_revision: 1, source_id: registration.id, policy_generation: registration.generation, policy_hash: registration.policyHash,
      input_digest: h(closed), calendar_state: 'not-started', certificate_digest: certificate, accepted_ms: at + 2,
      create_missing: 32, cancelled_no_start: 0, cancelled_settled: 0 };
    insert(db, settlement.certificates, certRow);
    const oldRows = [e.intents, e.dispatch, cutoff.stops, settlement.certificates].map(table => row(db, table, original));
    expect(() => insert(db, t.requests, { ...request, certificate_digest: h('wrong') })).toThrow('receipt origin');
    expect(() => insert(db, t.requests, { ...request, ordinal: 3 })).toThrow('receipt origin');
    expect(() => insert(db, t.requests, { ...request, accepted_ms: windowUntilMs })).toThrow('receipt origin');
    expect(() => insert(db, t.requests, { ...request, id: h([actor.scopeId, actor.principal, 'native-plan']), request_id: 'native-plan' })).toThrow('identity cannot be reused');
    expect(() => createIntent(next)).toThrow('enrollment origin');
    expect(() => db.run(`UPDATE ${e.due} SET state='open',intent_id=NULL WHERE id=?`, [seriesId])).toThrow('due CAS');
    const current = row(db, e.due, seriesId)!;
    expect(() => insert(db, e.due, { ...current, state: 'open', intent_id: null }, true)).toThrow('due identity is retained');

    // The deferred FK leaves no receipt, intent or dispatch if the pointer
    // wasn't switched, even when the caller attempts to commit those rows.
    expect(() => db.transaction(() => { insert(db, t.requests, request); createIntent(next); createDispatch(replacement, next.createdAtMs); })()).toThrow('FOREIGN KEY');
    expect(row(db, t.requests, request.id)).toBeNull();
    expect(row(db, e.intents, replacement)).toBeNull();
    expect(row(db, e.dispatch, replacement)).toBeNull();
    expect(row(db, e.due, seriesId)).toEqual(current);

    db.transaction(() => { insert(db, t.requests, request); createIntent(next); createDispatch(replacement, next.createdAtMs); switchTo(replacement); })();
    expect(row(db, t.activations, replacement)).toEqual({ id: replacement });
    expect(row(db, e.due, seriesId)).toEqual({ ...current, intent_id: replacement });
    expect(row(db, e.dispatch, replacement)).toMatchObject({ state: 'pending', revision: 1 });
    expect([e.intents, e.dispatch, cutoff.stops, settlement.certificates].map(table => row(db, table, original))).toEqual(oldRows);
    expect(() => db.run(`DELETE FROM ${t.requests} WHERE id=?`, [request.id])).toThrow('immutable');
    expect(() => insert(db, t.requests, request, true)).toThrow('receipt origin');
    expect(() => insert(db, e.dispatch, { id: original, scope_id: actor.scopeId, series_id: seriesId, state: 'pending', revision: 1, next_at_ms: at,
      schedule_id: null, review_code: null }, true)).toThrow('dispatch identity is retained');
    expect(() => insert(db, t.requests, { ...request, id: h('different-key'), request_id: 'different-key', replacement_run_id: h('fork') })).toThrow('receipt origin');

    const laterRunId = h('synthetic-second-redrive'), later = descriptor(laterRunId, at + 20);
    const secondStop = h([actor.scopeId, actor.principal, 'second-stop']), secondCertificate = h('second-settled-certificate');
    const second = { ...request, id: h([actor.scopeId, actor.principal, 'retry-again']), request_id: 'retry-again', digest: h('second-intent'),
      previous_run_id: replacement, replacement_run_id: laterRunId, ordinal: 3, stop_receipt_id: secondStop,
      certificate_digest: secondCertificate, accepted_ms: at + 20 };
    expect(() => insert(db, t.requests, second)).toThrow('receipt origin'); // No automatic second redrive.
    db.transaction(() => {
      insert(db, cutoff.requests, { ...person, id: secondStop, request_id: 'second-stop', digest: h('second-stop'), run_id: replacement,
        enrollment_revision: 1, run_revision: null, accepted_ms: at + 11 });
      insert(db, cutoff.stops, { id: replacement, scope_id: actor.scopeId, series_id: seriesId, receipt_id: secondStop });
      db.run(`UPDATE ${e.dispatch} SET state='review',revision=2,next_at_ms=NULL,review_code='operator-stop' WHERE id=?`, [replacement]);
      insert(db, settlement.certificates, { ...certRow, id: replacement, receipt_id: secondStop, input_digest: h(next),
        certificate_digest: secondCertificate, accepted_ms: at + 12 });
    })();
    expect(() => insert(db, t.requests, { ...second, ordinal: 4 })).toThrow('receipt origin');
    expect(() => db.transaction(() => {
      insert(db, t.requests, second);
      createIntent({ ...later, window: { ...later.window, nominalUntil: '2030-01-04' } });
    })()).toThrow('enrollment origin');
    db.transaction(() => { insert(db, t.requests, second); createIntent(later); createDispatch(laterRunId, later.createdAtMs); switchTo(laterRunId); })();
    expect(row(db, t.requests, second.id)).toMatchObject({ previous_run_id: replacement, replacement_run_id: laterRunId, ordinal: 3 });
    expect(row(db, e.due, seriesId)).toEqual({ ...current, intent_id: laterRunId });
    expect(row(db, t.activations, replacement)).toEqual({ id: replacement });
    expect(row(db, t.activations, laterRunId)).toEqual({ id: laterRunId });

    const oldCutover = row(db, native.runs, f.runId)!;
    expect(() => insert(db, native.runs, { ...oldCutover, id: h('not-selected'), kind: 'horizon' })).toThrow('attempt is not selected and open');
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 30_000);
