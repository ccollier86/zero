/** Private024 attachment facts and a narrow edit-only successor branch. This
 * migration publishes nothing and adopts no owner automatically. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_EDIT_TABLES as edit, calendarSeriesChildEditTables } from './realm-series-child-edit-migration';
import { CALENDAR_SERIES_CHILD_TABLES as t } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarHash } from './validation';

export const CALENDAR_SERIES_OWNER_ATTACHMENT_TABLES = Object.freeze({ attachments: '_calendar_series_child_owner_attachments' });
const a = CALENDAR_SERIES_OWNER_ATTACHMENT_TABLES.attachments;
const key = (name: string) => `TEXT NOT NULL CHECK(length(${name}) BETWEEN 1 AND 128 AND length(trim(${name}))=length(${name}))`;
const hash = (name: string) => `TEXT NOT NULL CHECK(length(${name})=64 AND ${name} NOT GLOB '*[^a-f0-9]*')`;
const realm = (name: string) => `TEXT NOT NULL CHECK(length(${name})=71 AND substr(${name},1,7)='sha256:' AND substr(${name},8) NOT GLOB '*[^a-f0-9]*')`;
const integer = (name: string, min = 0) => `INTEGER NOT NULL CHECK(typeof(${name})='integer' AND ${name} BETWEEN ${min} AND 9007199254740991)`;
const ref = (table: string) => `TEXT NOT NULL REFERENCES ${table}(id)`;

const definition = Object.freeze({
  id: `TEXT PRIMARY KEY NOT NULL REFERENCES ${t.views}(id)`,
  scope_id: "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))",
  series_id: ref('calendar_series'), owner_id: key('owner_id'), source_id: key('source_id'), root_hash: hash('root_hash'),
  predecessor_realm_fingerprint: realm('predecessor_realm_fingerprint'),
  successor_realm_fingerprint: realm('successor_realm_fingerprint') + ' CHECK(successor_realm_fingerprint<>predecessor_realm_fingerprint)',
  transition_id: hash('transition_id'), database_ref: hash('database_ref'),
  instance_id: "TEXT NOT NULL CHECK(length(instance_id)=36 AND substr(instance_id,15,1)='4' AND instance_id NOT GLOB '*[^a-f0-9-]*')",
  purpose: "TEXT NOT NULL CHECK(purpose='editOne')",
  generation_id: ref('_calendar_series_generations'), source_generation: integer('source_generation', 1),
  source_publication_id: ref('_calendar_series_publications'), view_publication_id: ref(t.viewPublications),
  legacy_grant_id: ref('_calendar_series_grants'), legacy_grant_epoch: integer('legacy_grant_epoch', 1),
  legacy_authority_digest: hash('legacy_authority_digest'), legacy_resource_digest: hash('legacy_resource_digest'),
  policy_digest: hash('policy_digest'), adoption_digest: hash('adoption_digest'),
  pointer_revision: integer('pointer_revision', 1), content_revision: integer('content_revision', 1), view_revision: integer('view_revision', 1),
  child_root: hash('child_root'), resource_root: hash('resource_root'), attached_ms: integer('attached_ms'),
});
export const CALENDAR_SERIES_OWNER_ATTACHMENT_ADDITIONS: Readonly<Record<string, TableSchema>> = Object.freeze({ [a]: definition });

export function calendarSeriesOwnerAttachmentTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesChildEditTables(), ...CALENDAR_SERIES_OWNER_ATTACHMENT_ADDITIONS });
}

export function migrateCalendarSeriesOwnerAttachment(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    const columns = Object.entries(definition).map(([column, ddl]) => `"${column}" ${ddl}`).join(',');
    // The DDL declaration is an immutable migration dependency. Pin its actual
    // SQL inside the checksummed handler; never pin the successor fingerprint
    // here (it includes the checksum of this migration).
    if (calendarHash(columns) !== '861e9c0fdc2ba23f5f4eef442e6446590696b0c532ddd295f8ed396069408cdf'
      || !database.query(`SELECT 1 FROM ${t.state} WHERE id='application' AND version=22`).get()
      || !database.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(edit.declarations)
      || database.query("SELECT 1 FROM sqlite_schema WHERE name LIKE '\\_calendar\\_series\\_child\\_owner\\_%' ESCAPE '\\' LIMIT 1").get()
      || database.query('PRAGMA foreign_key_check').get()) throw new CalendarError('CALENDAR_STATE_INVALID');
    database.run(`CREATE TABLE ${a} (${columns})`);
    // Forward-replace only the two exact guards installed by frozen023. Keep
    // the existing same-realm expressions byte-for-byte inside the new OR.
    // A stored attachment extends neither a legacy append grant nor native21
    // transport, and the caller must still prove the live native transition.
    const attached = (grant: boolean) => `EXISTS(SELECT 1 FROM ${a} att
      JOIN ${t.current} aptr ON aptr.id=att.series_id AND aptr.scope_id=att.scope_id
        AND aptr.series_id=att.series_id AND aptr.owner_id=att.owner_id AND aptr.current_view_id=att.id
      JOIN ${t.viewPublications} ap ON ap.id=att.view_publication_id AND ap.view_id=att.id
        AND ap.scope_id=att.scope_id AND ap.series_id=att.series_id AND ap.source_publication_id=att.source_publication_id
      JOIN calendar_series asrc ON asrc.id=att.series_id AND asrc.scope_id=att.scope_id AND asrc.owner_id=att.owner_id AND asrc.source_id=att.source_id
      JOIN _calendar_series_generations ag ON ag.id=att.generation_id AND ag.scope_id=att.scope_id AND ag.series_id=att.series_id
      JOIN _calendar_series_grants alg ON alg.id=att.legacy_grant_id AND alg.scope_id=att.scope_id AND alg.series_id=att.series_id
      JOIN _calendar_series_publications asp ON asp.id=att.source_publication_id AND asp.scope_id=att.scope_id AND asp.series_id=att.series_id
      WHERE att.id=v.id AND att.id=NEW.view_id AND att.purpose='editOne'
        AND att.scope_id=NEW.scope_id AND att.scope_id=v.scope_id AND att.series_id=NEW.series_id AND att.series_id=v.series_id
        AND att.owner_id=NEW.owner_id AND att.owner_id=v.owner_id AND att.root_hash=NEW.root_hash AND att.root_hash=v.root_hash AND att.root_hash=v.legacy_root_hash
        AND att.successor_realm_fingerprint=NEW.realm_fingerprint AND att.predecessor_realm_fingerprint=v.realm_fingerprint
        AND att.predecessor_realm_fingerprint=v.legacy_realm_fingerprint AND att.source_id=v.source_id
        AND v.phase='current' AND v.kind='promotion' AND v.publication_id=ap.id AND ap.kind='promotion'
        AND ap.adoption_digest=att.adoption_digest AND v.adoption_digest=att.adoption_digest AND ap.child_root=att.child_root AND ap.resource_root=att.resource_root
        AND aptr.pointer_revision=att.pointer_revision AND aptr.content_revision>=att.content_revision AND v.revision>=att.view_revision
        AND asrc.active_preparation_id IS NULL AND asrc.published_generation_id=att.generation_id AND asrc.published_publication_id=att.source_publication_id
        AND v.generation_id=att.generation_id AND v.source_generation=att.source_generation AND v.source_publication_id=att.source_publication_id
        AND ag.generation=att.source_generation AND ag.policy_generation=att.policy_digest
        AND v.legacy_grant_id=att.legacy_grant_id AND v.legacy_authority_digest=att.legacy_authority_digest
        AND alg.owner_id=att.owner_id AND alg.source_id=att.source_id AND alg.generation_id=att.generation_id AND alg.source_generation=att.source_generation
        AND alg.issued_epoch=att.legacy_grant_epoch AND alg.authority_digest=att.legacy_authority_digest AND alg.resource_digest=att.legacy_resource_digest
        AND asp.owner_id=att.owner_id AND asp.source_id=att.source_id AND asp.generation_id=att.generation_id AND asp.source_generation=att.source_generation
        AND asp.grant_id=att.legacy_grant_id AND asp.grant_epoch=att.legacy_grant_epoch
        ${grant ? 'AND NEW.policy_digest=att.policy_digest' : 'AND NEW.pointer_revision=att.pointer_revision'})`;
    const extend = (name: string, table: string, pin: string, old: string, successor: string) => {
      const prior = database.query<{ sql: string }, [string, string]>(
        "SELECT sql FROM main.sqlite_schema WHERE type='trigger' AND name=? AND tbl_name=?").get(name, table);
      if (!prior || calendarHash(prior.sql) !== pin || !prior.sql.includes(old) || prior.sql.indexOf(old) !== prior.sql.lastIndexOf(old)) {
        throw new CalendarError('CALENDAR_STATE_INVALID');
      }
      database.run(`DROP TRIGGER ${name}`);
      database.run(prior.sql.replace(old, `(${old} OR (${successor}))`));
    };
    extend('calendar_series_child_edit_declaration', edit.declarations, '9c63ea2789a712fd318db03597f073cdda29a3a66fbd1f9d30ccb03b7566c757',
      'v.realm_fingerprint=NEW.realm_fingerprint AND v.legacy_realm_fingerprint=NEW.realm_fingerprint',
      `NEW.operation IN ('editOne.replace','editOne.cancel') AND ${attached(false)}`);
    extend('calendar_series_child_grant_parent', t.grants, '0e2d577793f690971a82a475c9024b2a03ac973577e106f05c64c62072628efb',
      'NEW.realm_fingerprint=v.realm_fingerprint', `NEW.kind='replace' AND ${attached(true)}`);
    // Empty-set tests for pending work must not walk retained rows when clean.
    database.run(`CREATE INDEX ${a}_view_phase ON ${t.views}(phase,id)`);
    database.run(`CREATE INDEX ${a}_change_state ON ${t.changes}(state,id)`);
    database.run(`CREATE INDEX ${a}_run_state ON ${n.runState}(state,id)`);
    const cleanCounters = [
      [t.capacity,t.heads], [t.capacity,t.resources], [t.capacity,t.directory],
      [n.capacity,n.selectors], [n.capacity,n.workingMembers],
    ].map(([table, id]) => `EXISTS(SELECT 1 FROM ${table} WHERE id='${id}' AND pending_count=0 AND retiring_count=0)`).join(' AND ');

    // This first route only attaches an unchanged, sealed initial cutover.
    // Even a drained horizon publication has a different root/pointer proof;
    // the attachment must not claim its cleanup was inspected from a marker.
    database.run(`CREATE TRIGGER ${a}_origin BEFORE INSERT ON ${a} WHEN EXISTS(SELECT 1 FROM ${a} WHERE id=NEW.id)
      OR NOT (${cleanCounters})
      OR EXISTS(SELECT 1 FROM ${n.runState} WHERE state IN ('preparing','blocked','sealed') LIMIT 1)
      OR EXISTS(SELECT 1 FROM ${n.claims} LIMIT 1) OR EXISTS(SELECT 1 FROM ${n.cellBuilders} LIMIT 1)
      OR EXISTS(SELECT 1 FROM ${t.claims} LIMIT 1) OR EXISTS(SELECT 1 FROM ${t.views} WHERE phase IN ('pending','ready') LIMIT 1)
      OR EXISTS(SELECT 1 FROM ${t.changes} WHERE state IN ('preparing','blocked') LIMIT 1)
      OR NOT EXISTS(SELECT 1 FROM ${t.current} c JOIN ${t.views} v ON v.id=c.current_view_id
        JOIN _calendar_owner o ON o.id='application' AND o.scope_id=c.scope_id AND o.owner_id=c.owner_id
        JOIN calendar_series s ON s.id=c.series_id AND s.scope_id=c.scope_id AND s.owner_id=c.owner_id AND s.source_id=v.source_id
        JOIN ${t.viewPublications} p ON p.id=v.publication_id AND p.view_id=v.id AND p.scope_id=v.scope_id AND p.series_id=v.series_id
        JOIN ${t.batches} b0 ON b0.id=v.initial_batch_id AND b0.origin_kind='native21' AND b0.phase='begin'
          AND b0.scope_id=v.scope_id AND b0.view_id=v.id AND b0.series_id=v.series_id
        JOIN ${t.batches} bp ON bp.id=p.receipt_id AND bp.origin_kind='native21' AND bp.phase='publish' AND bp.run_id=b0.run_id
          AND bp.scope_id=v.scope_id AND bp.view_id=v.id AND bp.series_id=v.series_id
        JOIN ${n.runs} r ON r.id=b0.run_id AND r.scope_id=v.scope_id AND r.series_id=v.series_id AND r.kind='cutover'
        JOIN ${n.runState} q ON q.id=r.id AND q.scope_id=r.scope_id AND q.state='published' AND q.phase='current'
        JOIN ${n.publications} np ON np.id=q.publication_id AND np.run_id=r.id AND np.scope_id=r.scope_id AND np.kind='cutover'
        JOIN ${n.receipts} nr ON nr.id=bp.origin21_receipt_id AND nr.run_id=r.id AND nr.scope_id=r.scope_id AND nr.phase='publish'
        JOIN _calendar_series_generations g ON g.id=v.generation_id AND g.scope_id=s.scope_id AND g.series_id=s.id
        JOIN _calendar_series_publications sp ON sp.id=v.source_publication_id AND sp.scope_id=s.scope_id AND sp.series_id=s.id
        JOIN _calendar_series_grants legacy ON legacy.id=v.legacy_grant_id AND legacy.scope_id=s.scope_id AND legacy.series_id=s.id
        WHERE c.id=NEW.series_id AND c.scope_id=NEW.scope_id AND c.owner_id=NEW.owner_id AND c.current_view_id=NEW.id
          AND c.pointer_revision=NEW.pointer_revision AND c.content_revision=NEW.content_revision AND c.exception_revision=0 AND c.last_batch_id=p.receipt_id
          AND v.phase='current' AND v.kind='promotion' AND v.scope_id=c.scope_id AND v.series_id=s.id AND v.owner_id=c.owner_id AND v.revision=NEW.view_revision
          AND v.root_hash=NEW.root_hash AND v.legacy_root_hash=NEW.root_hash AND v.realm_fingerprint=NEW.predecessor_realm_fingerprint
          AND v.legacy_realm_fingerprint=NEW.predecessor_realm_fingerprint AND v.source_id=NEW.source_id
          AND v.child_count=p.child_count AND v.resource_count=p.resource_count AND v.child_root=p.child_root AND v.resource_root=p.resource_root
          AND v.child_root=NEW.child_root AND v.resource_root=NEW.resource_root AND p.kind='promotion'
          AND p.id=NEW.view_publication_id AND p.adoption_digest=v.adoption_digest AND p.adoption_digest=NEW.adoption_digest
          AND p.source_publication_id=sp.id AND s.published_publication_id=sp.id AND sp.id=NEW.source_publication_id AND np.source_publication_id=sp.id
          AND sp.owner_id=NEW.owner_id AND sp.source_id=NEW.source_id AND sp.generation_id=g.id AND sp.source_generation=g.generation
          AND s.published_generation_id=g.id AND g.id=NEW.generation_id AND g.generation=NEW.source_generation AND v.source_generation=g.generation
          AND g.policy_generation=NEW.policy_digest AND s.active_preparation_id IS NULL
          AND legacy.id=NEW.legacy_grant_id AND legacy.id=sp.grant_id AND legacy.generation_id=g.id AND legacy.source_generation=g.generation
          AND legacy.owner_id=NEW.owner_id AND legacy.source_id=NEW.source_id AND legacy.issued_epoch=NEW.legacy_grant_epoch AND legacy.issued_epoch=sp.grant_epoch
          AND legacy.authority_digest=v.legacy_authority_digest AND legacy.authority_digest=NEW.legacy_authority_digest AND legacy.resource_digest=NEW.legacy_resource_digest
          AND r.source_id=s.source_id AND r.owner_id=NEW.owner_id AND r.source_publication_id=sp.id AND r.generation_id=g.id
          AND r.grant_id=legacy.id AND r.grant_epoch=legacy.issued_epoch AND r.root_hash=NEW.root_hash AND r.realm_fingerprint=NEW.predecessor_realm_fingerprint
          AND r.resource_digest=legacy.resource_digest AND r.policy_generation=g.policy_generation AND r.engine_generation=g.engine_generation
          AND r.plan_digest=sp.manifest_digest
          AND NEW.attached_ms>=p.published_ms)
      BEGIN SELECT RAISE(ABORT,'Private selected owner attachment is inconsistent'); END`);
    for (const operation of ['UPDATE','DELETE']) database.run(`CREATE TRIGGER ${a}_${operation.toLowerCase()} BEFORE ${operation} ON ${a}
      BEGIN SELECT RAISE(ABORT,'Private selected owner attachment is retained'); END`);
  })();
}

export const CALENDAR_SERIES_OWNER_ATTACHMENT_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '024', description: 'Private selected view current owner attachment', up: migrateCalendarSeriesOwnerAttachment,
});
