/** Private025. Append evidence for same-issuer, exception-bearing selected
 * horizons only. No historical SQL is replaced or schema marker promoted. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_TABLES, calendarSeriesOwnerAttachmentTables } from './realm-series-owner-attachment-migration';
import { calendarHash } from './validation';

export const CALENDAR_SERIES_FORWARD_APPEND_TABLES = Object.freeze({
  state: '_calendar_series_forward_append_state', witnesses: '_calendar_series_forward_append_witnesses',
});
const {state,witnesses:w} = CALENDAR_SERIES_FORWARD_APPEND_TABLES;
const key = (column: string) => `TEXT NOT NULL CHECK(length(${column}) BETWEEN 1 AND 128 AND length(trim(${column}))=length(${column}))`;
const hash = (column: string) => `TEXT NOT NULL CHECK(length(${column})=64 AND ${column} NOT GLOB '*[^a-f0-9]*')`;
const positive = (column: string) => `INTEGER NOT NULL CHECK(typeof(${column})='integer' AND ${column} BETWEEN 1 AND 9007199254740991)`;
const ref = (table: string) => `TEXT NOT NULL REFERENCES ${table}(id)`;
const instant = (column: string) => `INTEGER NOT NULL CHECK(typeof(${column})='integer' AND ${column} BETWEEN -8640000000000000 AND 8640000000000000)`;

export const CALENDAR_SERIES_FORWARD_APPEND_ADDITIONS: Readonly<Record<string, TableSchema>> = Object.freeze({
  [state]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=25)" }),
  [w]: Object.freeze({
    id: `TEXT PRIMARY KEY NOT NULL REFERENCES ${n.runs}(id)`,
    begin_receipt_id: `TEXT NOT NULL REFERENCES ${n.receipts}(id) DEFERRABLE INITIALLY DEFERRED`,
    scope_id: "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))",
    series_id: ref('calendar_series'), view_id: ref(c.views), view_publication_id: ref(c.viewPublications),
    owner_id: key('owner_id'), source_id: key('source_id'), generation_id: ref('_calendar_series_generations'),
    logical_segment_id: ref(n.logicalSegments), source_publication_id: ref('_calendar_series_publications'),
    grant_id: ref('_calendar_series_grants'), grant_epoch: positive('grant_epoch'), authority_digest: hash('authority_digest'),
    root_hash: hash('root_hash'), realm_fingerprint: "TEXT NOT NULL CHECK(length(realm_fingerprint)=71 AND substr(realm_fingerprint,1,7)='sha256:' AND substr(realm_fingerprint,8) NOT GLOB '*[^a-f0-9]*')",
    adoption_digest: hash('adoption_digest'), exception_revision: positive('exception_revision'), pointer_revision: positive('pointer_revision'),
    content_revision: positive('content_revision'), current_revision: positive('current_revision'), current_batch_id: ref(c.batches),
    view_revision: positive('view_revision'), view_batch_id: ref(c.batches), child_root: hash('child_root'), resource_root: hash('resource_root'),
    continuation_id: ref(n.continuationHeads), continuation_revision: positive('continuation_revision'), prior_run_id: ref(n.runs),
    prior_progress_id: ref(n.progress), prior_progress_digest: hash('prior_progress_digest'),
    nominal_from: "TEXT NOT NULL CHECK(length(nominal_from)=10)", nominal_until: "TEXT NOT NULL CHECK((length(nominal_until)=10 AND nominal_until>nominal_from) OR nominal_until='+010000-01-01')",
    window_from_ms: instant('window_from_ms'), window_until_ms: instant('window_until_ms') + ' CHECK(window_until_ms>window_from_ms)',
  }),
});

export function calendarSeriesForwardAppendTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesOwnerAttachmentTables(), ...CALENDAR_SERIES_FORWARD_APPEND_ADDITIONS });
}

export function migrateCalendarSeriesForwardAppend(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    const declarations = Object.entries(CALENDAR_SERIES_FORWARD_APPEND_ADDITIONS).map(([name,definition]) =>
      `CREATE TABLE ${name} (${Object.entries(definition).map(([column, ddl]) => `"${column}" ${ddl}`).join(',')})`);
    if (calendarHash(declarations) !== '78a3ed45e24e97d42988ba3bb11a7fe2e6d74ddeb33773cc4cbf427a6a48f62e'
      || !database.query(`SELECT 1 FROM ${c.state} WHERE id='application' AND version=22`).get()
      || !database.query("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(CALENDAR_SERIES_OWNER_ATTACHMENT_TABLES.attachments)
      || database.query("SELECT 1 FROM main.sqlite_schema WHERE name LIKE '\\_calendar\\_series\\_forward\\_append\\_%' ESCAPE '\\' LIMIT 1").get()
      || database.query('PRAGMA foreign_key_check').get()) throw new CalendarError('CALENDAR_STATE_INVALID');
    for (const sql of declarations) database.run(sql);
    database.run(`INSERT INTO ${state} VALUES('application',25)`);
    for (const op of ['INSERT','UPDATE','DELETE']) database.run(`CREATE TRIGGER ${state}_${op.toLowerCase()} BEFORE ${op} ON ${state}
      BEGIN SELECT RAISE(ABORT,'Private forward append marker is immutable'); END`);
    for (const op of ['UPDATE','DELETE']) database.run(`CREATE TRIGGER ${w}_${op.toLowerCase()} BEFORE ${op} ON ${w}
      BEGIN SELECT RAISE(ABORT,'Private forward append witness is retained'); END`);

    const selectedJoins = (a: string) => `JOIN calendar_series s ON s.id=${a}.series_id AND s.scope_id=${a}.scope_id
      JOIN _calendar_owner o ON o.id='application' AND o.scope_id=s.scope_id AND o.owner_id=s.owner_id
      JOIN _calendar_series_grants g ON g.id=${a}.grant_id AND g.scope_id=s.scope_id AND g.series_id=s.id
      JOIN ${c.current} cp ON cp.id=s.id AND cp.scope_id=s.scope_id AND cp.series_id=s.id AND cp.owner_id=s.owner_id
      JOIN ${c.views} v ON v.id=cp.current_view_id AND v.scope_id=s.scope_id AND v.series_id=s.id AND v.owner_id=s.owner_id
      JOIN ${c.viewPublications} vp ON vp.id=v.publication_id AND vp.scope_id=v.scope_id AND vp.series_id=v.series_id AND vp.view_id=v.id`;
    const selected = (a: string) => `s.lifecycle='active' AND s.active_preparation_id IS NULL AND s.owner_id=${a}.owner_id AND s.source_id=${a}.source_id
      AND s.current_grant_id=g.id AND s.grant_epoch=${a}.grant_epoch AND s.published_generation_id=${a}.generation_id AND s.published_publication_id=${a}.source_publication_id
      AND g.generation_id=s.published_generation_id AND g.owner_id=s.owner_id AND g.source_id=s.source_id AND g.issued_epoch=s.grant_epoch AND g.authority_digest=${a}.authority_digest
      AND v.id=${a}.view_id AND v.phase='current' AND v.source_id=s.source_id AND v.generation_id=s.published_generation_id AND v.source_generation=g.source_generation
      AND v.source_publication_id=s.published_publication_id AND v.legacy_grant_id=g.id AND v.legacy_authority_digest=g.authority_digest
      AND v.root_hash=${a}.root_hash AND v.legacy_root_hash=${a}.root_hash AND v.realm_fingerprint=${a}.realm_fingerprint AND v.legacy_realm_fingerprint=${a}.realm_fingerprint
      AND vp.id=${a}.view_publication_id AND vp.source_publication_id=v.source_publication_id AND vp.adoption_digest=v.adoption_digest AND vp.adoption_digest=${a}.adoption_digest
      AND cp.pointer_revision=${a}.pointer_revision AND cp.exception_revision=${a}.exception_revision`;
    const runExact = (a: string) => `r.id=${a}.id AND r.kind='horizon' AND r.scope_id=${a}.scope_id AND r.series_id=${a}.series_id AND r.owner_id=${a}.owner_id AND r.source_id=${a}.source_id
      AND r.generation_id=${a}.generation_id AND r.grant_id=${a}.grant_id AND r.grant_epoch=${a}.grant_epoch AND r.initial_receipt_id=${a}.begin_receipt_id
      AND r.source_publication_id=${a}.source_publication_id AND r.base_source_publication_id=r.source_publication_id AND r.source_preparation_id IS NULL
      AND r.root_hash=${a}.root_hash AND r.realm_fingerprint=${a}.realm_fingerprint AND r.initial_progress_digest=${a}.prior_progress_digest
      AND r.nominal_from=${a}.nominal_from AND r.nominal_until=${a}.nominal_until AND r.window_from_ms=${a}.window_from_ms AND r.window_until_ms=${a}.window_until_ms
      AND json_type(r.source_binding_json,'$.exceptionRevision')='integer' AND json_extract(r.source_binding_json,'$.exceptionRevision')=${a}.exception_revision
      AND json_extract(r.source_binding_json,'$.segmentId')=${a}.logical_segment_id`;
    const headIdentity = (a: string) => `ch.scope_id=${a}.scope_id AND ch.series_id=${a}.series_id AND ch.generation_id=${a}.generation_id AND ch.logical_segment_id=${a}.logical_segment_id
      AND ch.source_publication_id=${a}.source_publication_id AND ch.grant_id=${a}.grant_id AND ch.grant_epoch=${a}.grant_epoch AND ch.engine_generation=r.engine_generation`;
    const oldHead = (a: string) => `ch.run_id=${a}.prior_run_id AND ch.progress_id=${a}.prior_progress_id AND ch.revision=${a}.continuation_revision`;
    const oldPointer = (a: string) => `cp.content_revision=${a}.content_revision AND cp.revision=${a}.current_revision AND cp.last_batch_id=${a}.current_batch_id`;

    database.run(`CREATE TRIGGER ${w}_origin BEFORE INSERT ON ${w} WHEN EXISTS(SELECT 1 FROM ${w} WHERE id=NEW.id)
      OR NOT EXISTS(SELECT 1 FROM ${n.runs} r JOIN ${n.runState} q ON q.id=r.id ${selectedJoins('NEW')}
        JOIN ${n.continuationHeads} ch ON ch.id=NEW.continuation_id JOIN ${n.runs} pr ON pr.id=ch.run_id
        JOIN ${n.runState} pq ON pq.id=pr.id AND pq.scope_id=pr.scope_id AND pq.state='published' AND pq.phase='current' AND pq.progress_id=ch.progress_id
        JOIN ${n.publications} pp ON pp.id=pq.publication_id AND pp.run_id=pr.id AND pp.scope_id=pr.scope_id AND pp.source_publication_id=pr.source_publication_id
        JOIN ${n.progress} pg ON pg.id=ch.progress_id AND pg.run_id=pr.id AND pg.scope_id=pr.scope_id AND pg.completion='nominal-range-complete'
        JOIN ${c.batches} vb ON vb.id=v.last_batch_id AND vb.scope_id=v.scope_id AND vb.series_id=v.series_id AND vb.view_id=v.id
        WHERE ${runExact('NEW')} AND ${selected('NEW')} AND ${headIdentity('NEW')} AND ${oldHead('NEW')} AND ${oldPointer('NEW')}
          AND q.scope_id=r.scope_id AND q.state='preparing' AND q.phase='pending' AND q.revision=1 AND q.progress_id IS NULL AND q.last_receipt_id=r.initial_receipt_id
          AND NOT EXISTS(SELECT 1 FROM ${n.receipts} WHERE id=q.last_receipt_id)
          AND v.revision=NEW.view_revision AND v.last_batch_id=NEW.view_batch_id AND v.child_root=NEW.child_root AND v.resource_root=NEW.resource_root
          AND vb.after_revision=v.revision AND vb.child_root=v.child_root AND vb.resource_root=v.resource_root
          AND NOT EXISTS(SELECT 1 FROM ${n.runState} competing WHERE competing.id=vb.run_id AND competing.state IN ('preparing','blocked','sealed'))
          AND pg.after_digest=NEW.prior_progress_digest AND json_extract(pg.checkpoint_json,'$.status')='range-complete'
          AND json_extract(pg.checkpoint_json,'$.range.from')=pr.nominal_from AND json_extract(pg.checkpoint_json,'$.range.until')=pr.nominal_until
          AND pr.id<>r.id AND pr.scope_id=r.scope_id AND pr.series_id=r.series_id AND pr.owner_id=r.owner_id AND pr.source_id=r.source_id
          AND pr.generation_id=r.generation_id AND pr.grant_id=r.grant_id AND pr.grant_epoch=r.grant_epoch AND pr.source_publication_id=r.source_publication_id
          AND pr.root_hash=r.root_hash AND pr.realm_fingerprint=r.realm_fingerprint AND pr.engine_generation=r.engine_generation AND pr.policy_generation=r.policy_generation
          AND pr.nominal_until=r.nominal_from AND pr.window_until_ms=r.window_from_ms)
      BEGIN SELECT RAISE(ABORT,'Private forward append witness is inconsistent'); END`);

    // All native writes still close through the frozen native receipt guards.
    // Also require this witness when either live selection or the run declares
    // an exception epoch. Reconciliation neither publishes nor grants booking
    // authority and remains engine/policy independent, including stale runs.
    database.run(`CREATE TRIGGER ${w}_native_close BEFORE INSERT ON ${n.receipts}
      WHEN NEW.phase IN ('batch','publish') AND EXISTS(SELECT 1 FROM ${n.runs} r
        LEFT JOIN ${c.current} live ON live.id=r.series_id AND live.scope_id=r.scope_id
        WHERE r.id=NEW.run_id AND r.kind='horizon' AND (live.exception_revision>0 OR json_extract(r.source_binding_json,'$.exceptionRevision')>0
          OR EXISTS(SELECT 1 FROM ${w} a WHERE a.id=r.id)))
      AND NOT EXISTS(SELECT 1 FROM ${w} a JOIN ${n.runs} r ON r.id=a.id JOIN ${n.runState} q ON q.id=r.id
        ${selectedJoins('a')} JOIN ${n.continuationHeads} ch ON ch.id=a.continuation_id
        JOIN ${c.batches} b ON b.id=v.last_batch_id AND b.origin21_receipt_id=NEW.id AND b.origin_kind='native21'
        WHERE a.id=NEW.run_id AND a.scope_id=NEW.scope_id AND ${runExact('a')} AND ${selected('a')} AND ${headIdentity('a')}
          AND q.scope_id=a.scope_id AND q.last_receipt_id=NEW.id AND b.scope_id=a.scope_id AND b.series_id=a.series_id AND b.view_id=a.view_id AND b.run_id=a.id
          AND v.revision=b.after_revision AND v.child_root=b.child_root AND v.resource_root=b.resource_root AND b.after_revision=b.before_revision+1
          AND ((NEW.phase='batch' AND q.state IN ('preparing','blocked') AND q.phase='pending' AND ${oldHead('a')} AND ${oldPointer('a')}
              AND ((NEW.id=a.begin_receipt_id AND b.phase='begin' AND b.before_revision=a.view_revision AND b.child_root=a.child_root AND b.resource_root=a.resource_root)
                OR (NEW.id<>a.begin_receipt_id AND b.phase IN ('stage','seal') AND b.before_revision>a.view_revision)))
            OR (NEW.phase='publish' AND q.state='published' AND q.phase='current' AND b.phase='publish' AND b.before_revision>a.view_revision
              AND ch.revision=a.continuation_revision+1 AND ch.run_id=a.id AND ch.progress_id=q.progress_id
              AND cp.revision=a.current_revision+1 AND cp.content_revision=a.content_revision+1 AND cp.last_batch_id=b.id)))
      BEGIN SELECT RAISE(ABORT,'Private forward append receipt is inconsistent'); END`);
  })();
}

export const CALENDAR_SERIES_FORWARD_APPEND_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '025', description: 'Private selected series forward append witness', up: migrateCalendarSeriesForwardAppend,
});
