/** Synthetic SQLite MEMORY only; no current deployment profile is installed. */
import { expect, test } from 'bun:test';
import { Migrator } from '../migrations/migrator';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as t } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarSeriesForwardAppendRealm } from './series-forward-append-realm';
import { calendarSeriesHorizonEnrollmentRealm } from './series-horizon-enrollment-realm';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';
import { calendarHash as hash, calendarJson } from './validation';

type Fixture = ReturnType<typeof seriesMaterializationWriterFixture>;
function fixture(realm: typeof calendarSeriesHorizonEnrollmentRealm | typeof calendarSeriesForwardAppendRealm, count: number): Fixture {
  return seriesMaterializationWriterFixture({ count, windowUntil: '2030-01-02' }, { realm, install(database) {
    const migrator = new Migrator({ database, dbPath: ':memory:', createBackups: false, log() {}, migrations: realm.migrations,
      migrationTableStages: realm.migrationTableStages });
    try { expect(migrator.run(realm.version === '26' ? '026' : '025')).toContain('025'); } finally { migrator.dispose(); }
  } });
}

function publish(f: Fixture) {
  f.begin(); let cursor = f.projection;
  for (let step = 0; step < 16; step++) {
    const next = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT).step; cursor = next.cursor;
    if (next.progress.checkpoint.phase === 'complete') { f.prepare(); f.publish(); f.cleanup(); return; }
  }
  throw new Error('Synthetic projection did not complete within 16 steps');
}

function checkEnrollmentGuards(f: Fixture, head: { id: string; revision: number }, progressDigest: string) {
  const { seriesId, scopeId } = f.snapshot, now = Date.now(), id = hash('synthetic-horizon-enrollment');
  const pointer = f.db.query<{ current_view_id: string; pointer_revision: number; content_revision: number; exception_revision: number }, [string]>(
    `SELECT * FROM ${c.current} WHERE id=?`).get(seriesId)!;
  const input = { kind: 'calendar-series-horizon-v1', seriesId, createdAtMs: now, dueAtMs: now, expiresAtMs: now + 60_000, slice: 0,
    frontier: { headId: head.id, headRevision: head.revision, progressDigest, viewId: pointer.current_view_id,
      pointerRevision: pointer.pointer_revision, contentRevision: pointer.content_revision, exceptionRevision: pointer.exception_revision },
    window: { runId: id, sourcePublicationId: f.beginPayload.sourcePublicationId, nominalFrom: f.beginPayload.nominalUntil,
      nominalUntil: '2030-01-03', windowFromMs: f.beginPayload.windowUntilMs, windowUntilMs: f.beginPayload.windowUntilMs + 86_400_000 } };
  const registration = calendarJson({ id: 'src_' + hash('synthetic-source'), generation: 1, revision: 1, state: 'active', policyHash: hash('synthetic-policy') });
  const intent = (value: unknown) => f.db.run(`INSERT INTO ${t.intents} VALUES(?,?,?,?,?,?,?,?)`,
    [id, scopeId, seriesId, head.id, head.revision, pointer.exception_revision, calendarJson(value), registration]);
  const dispatch = (at: number) => f.db.run(`INSERT INTO ${t.dispatch} VALUES(?,?,?,'pending',1,?,NULL,NULL)`, [id, scopeId, seriesId, at]);
  const enroll = () => f.db.run(`UPDATE ${t.due} SET state='enrolled',intent_id=? WHERE id=?`, [id, seriesId]);
  const rollback = new Error('synthetic raw enrollment rollback');
  expect(() => f.db.transaction(() => {
    expect(() => intent({ ...input, window: { ...input.window, runId: 'substitute-run' } })).toThrow('horizon enrollment origin is inconsistent');
    expect(() => intent({ ...input, unrecognized: true })).toThrow('horizon enrollment origin is inconsistent');
    intent(input);
    expect(() => enroll()).toThrow('horizon due CAS is inconsistent');
    expect(() => dispatch(now + 1)).toThrow('horizon dispatch origin is inconsistent');
    dispatch(now); enroll();
    expect(() => f.db.run(`UPDATE ${t.intents} SET exception_revision=exception_revision+1 WHERE id=?`, [id])).toThrow('horizon enrollment is retained');
    expect(() => f.db.run(`UPDATE ${t.dispatch} SET next_at_ms=?,revision=2 WHERE id=?`, [input.expiresAtMs + 1,id])).toThrow('horizon dispatch CAS is inconsistent');
    f.db.run(`UPDATE ${t.dispatch} SET state='scheduled',revision=2,next_at_ms=NULL,schedule_id=? WHERE id=?`, ['job_' + hash('synthetic-schedule'),id]);
    expect(() => f.db.run(`UPDATE ${t.dispatch} SET revision=3 WHERE id=?`, [id])).toThrow('horizon dispatch CAS is inconsistent');
    throw rollback;
  })()).toThrow(rollback);
  expect(f.db.query(`SELECT 1 FROM ${t.intents}`).get()).toBeNull();
}

test('026 leaves populated 025 schema and history in place and does not backfill a due row', () => {
  const f = fixture(calendarSeriesForwardAppendRealm, 3);
  try {
    publish(f);
    const readSchema = () => f.db.query<{ name: string; type: string; sql: string | null }, []>(
      'SELECT name,type,sql FROM main.sqlite_schema ORDER BY type,name').all();
    const schema = readSchema(), selected = f.db.query(`SELECT * FROM ${n.continuationHeads}`).all();
    const installed = new Set(schema.map(item => `${item.type}:${item.name}`));
    const migrator = new Migrator({ database: f.db, dbPath: ':memory:', createBackups: false, log() {},
      migrations: calendarSeriesHorizonEnrollmentRealm.migrations, migrationTableStages: calendarSeriesHorizonEnrollmentRealm.migrationTableStages });
    try { expect(migrator.run('026')).toEqual(['026']); } finally { migrator.dispose(); }
    expect(readSchema().filter(item => installed.has(`${item.type}:${item.name}`))).toEqual(schema);
    expect(f.db.query(`SELECT * FROM ${n.continuationHeads}`).all()).toEqual(selected);
    expect(f.db.query(`SELECT * FROM ${t.state}`).all()).toEqual([{ id: 'application', version: 26 }]);
    for (const table of [t.due,t.intents,t.dispatch]) expect(f.db.query(`SELECT * FROM ${table}`).all()).toEqual([]);
  } finally { f.close(); }
}, 30_000);

for (const { count, state } of [{ count: 3, state: 'open' }, { count: 1, state: 'exhausted' }]) {
  test(`026 indexes an exact published continuation as ${state} and rejects forged positioning`, () => {
    const f = fixture(calendarSeriesHorizonEnrollmentRealm, count);
    try {
      expect(f.db.query(`SELECT * FROM ${t.due}`).all()).toEqual([]);
      publish(f);
      const head = f.db.query<{ id: string; revision: number; progress_id: string }, []>(`SELECT * FROM ${n.continuationHeads}`).get()!;
      const progress = f.db.query<{ after_digest: string }, [string]>(`SELECT after_digest FROM ${n.progress} WHERE id=?`).get(head.progress_id)!;
      expect(f.db.query(`SELECT * FROM ${t.due}`).all()).toEqual([{ id: f.snapshot.seriesId, scope_id: f.snapshot.scopeId,
        head_id: head.id, head_revision: head.revision, progress_digest: progress.after_digest,
        window_until_ms: f.beginPayload.windowUntilMs, state, intent_id: null, review_code: null }]);
      expect(() => f.db.run(`UPDATE ${t.due} SET window_until_ms=window_until_ms+1`)).toThrow('Private series horizon due CAS is inconsistent');
      expect(() => f.db.run(`DELETE FROM ${t.due}`)).toThrow('Private series horizon due projection is retained');
      if (state === 'open') {
        checkEnrollmentGuards(f, head, progress.after_digest);
        f.db.run(`UPDATE ${t.due} SET state='review',review_code='unavailable'`);
        expect(f.db.query(`SELECT state,review_code FROM ${t.due}`).get()).toEqual({ state: 'review', review_code: 'unavailable' });
        expect(() => f.db.run(`UPDATE ${t.due} SET state='open',review_code=NULL`)).toThrow('Private series horizon due CAS is inconsistent');
      }
      expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { f.close(); }
  }, 30_000);
}
