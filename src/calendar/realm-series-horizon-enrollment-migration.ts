/** Private026. Publication-derived due positions and retained Jobs enrollment.
 * An empty installation does not enroll, backfill or adopt historical owners. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_FORWARD_APPEND_TABLES as forward, calendarSeriesForwardAppendTables } from './realm-series-forward-append-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarHash } from './validation';

export const CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES = Object.freeze({
  state: '_calendar_series_horizon_enrollment_state', due: '_calendar_series_horizon_due',
  intents: '_calendar_series_horizon_intents', dispatch: '_calendar_series_horizon_dispatch',
});
const { state, due, intents, dispatch } = CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES;
const scope = "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))";
const integer = (column: string, min = 0, max = 9007199254740991, nullable = false) =>
  `INTEGER${nullable ? '' : ' NOT NULL'} CHECK(${nullable ? `${column} IS NULL OR ` : ''}typeof(${column})='integer' AND ${column} BETWEEN ${min} AND ${max})`;
const digest = (column: string) => `TEXT NOT NULL CHECK(length(${column})=64 AND ${column} NOT GLOB '*[^a-f0-9]*')`;
const reviewCode = "TEXT CHECK(review_code IS NULL OR length(review_code) BETWEEN 1 AND 64 AND review_code NOT GLOB '*[^A-Za-z0-9_-]*')";
const json = (column: string, bytes: number) => `TEXT NOT NULL CHECK(length(CAST(${column} AS BLOB))<=${bytes} AND CASE WHEN json_valid(${column}) THEN json_type(${column})='object' ELSE 0 END)`;
const ref = (table: string) => `TEXT NOT NULL REFERENCES ${table}(id)`;

const additions: Readonly<Record<string, TableSchema>> = Object.freeze({
  [state]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=26)" }),
  [due]: Object.freeze({
    id: 'TEXT PRIMARY KEY NOT NULL REFERENCES calendar_series(id)', scope_id: scope,
    head_id: ref(n.continuationHeads), head_revision: integer('head_revision', 1), progress_digest: digest('progress_digest'),
    window_until_ms: integer('window_until_ms', -8640000000000000, 8640000000000000),
    state: "TEXT NOT NULL CHECK(state IN ('open','enrolled','exhausted','review'))",
    intent_id: `TEXT REFERENCES ${intents}(id) CHECK((state='enrolled')=(intent_id IS NOT NULL))`,
    review_code: reviewCode + " CHECK((state='review')=(review_code IS NOT NULL))",
  }),
  [intents]: Object.freeze({
    id: "TEXT PRIMARY KEY NOT NULL CHECK(length(id) BETWEEN 1 AND 128 AND substr(id,1,1) GLOB '[A-Za-z0-9]' AND id NOT GLOB '*[^A-Za-z0-9._:-]*')", scope_id: scope,
    series_id: ref('calendar_series'), head_id: ref(n.continuationHeads), head_revision: integer('head_revision', 1),
    exception_revision: integer('exception_revision'), input_json: json('input_json', 8192), registration_json: json('registration_json', 2048),
  }),
  [dispatch]: Object.freeze({
    id: `TEXT PRIMARY KEY NOT NULL REFERENCES ${intents}(id)`, scope_id: scope, series_id: ref('calendar_series'),
    state: "TEXT NOT NULL CHECK(state IN ('pending','scheduled','review'))", revision: integer('revision', 1),
    next_at_ms: integer('next_at_ms', 0, 253402300799999, true) + " CHECK((state='pending')=(next_at_ms IS NOT NULL))",
    schedule_id: "TEXT CHECK(schedule_id IS NULL OR length(schedule_id)=68 AND substr(schedule_id,1,4)='job_' AND substr(schedule_id,5) NOT GLOB '*[^a-f0-9]*') CHECK((state='scheduled')=(schedule_id IS NOT NULL))",
    review_code: reviewCode + " CHECK((state='review')=(review_code IS NOT NULL))",
  }),
});

export function calendarSeriesHorizonEnrollmentTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesForwardAppendTables(), ...additions });
}

export function migrateCalendarSeriesHorizonEnrollment(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    const declarations = Object.entries(additions).map(([name, fields]) =>
      `CREATE TABLE ${name} (${Object.entries(fields).map(([column, ddl]) => `"${column}" ${ddl}`).join(',')})`);
    if (calendarHash(declarations) !== 'aec91a20696e772310cf673737db9c484bdfdab0fc773a5b335b1e28cef9f29b'
      || !database.query(`SELECT 1 FROM ${forward.state} WHERE id='application' AND version=25`).get()
      || !database.query(`SELECT 1 FROM ${c.state} WHERE id='application' AND version=22`).get()
      || !database.query(`SELECT 1 FROM ${n.state} WHERE id='application' AND version=21`).get()
      || database.query("SELECT 1 FROM main.sqlite_schema WHERE name LIKE '\\_calendar\\_series\\_horizon\\_%' ESCAPE '\\' OR name LIKE 'calendar\\_series\\_horizon\\_%' ESCAPE '\\' LIMIT 1").get()) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    for (const sql of declarations) database.run(sql);
    database.run(`INSERT INTO ${state} VALUES('application',26)`);
    database.run(`CREATE INDEX calendar_series_horizon_due_open ON ${due}(scope_id,window_until_ms,id) WHERE state='open'`);
    database.run(`CREATE UNIQUE INDEX calendar_series_horizon_intent_frontier ON ${intents}(scope_id,series_id,head_id,head_revision)`);
    database.run(`CREATE INDEX calendar_series_horizon_dispatch_pending ON ${dispatch}(scope_id,next_at_ms,id) WHERE state='pending'`);
    for (const op of ['INSERT','UPDATE','DELETE']) database.run(`CREATE TRIGGER ${state}_${op.toLowerCase()} BEFORE ${op} ON ${state}
      BEGIN SELECT RAISE(ABORT,'Private series horizon enrollment marker is immutable'); END`);

    // The retained publication receipt, not a clock scan or a staged run,
    // supplies the due point. Every join is a PK or exact continuation key.
    // The realm binding/issuer admission remains the signed actor's job; SQL
    // requires that the run and both selected-view issuers agree exactly.
    const origin = `FROM ${n.runs} r
      JOIN ${n.runState} q ON q.id=r.id AND q.scope_id=r.scope_id AND q.state='published' AND q.phase='current'
      JOIN ${n.continuationHeads} h ON h.scope_id=r.scope_id AND h.series_id=r.series_id AND h.source_publication_id=r.source_publication_id
        AND h.logical_segment_id=json_extract(r.source_binding_json,'$.segmentId') AND h.run_id=r.id AND h.progress_id=q.progress_id
        AND h.generation_id=r.generation_id AND h.grant_id=r.grant_id AND h.grant_epoch=r.grant_epoch AND h.engine_generation=r.engine_generation
      JOIN ${n.progress} p ON p.id=q.progress_id AND p.run_id=r.id AND p.scope_id=r.scope_id
        AND p.completion IN ('nominal-range-complete','nominal-source-complete')
      JOIN ${n.publications} np ON np.id=q.publication_id AND np.run_id=r.id AND np.scope_id=r.scope_id AND np.source_publication_id=r.source_publication_id AND np.kind=r.kind
      JOIN ${n.seals} z ON z.id=np.seal_id AND z.run_id=r.id AND z.scope_id=r.scope_id AND z.progress_digest=p.after_digest AND z.plan_digest=r.plan_digest
      JOIN ${n.receipts} pub ON pub.id=z.receipt_id AND pub.run_id=r.id AND pub.scope_id=r.scope_id AND pub.phase='publish'
        AND pub.after_digest=p.after_digest AND pub.policy_digest=r.policy_generation
      JOIN calendar_series s ON s.id=r.series_id AND s.scope_id=r.scope_id AND s.owner_id=r.owner_id AND s.source_id=r.source_id
        AND s.lifecycle='active' AND s.active_preparation_id IS NULL AND s.published_generation_id=r.generation_id AND s.published_publication_id=r.source_publication_id
        AND s.current_grant_id=r.grant_id AND s.grant_epoch=r.grant_epoch
      JOIN _calendar_owner o ON o.id='application' AND o.scope_id=s.scope_id AND o.owner_id=s.owner_id
      JOIN _calendar_series_grants g ON g.id=s.current_grant_id AND g.scope_id=s.scope_id AND g.series_id=s.id
        AND g.owner_id=s.owner_id AND g.source_id=s.source_id AND g.generation_id=s.published_generation_id AND g.issued_epoch=s.grant_epoch
      JOIN ${c.current} cp ON cp.id=s.id AND cp.scope_id=s.scope_id AND cp.series_id=s.id AND cp.owner_id=s.owner_id
      JOIN ${c.views} v ON v.id=cp.current_view_id AND v.scope_id=s.scope_id AND v.series_id=s.id AND v.owner_id=s.owner_id
        AND v.phase='current' AND v.kind='promotion' AND v.base_view_id IS NULL AND v.base_content_revision=0
        AND v.source_id=s.source_id AND v.generation_id=s.published_generation_id AND v.source_generation=g.source_generation
        AND v.source_publication_id=s.published_publication_id AND v.legacy_grant_id=g.id AND v.legacy_authority_digest=g.authority_digest
        AND v.root_hash=r.root_hash AND v.legacy_root_hash=r.root_hash AND v.realm_fingerprint=r.realm_fingerprint AND v.legacy_realm_fingerprint=r.realm_fingerprint
      JOIN ${c.viewPublications} vp ON vp.id=v.publication_id AND vp.view_id=v.id AND vp.scope_id=v.scope_id AND vp.series_id=v.series_id
        AND vp.kind=v.kind AND vp.source_publication_id=v.source_publication_id AND vp.adoption_digest=v.adoption_digest
        AND vp.base_view_id IS v.base_view_id AND vp.base_content_revision=v.base_content_revision
      JOIN ${c.batches} cb ON cb.origin21_receipt_id=pub.id AND cb.origin_kind='native21' AND cb.phase='publish'
        AND cb.run_id=r.id AND cb.scope_id=r.scope_id AND cb.series_id=r.series_id AND cb.view_id=v.id`;
    const projectedState = "CASE p.completion WHEN 'nominal-source-complete' THEN 'exhausted' ELSE 'open' END";
    const projected = `EXISTS(SELECT 1 ${origin} WHERE h.id=NEW.head_id AND h.revision=NEW.head_revision AND r.series_id=NEW.id
      AND r.scope_id=NEW.scope_id AND r.window_until_ms=NEW.window_until_ms AND p.after_digest=NEW.progress_digest
      AND NEW.state=(${projectedState}) AND NEW.intent_id IS NULL AND NEW.review_code IS NULL)`;
    database.run(`CREATE TRIGGER ${due}_origin BEFORE INSERT ON ${due} WHEN NOT ${projected}
      BEGIN SELECT RAISE(ABORT,'Private series horizon due origin is inconsistent'); END`);
    database.run(`CREATE TRIGGER ${due}_cas BEFORE UPDATE ON ${due} WHEN NEW.id IS NOT OLD.id OR NEW.scope_id IS NOT OLD.scope_id OR NOT (
      (OLD.head_id=NEW.head_id AND OLD.head_revision=NEW.head_revision AND OLD.progress_digest=NEW.progress_digest AND OLD.window_until_ms=NEW.window_until_ms
        AND OLD.state='open' AND ((NEW.state='review' AND NEW.intent_id IS NULL AND NEW.review_code IS NOT NULL)
          OR (NEW.state='enrolled' AND NEW.review_code IS NULL AND EXISTS(SELECT 1 FROM ${intents} i JOIN ${dispatch} d ON d.id=i.id
            WHERE i.id=NEW.intent_id AND i.scope_id=NEW.scope_id AND i.series_id=NEW.id AND i.head_id=NEW.head_id AND i.head_revision=NEW.head_revision
              AND d.scope_id=i.scope_id AND d.series_id=i.series_id AND d.state='pending' AND d.revision=1))))
      OR ((NEW.head_id<>OLD.head_id OR NEW.head_revision=OLD.head_revision+1) AND ${projected}))
      BEGIN SELECT RAISE(ABORT,'Private series horizon due CAS is inconsistent'); END`);
    database.run(`CREATE TRIGGER ${due}_retain BEFORE DELETE ON ${due}
      BEGIN SELECT RAISE(ABORT,'Private series horizon due projection is retained'); END`);
    database.run(`CREATE TRIGGER ${due}_publish AFTER INSERT ON ${n.receipts} WHEN NEW.phase='publish' BEGIN
      INSERT INTO ${due}(id,scope_id,head_id,head_revision,progress_digest,window_until_ms,state,intent_id,review_code)
        SELECT r.series_id,r.scope_id,h.id,h.revision,p.after_digest,r.window_until_ms,${projectedState},NULL,NULL
        ${origin} WHERE r.id=NEW.run_id AND r.scope_id=NEW.scope_id AND pub.id=NEW.id AND q.last_receipt_id=NEW.id
          AND cp.last_batch_id=cb.id AND v.last_batch_id=cb.id
      ON CONFLICT(id) DO UPDATE SET head_id=excluded.head_id,head_revision=excluded.head_revision,progress_digest=excluded.progress_digest,
        window_until_ms=excluded.window_until_ms,state=excluded.state,intent_id=NULL,review_code=NULL;
    END`);

    const val = (path: string) => `json_extract(NEW.input_json,'$.${path}')`;
    const typ = (path: string) => `json_type(NEW.input_json,'$.${path}')`;
    const reg = (field: string) => `json_extract(NEW.registration_json,'$.${field}')`;
    const closed = (expression: string, fields: readonly string[]) => `json_remove(${expression},${fields.map(field => `'$.${field}'`).join(',')})='{}'`;
    const created = val('createdAtMs'), at = val('dueAtMs'), expiry = val('expiresAtMs');
    database.run(`CREATE TRIGGER ${intents}_origin BEFORE INSERT ON ${intents} WHEN NOT EXISTS(SELECT 1 ${origin}
      JOIN ${due} d ON d.id=r.series_id AND d.scope_id=r.scope_id AND d.head_id=h.id AND d.head_revision=h.revision
        AND d.progress_digest=p.after_digest AND d.window_until_ms=r.window_until_ms AND d.state='open'
      WHERE r.series_id=NEW.series_id AND r.scope_id=NEW.scope_id AND h.id=NEW.head_id AND h.revision=NEW.head_revision
        AND cp.exception_revision=NEW.exception_revision AND p.completion='nominal-range-complete'
        AND ${closed('NEW.input_json', ['kind','seriesId','window','frontier','createdAtMs','dueAtMs','expiresAtMs','slice'])}
        AND ${closed(val('window'), ['runId','sourcePublicationId','nominalFrom','nominalUntil','windowFromMs','windowUntilMs'])}
        AND ${closed(val('frontier'), ['headId','headRevision','progressDigest','viewId','pointerRevision','contentRevision','exceptionRevision'])}
        AND ${closed('NEW.registration_json', ['id','generation','policyHash','revision','state'])}
        AND ${val('kind')}='calendar-series-horizon-v1' AND ${val('seriesId')}=NEW.series_id AND ${typ('slice')}='integer' AND ${val('slice')}=0
        AND ${val('window.runId')}=NEW.id AND ${val('window.sourcePublicationId')}=r.source_publication_id
        AND ${val('window.nominalFrom')}=r.nominal_until AND ${typ('window.nominalUntil')}='text'
        AND ${typ('window.windowFromMs')}='integer' AND ${val('window.windowFromMs')}=r.window_until_ms
        AND ${typ('window.windowUntilMs')}='integer' AND ${val('window.windowUntilMs')}>r.window_until_ms AND ${val('window.windowUntilMs')}<=8640000000000000
        AND ${val('frontier.headId')}=h.id AND ${typ('frontier.headRevision')}='integer' AND ${val('frontier.headRevision')}=h.revision
        AND ${val('frontier.progressDigest')}=p.after_digest AND ${val('frontier.viewId')}=v.id
        AND ${typ('frontier.pointerRevision')}='integer' AND ${val('frontier.pointerRevision')}=cp.pointer_revision
        AND ${typ('frontier.contentRevision')}='integer' AND ${val('frontier.contentRevision')}=cp.content_revision
        AND ${typ('frontier.exceptionRevision')}='integer' AND ${val('frontier.exceptionRevision')}=cp.exception_revision
        AND ${typ('createdAtMs')}='integer' AND ${typ('dueAtMs')}='integer' AND ${typ('expiresAtMs')}='integer'
        AND ${created}>=0 AND ${at}>=${created} AND ${expiry}>${at} AND ${expiry}<=253402300799999 AND ${expiry}-${created}<=86400000
        AND ${reg('state')}='active' AND length(${reg('id')})=68 AND substr(${reg('id')},1,4)='src_' AND substr(${reg('id')},5) NOT GLOB '*[^a-f0-9]*'
        AND json_type(NEW.registration_json,'$.generation')='integer' AND ${reg('generation')} BETWEEN 1 AND 9007199254740991
        AND json_type(NEW.registration_json,'$.revision')='integer' AND ${reg('revision')} BETWEEN 1 AND 9007199254740991
        AND length(${reg('policyHash')})=64 AND ${reg('policyHash')} NOT GLOB '*[^a-f0-9]*')
      BEGIN SELECT RAISE(ABORT,'Private series horizon enrollment origin is inconsistent'); END`);
    for (const op of ['UPDATE','DELETE']) database.run(`CREATE TRIGGER ${intents}_${op.toLowerCase()} BEFORE ${op} ON ${intents}
      BEGIN SELECT RAISE(ABORT,'Private series horizon enrollment is retained'); END`);

    database.run(`CREATE TRIGGER ${dispatch}_origin BEFORE INSERT ON ${dispatch} WHEN NEW.state<>'pending' OR NEW.revision<>1 OR NOT EXISTS(
      SELECT 1 FROM ${intents} i WHERE i.id=NEW.id AND i.scope_id=NEW.scope_id AND i.series_id=NEW.series_id
        AND NEW.next_at_ms=json_extract(i.input_json,'$.createdAtMs'))
      BEGIN SELECT RAISE(ABORT,'Private series horizon dispatch origin is inconsistent'); END`);
    database.run(`CREATE TRIGGER ${dispatch}_cas BEFORE UPDATE ON ${dispatch} WHEN NEW.id IS NOT OLD.id OR NEW.scope_id IS NOT OLD.scope_id
      OR NEW.series_id IS NOT OLD.series_id OR OLD.state<>'pending' OR NEW.revision<>OLD.revision+1
      OR (NEW.state='pending' AND (NEW.next_at_ms<=OLD.next_at_ms OR NEW.next_at_ms>(SELECT json_extract(i.input_json,'$.expiresAtMs') FROM ${intents} i WHERE i.id=NEW.id)))
      BEGIN SELECT RAISE(ABORT,'Private series horizon dispatch CAS is inconsistent'); END`);
    database.run(`CREATE TRIGGER ${dispatch}_retain BEFORE DELETE ON ${dispatch}
      BEGIN SELECT RAISE(ABORT,'Private series horizon dispatch is retained'); END`);
  })();
}

export const CALENDAR_SERIES_HORIZON_ENROLLMENT_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '026', description: 'Private selected series horizon enrollment', up: migrateCalendarSeriesHorizonEnrollment,
});
