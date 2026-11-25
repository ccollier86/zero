/** Private023 atomic same-view edits. Only a qualified selected view may use
 * this route. There is no predecessor-owner adoption or public activation. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_TABLES as t, calendarSeriesChildTables } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarSeriesCurrentChildHeadSql } from './series-child-selection-sql';
import { calendarHash } from './validation';

export const CALENDAR_SERIES_CHILD_EDIT_TABLES = Object.freeze({ declarations: '_calendar_series_child_edit_declarations' });
const d = CALENDAR_SERIES_CHILD_EDIT_TABLES.declarations;
const key = (name: string) => `TEXT NOT NULL CHECK(length(${name}) BETWEEN 1 AND 128 AND length(trim(${name}))=length(${name}))`;
const hash = (name: string) => `TEXT NOT NULL CHECK(length(${name})=64 AND ${name} NOT GLOB '*[^a-f0-9]*')`;
const integer = (name: string, min = 0) => `INTEGER NOT NULL CHECK(typeof(${name})='integer' AND ${name} BETWEEN ${min} AND 9007199254740991)`;
const ref = (table: string) => `TEXT NOT NULL REFERENCES ${table}(id) DEFERRABLE INITIALLY DEFERRED`;
const array = (name: string, min: number, bytes = 4096) => `TEXT NOT NULL CHECK(length(CAST(${name} AS BLOB))<=${bytes} AND CASE WHEN json_valid(${name}) THEN json_type(${name})='array' AND json_array_length(${name}) BETWEEN ${min} AND 16 ELSE 0 END)`;
export const CALENDAR_SERIES_CHILD_EDIT_ADDITIONS: Readonly<Record<string, TableSchema>> = Object.freeze({
  [d]: Object.freeze({
    // The deferred final-batch FK prohibits retaining a partial human acceptance.
    id: `TEXT PRIMARY KEY NOT NULL REFERENCES ${t.batches}(id) DEFERRABLE INITIALLY DEFERRED`,
    scope_id: "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))",
    // A working head may eventually be withdrawn with its view. Its ID is
    // proven at the final receipt, not kept alive by immutable history.
    series_id: ref('calendar_series'), view_id: ref(t.views), head_id: key('head_id'), appointment_id: key('appointment_id'),
    change_id: ref(t.changes), grant_id: ref(t.grants), receipt_id: ref(t.receipts), variant_id: ref(t.variants), publication_id: ref(t.publications),
    operation: "TEXT NOT NULL CHECK(operation IN ('editOne.replace','editOne.cancel'))",
    owner_id: key('owner_id'), root_hash: hash('root_hash'),
    realm_fingerprint: "TEXT NOT NULL CHECK(length(realm_fingerprint)=71 AND substr(realm_fingerprint,1,7)='sha256:' AND substr(realm_fingerprint,8) NOT GLOB '*[^a-f0-9]*')",
    initiating_user_id: key('initiating_user_id'),
    reason: "TEXT CHECK(reason IS NULL OR (operation='editOne.cancel' AND length(reason) BETWEEN 1 AND 1024 AND length(trim(reason))=length(reason)))",
    lifecycle_policy_revision: "INTEGER CHECK((operation='editOne.replace' AND lifecycle_policy_revision IS NULL) OR (operation='editOne.cancel' AND typeof(lifecycle_policy_revision)='integer' AND lifecycle_policy_revision BETWEEN 1 AND 9007199254740991))",
    pointer_revision: integer('pointer_revision', 1), content_revision: integer('content_revision'), exception_revision: integer('exception_revision'),
    current_revision: integer('current_revision', 1), view_revision: integer('view_revision', 1),
    old_version_id: key('old_version_id'), old_child_revision: integer('old_child_revision', 1),
    old_selection_revision: integer('old_selection_revision', 1), old_exception_revision: integer('old_exception_revision'),
    old_rows_json: array('old_rows_json', 1, 8192), retired_native_claims_json: array('retired_native_claims_json', 0) + " DEFAULT '[]'",
    resource_ids_json: array('resource_ids_json', 1), resource_vector_json: array('resource_vector_json', 1),
    old_set_digest: hash('old_set_digest'), intent_digest: hash('intent_digest'), binding_digest: hash('binding_digest'), version_digest: hash('version_digest'),
  }),
});

export function calendarSeriesChildEditTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesChildTables(), ...CALENDAR_SERIES_CHILD_EDIT_ADDITIONS });
}

export function migrateCalendarSeriesChildEdit(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    const definition = CALENDAR_SERIES_CHILD_EDIT_ADDITIONS[d]!;
    const columns = Object.entries(definition).map(([name, ddl]) => `"${name}" ${ddl}`).join(',');
    // Pin replay dependencies in the checksummed handler, including the new
    // declaration and the frozen022 predicate used to qualify its old head.
    const selectedHead = calendarSeriesCurrentChildHeadSql(t, 'h');
    if (calendarHash([columns, selectedHead]) !== 'f2192b43190b036e427d009246147a3dfc4d88566ce088d1dde15b5ea384bed9'
      || !database.query(`SELECT 1 FROM ${t.state} WHERE id='application' AND version=22`).get()
      || database.query('PRAGMA foreign_key_check').get()
      || database.query("SELECT 1 FROM sqlite_schema WHERE name LIKE '\\_calendar\\_series\\_child\\_edit\\_%' ESCAPE '\\' LIMIT 1").get()) throw new CalendarError('CALENDAR_STATE_INVALID');

    // Freeze the installed022 guards we extend. Native21 continues to run the
    // exact prior predicates; a new declaration is never its authorization.
    const changeTrigger = (suffix: string, expected: string, replace: (sql: string) => string) => {
      const name = `calendar_series_child_${suffix}_parent`;
      const row = database.query<{ sql: string }, [string]>("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?").get(name);
      if (!row || calendarHash(row.sql) !== expected) throw new CalendarError('CALENDAR_STATE_INVALID');
      const next = replace(row.sql);
      if (next === row.sql) throw new CalendarError('CALENDAR_STATE_INVALID');
      database.run(`DROP TRIGGER ${name}`);
      database.run(next);
    };
    const onlyWhen = (sql: string, guard: string) => {
      const start = sql.indexOf(' WHEN '), end = sql.lastIndexOf('BEGIN SELECT RAISE');
      if (start < 0 || end < start) throw new CalendarError('CALENDAR_STATE_INVALID');
      return `${sql.slice(0, start)} WHEN (${guard}) AND (${sql.slice(start + 6, end).trim()}) ${sql.slice(end)}`;
    };
    const assertion = (name: string, event: string, table: string, invalid: string) => database.run(
      `CREATE TRIGGER calendar_series_child_edit_${name} ${event} ON ${table} WHEN ${invalid} BEGIN SELECT RAISE(ABORT,'Private atomic child edit ${name} is inconsistent'); END`);
    const editBatch = (column: string) => `EXISTS(SELECT 1 FROM ${d} e WHERE e.id=NEW.${column})`;

    database.run(`CREATE TABLE "${d}" (${columns})`);
    database.run(`CREATE INDEX calendar_series_child_edit_view_publication_receipt ON ${t.viewPublications}(receipt_id)`);
    for (const column of ['change_id','receipt_id','variant_id']) {
      database.run(`CREATE UNIQUE INDEX ${d}_${column} ON ${d}(${column})`);
      assertion(`identity_${column}`, 'BEFORE INSERT', d, `EXISTS(SELECT 1 FROM ${d} WHERE ${column}=NEW.${column})`);
    }
    assertion('identity', 'BEFORE INSERT', d, `EXISTS(SELECT 1 FROM ${d} WHERE id=NEW.id) OR EXISTS(SELECT 1 FROM ${t.batches} WHERE id=NEW.id)`);
    assertion('immutability', 'BEFORE UPDATE', d, '1');
    assertion('retention', 'BEFORE DELETE', d, '1');

    const resourceVector = (row: string) => `${row}.resource_ids_json IS
      (SELECT json_group_array(value) FROM (SELECT DISTINCT value FROM json_each(${row}.resource_ids_json) ORDER BY value))
      AND NOT EXISTS(SELECT 1 FROM json_each(${row}.resource_ids_json) WHERE type<>'text')
      AND ${row}.resource_ids_json IS (SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(${row}.resource_vector_json))
      AND NOT EXISTS(SELECT 1 FROM json_each(${row}.resource_vector_json) x WHERE COALESCE(json_type(x.value,'$.id'),'')<>'text'
        OR COALESCE(json_type(x.value,'$.revision'),'')<>'integer' OR json_extract(x.value,'$.revision')<1
        OR (SELECT count(*) FROM json_each(x.value))<>2)`;
    const currentReasonPolicy = (row: string) => `(${row}.operation<>'editOne.cancel' OR ((${row}.lifecycle_policy_revision=1
      AND NOT EXISTS(SELECT 1 FROM _calendar_lifecycle_policy WHERE id='policy')) OR EXISTS(SELECT 1 FROM _calendar_lifecycle_policy p
      JOIN _calendar_lifecycle_policy_history h ON h.scope_id=p.scope_id AND h.policy_revision=p.policy_revision
      WHERE p.id='policy' AND p.scope_id=${row}.scope_id AND p.policy_revision=${row}.lifecycle_policy_revision
        AND (h.cancellation_reason='optional' OR ${row}.reason IS NOT NULL))))`;
    const currentSourceForBooking = (view: string, edit: string) => `(${edit}.operation<>'editOne.replace' OR EXISTS(
      SELECT 1 FROM calendar_series src JOIN _calendar_series_grants legacy ON legacy.id=src.current_grant_id
      WHERE src.id=${edit}.series_id AND src.scope_id=${edit}.scope_id AND src.owner_id=${edit}.owner_id AND src.source_id=${view}.source_id
        AND src.lifecycle='active' AND src.active_preparation_id IS NULL AND src.published_generation_id=${view}.generation_id
        AND src.published_publication_id=${view}.source_publication_id AND legacy.id=${view}.legacy_grant_id AND legacy.issued_epoch=src.grant_epoch
        AND legacy.scope_id=src.scope_id AND legacy.series_id=src.id AND legacy.owner_id=src.owner_id AND legacy.source_id=src.source_id
        AND legacy.generation_id=${view}.generation_id AND legacy.source_generation=${view}.source_generation AND legacy.authority_digest=${view}.legacy_authority_digest))`;
    const currentResourcesForBooking = (edit: string) => `(${edit}.operation<>'editOne.replace' OR NOT EXISTS(
      SELECT 1 FROM json_each(${edit}.resource_vector_json) x WHERE NOT EXISTS(SELECT 1 FROM calendar_resources r
        WHERE r.id=json_extract(x.value,'$.id') AND r.scope_id=${edit}.scope_id AND r.revision=json_extract(x.value,'$.revision') AND r.active=1)))`;
    const exactOldHead = (head: string, edit: string) => `${head}.id=${edit}.head_id AND ${head}.scope_id=${edit}.scope_id
      AND ${head}.view_id=${edit}.view_id AND ${head}.series_id=${edit}.series_id AND ${head}.appointment_id=${edit}.appointment_id
      AND ${head}.version_id=${edit}.old_version_id AND ${head}.child_revision=${edit}.old_child_revision
      AND ${head}.selection_revision=${edit}.old_selection_revision AND ${head}.child_exception_revision=${edit}.old_exception_revision AND ${head}.status='confirmed'`;
    const exactOldRows = (h: string, e: string) => `${h}.authority_resource_ids_json IS
      (SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(${e}.old_rows_json))
      AND json_array_length(${e}.old_rows_json)=(SELECT count(*) FROM ${t.resources} r
        WHERE r.head_id=${h}.id AND r.selection_revision=${h}.selection_revision)
      AND NOT EXISTS(SELECT 1 FROM json_each(${e}.old_rows_json) x WHERE COALESCE(json_type(x.value,'$.rowId'),'')<>'text'
        OR COALESCE(json_type(x.value,'$.revision'),'')<>'integer' OR (SELECT count(*) FROM json_each(x.value))<>3 OR NOT EXISTS(
          SELECT 1 FROM ${t.resources} r WHERE r.id=json_extract(x.value,'$.rowId') AND r.resource_id=json_extract(x.value,'$.id')
          AND r.resource_revision=json_extract(x.value,'$.revision') AND r.scope_id=${h}.scope_id AND r.head_id=${h}.id
          AND r.view_id=${h}.view_id AND r.series_id=${h}.series_id AND r.appointment_id=${h}.appointment_id
          AND r.version_id=${h}.version_id AND r.selection_revision=${h}.selection_revision AND r.child_revision=${h}.child_revision
          AND r.status=${h}.status AND r.occupies=1 AND r.occupied_from_ms=${h}.occupied_from_ms AND r.occupied_until_ms=${h}.occupied_until_ms))`;
    assertion('declaration', 'BEFORE INSERT', d, `NOT (${resourceVector('NEW')}) OR NOT (${currentReasonPolicy('NEW')}) OR NOT EXISTS(
      SELECT 1 FROM ${t.heads} h JOIN ${t.views} v ON v.id=h.view_id JOIN ${t.current} c ON c.id=h.series_id
      JOIN _calendar_owner o ON o.id='application' AND o.scope_id=h.scope_id AND o.owner_id=c.owner_id
      WHERE ${exactOldHead('h', 'NEW')} AND ${selectedHead} AND ${exactOldRows('h', 'NEW')} AND ${currentSourceForBooking('v', 'NEW')}
        AND c.current_view_id=v.id AND c.owner_id=NEW.owner_id AND v.owner_id=NEW.owner_id
        AND v.root_hash=NEW.root_hash AND v.legacy_root_hash=NEW.root_hash AND v.realm_fingerprint=NEW.realm_fingerprint AND v.legacy_realm_fingerprint=NEW.realm_fingerprint
        AND c.pointer_revision=NEW.pointer_revision AND c.content_revision=NEW.content_revision AND c.exception_revision=NEW.exception_revision
        AND c.revision=NEW.current_revision AND v.revision=NEW.view_revision
        AND (h.origin_kind<>'native21' OR EXISTS(SELECT 1 FROM ${n.runState} q WHERE q.id=h.native_run_id AND q.state='published' AND q.phase='current'))
        AND NEW.retired_native_claims_json IS (SELECT json_group_array(id) FROM (SELECT id FROM ${n.claims} WHERE version_id=h.native_version_id AND scope_id=h.scope_id ORDER BY id))
        AND (NEW.operation<>'editOne.cancel' OR (NEW.binding_digest=h.binding_digest AND NEW.resource_ids_json=h.authority_resource_ids_json
          AND NEW.resource_vector_json IS (SELECT json_group_array(json_object('id',json_extract(value,'$.id'),'revision',json_extract(value,'$.revision'))) FROM json_each(NEW.old_rows_json)))))`);

    const exactGrant = `e.id=NEW.batch_id AND e.grant_id=NEW.id AND e.scope_id=NEW.scope_id AND e.view_id=NEW.view_id AND e.series_id=NEW.series_id
      AND e.owner_id=NEW.owner_id AND e.root_hash=NEW.root_hash AND e.realm_fingerprint=NEW.realm_fingerprint AND e.receipt_id=NEW.issuance_receipt_id
      AND e.old_set_digest=NEW.old_set_digest AND e.resource_ids_json=NEW.resource_ids_json AND e.resource_vector_json=NEW.resource_vector_json`;
    // Keep all022 grant provenance and live-resource checks. Only a declared
    // cancellation already matched against the old vector bypasses active/revision.
    changeTrigger('grant', '1a8ab3dc8fd8de1c44acd3af687fe9a8cc6c329dd27312ebfcef7a86bac4495c', sql => sql.replace(
      'r.revision=json_extract(x.value,\'$.revision\') AND r.active=1',
      `((r.revision=json_extract(x.value,'$.revision') AND r.active=1) OR (NEW.kind='replace' AND EXISTS(SELECT 1 FROM ${d} e WHERE ${exactGrant} AND e.operation='editOne.cancel')))`));
    assertion('grant', 'BEFORE INSERT', t.grants, `(NEW.kind='replace' OR ${editBatch('batch_id')}) AND NOT (NEW.kind='replace' AND EXISTS(SELECT 1 FROM ${d} e WHERE ${exactGrant}))`);

    assertion('change', 'BEFORE INSERT', t.changes, `NOT EXISTS(SELECT 1 FROM ${d} e JOIN ${t.grants} a ON a.id=e.grant_id
      WHERE e.id=NEW.initial_batch_id AND e.change_id=NEW.id AND e.scope_id=NEW.scope_id AND e.view_id=NEW.view_id AND e.series_id=NEW.series_id
      AND e.grant_id=NEW.grant_id AND e.receipt_id=NEW.acceptance_receipt_id AND e.operation=NEW.operation AND e.appointment_id=NEW.appointment_id
      AND e.old_version_id=NEW.expected_version_id AND e.old_child_revision=NEW.expected_child_revision AND e.old_selection_revision=NEW.expected_selection_revision
      AND e.old_exception_revision=NEW.expected_exception_revision AND e.intent_digest=NEW.intent_digest AND e.old_set_digest=NEW.old_set_digest
      AND a.issued_ms=NEW.created_ms AND a.expires_ms=NEW.expires_ms)`);
    assertion('old_member', 'BEFORE INSERT', t.oldMembers, `NOT EXISTS(SELECT 1 FROM ${d} e WHERE e.id=NEW.batch_id AND e.scope_id=NEW.scope_id
      AND e.change_id=NEW.change_id AND e.view_id=NEW.view_id AND e.appointment_id=NEW.appointment_id AND e.old_version_id=NEW.version_id
      AND e.old_child_revision=NEW.child_revision AND e.old_selection_revision=NEW.selection_revision AND e.old_exception_revision=NEW.child_exception_revision)`);

    assertion('variant', 'BEFORE INSERT', t.variants, `NOT EXISTS(SELECT 1 FROM ${d} e JOIN ${t.heads} h ON h.id=e.head_id
      JOIN ${t.receipts} q ON q.id=e.receipt_id AND q.change_id=e.change_id
      WHERE e.id=NEW.batch_id AND e.variant_id=NEW.id AND e.scope_id=NEW.scope_id AND e.series_id=NEW.series_id AND e.change_id=NEW.change_id
      AND e.grant_id=NEW.grant_id AND h.occurrence_id=NEW.occurrence_id AND e.old_version_id=NEW.predecessor_version_id
      AND e.binding_digest=NEW.binding_digest AND e.version_digest=NEW.version_digest AND e.resource_ids_json=NEW.authority_resource_ids_json
      AND (e.operation<>'editOne.cancel' OR (NEW.resource_digest=h.resource_digest AND NEW.booking_json IS CASE h.origin_kind
        WHEN 'native21' THEN (SELECT booking_json FROM ${n.versions} WHERE id=h.native_version_id)
        ELSE (SELECT booking_json FROM ${t.variants} WHERE id=h.variant_version_id) END)))`);
    const cancellationResource = `EXISTS(SELECT 1 FROM ${d} e WHERE e.id=NEW.batch_id AND e.variant_id=NEW.variant_id AND e.scope_id=NEW.scope_id AND e.operation='editOne.cancel')`;
    changeTrigger('variant_resource', '66101375cff9aac6f089212ac7053fde92a43faf4e6beb51f7be1214c79ff432', sql => sql.replace(
      'r.revision=NEW.resource_revision AND r.active=1', `((r.revision=NEW.resource_revision AND r.active=1) OR ${cancellationResource})`));
    assertion('variant_resource', 'BEFORE INSERT', t.variantResources, `NOT EXISTS(SELECT 1 FROM ${d} e WHERE e.id=NEW.batch_id AND e.scope_id=NEW.scope_id AND e.variant_id=NEW.variant_id)`);

    changeTrigger('directory', 'af958f4da193200123a42467596312862f4b0e6b1447683de077fdf9a8f2dbcd', sql => onlyWhen(sql, `NOT ${editBatch('batch_id')}`));
    assertion('directory', 'BEFORE INSERT', t.directory, `${editBatch('batch_id')} AND NOT EXISTS(SELECT 1 FROM ${d} e
      JOIN ${t.variants} v ON v.id=e.variant_id AND v.batch_id=e.id JOIN ${t.variantResources} vr ON vr.variant_id=v.id AND vr.batch_id=e.id
      JOIN ${t.views} w ON w.id=e.view_id AND w.phase='current'
      WHERE e.id=NEW.batch_id AND e.scope_id=NEW.scope_id AND e.view_id=NEW.view_id AND e.series_id=NEW.series_id AND e.operation='editOne.replace'
        AND vr.scope_id=e.scope_id AND vr.resource_id=NEW.resource_id)`);
    assertion('head_initial', 'BEFORE INSERT', t.heads, `NEW.origin_kind='variant22' OR ${editBatch('created_batch_id')}`);
    assertion('working_resource', 'BEFORE INSERT', t.resources, `(${editBatch('batch_id')} OR EXISTS(SELECT 1 FROM ${d} e WHERE e.variant_id=NEW.version_id))
      AND NOT EXISTS(SELECT 1 FROM ${d} e JOIN ${t.variants} v ON v.id=e.variant_id AND v.batch_id=e.id
        JOIN ${t.variantResources} vr ON vr.variant_id=v.id AND vr.batch_id=e.id AND vr.resource_id=NEW.resource_id AND vr.resource_revision=NEW.resource_revision
        JOIN ${t.heads} h ON ${exactOldHead('h', 'e')} WHERE e.id=NEW.batch_id AND e.scope_id=NEW.scope_id AND e.view_id=NEW.view_id AND e.series_id=NEW.series_id
        AND e.head_id=NEW.head_id AND e.appointment_id=NEW.appointment_id AND e.variant_id=NEW.version_id AND NEW.selection_revision=e.old_selection_revision+1)`);
    assertion('claim', 'BEFORE INSERT', t.claims, `NOT EXISTS(SELECT 1 FROM ${d} e WHERE e.id=NEW.batch_id AND e.scope_id=NEW.scope_id
      AND e.change_id=NEW.change_id AND e.variant_id=NEW.variant_id AND e.operation='editOne.replace')`);

    assertion('publication', 'BEFORE INSERT', t.publications, `NOT EXISTS(SELECT 1 FROM ${d} e WHERE e.id=NEW.receipt_id AND e.scope_id=NEW.scope_id
      AND e.publication_id=NEW.id AND e.change_id=NEW.change_id AND e.view_id=NEW.view_id AND e.series_id=NEW.series_id AND e.appointment_id=NEW.appointment_id
      AND e.variant_id=NEW.new_variant_id AND e.old_version_id=NEW.old_version_id AND e.binding_digest=NEW.binding_digest AND e.old_set_digest=NEW.old_set_digest
      AND e.old_child_revision=NEW.old_child_revision AND e.old_selection_revision=NEW.old_selection_revision
      AND NOT EXISTS(SELECT 1 FROM json_each(e.resource_ids_json) x WHERE NOT EXISTS(SELECT 1 FROM ${t.directory} r
        WHERE r.view_id=e.view_id AND r.resource_id=x.value AND r.scope_id=e.scope_id AND r.series_id=e.series_id)))`);

    assertion('head_cas', 'BEFORE UPDATE', t.heads, `NOT EXISTS(SELECT 1 FROM ${d} e JOIN ${t.changes} p ON p.id=e.change_id AND p.state='preparing'
      JOIN ${t.publications} u ON u.id=e.publication_id AND u.receipt_id=e.id
      WHERE e.id=NEW.last_batch_id AND ${exactOldHead('OLD', 'e')} AND ${exactOldRows('OLD', 'e')}
        AND e.variant_id=NEW.version_id AND e.binding_digest=NEW.binding_digest)`);
    database.run(`CREATE TRIGGER calendar_series_child_edit_previous_phase AFTER UPDATE ON ${t.heads} BEGIN
      UPDATE ${t.capacity} SET current_count=current_count-(SELECT json_array_length(old_rows_json) FROM ${d} WHERE id=NEW.last_batch_id),
        retiring_count=retiring_count+(SELECT json_array_length(old_rows_json) FROM ${d} WHERE id=NEW.last_batch_id)
      WHERE id='${t.resources}'; END`);
    assertion('change_cas', 'BEFORE UPDATE', t.changes, `NOT EXISTS(SELECT 1 FROM ${d} e JOIN ${t.heads} h ON h.id=e.head_id
      WHERE e.id=NEW.last_batch_id AND e.change_id=NEW.id AND e.publication_id=NEW.publication_id AND e.scope_id=NEW.scope_id AND e.view_id=NEW.view_id
        AND e.variant_id=h.version_id AND e.id=h.last_batch_id AND OLD.state='preparing' AND OLD.revision=1 AND NEW.state='published' AND NEW.revision=2)`);
    database.run(`CREATE TRIGGER calendar_series_child_edit_variant_phase AFTER UPDATE ON ${t.changes} BEGIN
      UPDATE ${t.capacity} SET pending_count=pending_count-(SELECT json_array_length(resource_ids_json) FROM ${d} WHERE id=NEW.last_batch_id),
        current_count=current_count+(SELECT json_array_length(resource_ids_json) FROM ${d} WHERE id=NEW.last_batch_id)
      WHERE id='${t.resources}'; END`);
    assertion('view_cas', 'BEFORE UPDATE', t.views, `NEW.last_batch_id IS NOT OLD.last_batch_id AND ${editBatch('last_batch_id')} AND NOT EXISTS(SELECT 1 FROM ${d} e
      JOIN ${t.changes} p ON p.id=e.change_id AND p.state='published' AND p.last_batch_id=e.id
      WHERE e.id=NEW.last_batch_id AND e.view_id=OLD.id AND e.scope_id=OLD.scope_id AND e.series_id=OLD.series_id AND e.view_revision=OLD.revision
        AND OLD.phase='current' AND NEW.phase='current' AND NEW.publication_id IS OLD.publication_id AND NEW.cursor_json IS OLD.cursor_json
        AND NEW.child_root<>OLD.child_root AND NEW.resource_root<>OLD.resource_root)`);
    assertion('current_cas', 'BEFORE UPDATE', t.current, `${editBatch('last_batch_id')} AND NOT EXISTS(SELECT 1 FROM ${d} e
      JOIN ${t.views} v ON v.id=e.view_id AND v.last_batch_id=e.id WHERE e.id=NEW.last_batch_id AND e.series_id=OLD.id AND e.scope_id=OLD.scope_id
        AND e.owner_id=OLD.owner_id AND e.current_revision=OLD.revision AND e.pointer_revision=OLD.pointer_revision
        AND e.content_revision=OLD.content_revision AND e.exception_revision=OLD.exception_revision AND e.view_id=OLD.current_view_id
        AND NEW.current_view_id=OLD.current_view_id AND NEW.content_revision=OLD.content_revision+1 AND NEW.exception_revision=OLD.exception_revision+1)`);

    // Native materialization still closes its old partition by the complete022
    // predicate. The edit receipt uses gross additions and the bounded exact
    // withdrawal vector; view counts describe net current working rows.
    changeTrigger('batch', '911fcfb3f1cc6570aaa3f68012ddefb8693ae23d0e9c77bf8b01795c3596096f', sql => onlyWhen(sql, "NEW.origin_kind='native21'"));
    assertion('batch', 'BEFORE INSERT', t.batches, `(NEW.origin_kind='native22' OR ${editBatch('id')}) AND NOT EXISTS(
      SELECT 1 FROM ${d} e JOIN ${t.views} v ON v.id=e.view_id JOIN ${t.current} c ON c.id=e.series_id
      JOIN ${t.viewPublications} vp ON vp.id=v.publication_id AND vp.view_id=v.id AND vp.scope_id=e.scope_id AND vp.series_id=e.series_id AND vp.adoption_digest=v.adoption_digest
      JOIN calendar_series s ON s.id=e.series_id AND s.scope_id=e.scope_id AND s.published_publication_id=v.source_publication_id
      JOIN _calendar_series_generations g ON g.id=v.generation_id AND g.scope_id=e.scope_id AND g.series_id=e.series_id AND g.generation=v.source_generation
      JOIN ${t.changes} p ON p.id=e.change_id AND p.initial_batch_id=e.id AND p.last_batch_id=e.id AND p.state='published' AND p.publication_id=e.publication_id
      JOIN ${t.grants} a ON a.id=e.grant_id AND a.batch_id=e.id AND a.issuance_receipt_id=e.receipt_id AND a.kind='replace' AND a.policy_digest=g.policy_generation
      JOIN ${t.receipts} q ON q.id=e.receipt_id AND q.change_id=p.id AND q.scope_id=e.scope_id AND q.series_id=e.series_id AND q.view_id=e.view_id AND q.operation=e.operation AND q.digest=e.intent_digest
      JOIN ${t.oldMembers} m ON m.change_id=e.change_id AND m.appointment_id=e.appointment_id AND m.batch_id=e.id
      JOIN ${t.variants} x ON x.id=e.variant_id AND x.batch_id=e.id AND x.change_id=e.change_id AND x.grant_id=e.grant_id
      JOIN ${t.publications} u ON u.id=e.publication_id AND u.receipt_id=e.id AND u.change_id=e.change_id AND u.new_variant_id=x.id
      JOIN ${t.heads} h ON h.id=e.head_id AND h.version_id=x.id AND h.last_batch_id=e.id AND h.variant_version_id=x.id
      WHERE e.id=NEW.id AND e.scope_id=NEW.scope_id AND e.series_id=NEW.series_id AND e.view_id=NEW.view_id AND e.change_id=NEW.change_id
        AND NEW.origin_kind='native22' AND NEW.origin21_receipt_id IS NULL AND NEW.run_id IS NULL AND NEW.phase='publish'
        AND NEW.logical_key=e.change_id AND NEW.input_digest=e.intent_digest AND NEW.accepted_ms=q.accepted_ms AND NEW.accepted_ms=u.published_ms
        AND NEW.accepted_ms>=p.created_ms AND NEW.accepted_ms<p.expires_ms AND ${currentReasonPolicy('e')}
        AND ${currentSourceForBooking('v', 'e')} AND ${currentResourcesForBooking('e')}
        AND c.current_view_id=e.view_id AND c.scope_id=e.scope_id AND c.owner_id=e.owner_id AND s.owner_id=e.owner_id
        AND c.pointer_revision=e.pointer_revision AND c.content_revision=e.content_revision+1 AND c.exception_revision=e.exception_revision+1
        AND c.revision=e.current_revision+1 AND c.last_batch_id=e.id AND c.updated_ms=NEW.accepted_ms
        AND v.phase='current' AND v.owner_id=e.owner_id AND v.scope_id=e.scope_id AND v.series_id=e.series_id AND v.last_batch_id=e.id
        AND v.revision=e.view_revision+1 AND NEW.before_revision=e.view_revision AND NEW.after_revision=v.revision
        AND NEW.child_root=v.child_root AND NEW.resource_root=v.resource_root AND NEW.child_delta=0
        AND v.child_count=json_extract(v.receipt_base_json,'$.child_count')
        AND v.resource_count=json_extract(v.receipt_base_json,'$.resource_count')+NEW.resource_delta-json_array_length(e.old_rows_json)
        AND v.directory_count=json_extract(v.receipt_base_json,'$.directory_count')+NEW.directory_delta
        AND NEW.resource_delta=json_array_length(e.resource_ids_json)
        AND NEW.resource_delta=(SELECT count(*) FROM ${t.resources} WHERE batch_id=e.id)
        AND NEW.resource_delta=(SELECT count(*) FROM ${t.variantResources} WHERE batch_id=e.id)
        AND NEW.directory_delta=(SELECT count(*) FROM ${t.directory} WHERE batch_id=e.id)
        AND 1=(SELECT count(*) FROM ${t.grants} WHERE batch_id=e.id) AND 1=(SELECT count(*) FROM ${t.oldMembers} WHERE batch_id=e.id)
        AND 1=(SELECT count(*) FROM ${t.variants} WHERE batch_id=e.id) AND 1=(SELECT count(*) FROM ${t.heads} WHERE last_batch_id=e.id)
        AND NOT EXISTS(SELECT 1 FROM ${t.viewPublications} WHERE receipt_id=e.id)
        AND NEW.withdrawals_json IS (SELECT json_group_array(json_object('id',json_extract(value,'$.rowId'),'kind','resource')) FROM json_each(e.old_rows_json))
        AND NOT EXISTS(SELECT 1 FROM json_each(e.old_rows_json) z JOIN ${t.resources} r ON r.id=json_extract(z.value,'$.rowId'))
        AND NOT EXISTS(SELECT 1 FROM ${t.claims} WHERE change_id=e.change_id) AND NOT EXISTS(SELECT 1 FROM ${n.claims} WHERE version_id=e.old_version_id)
        AND NEW.row_count=12+2*NEW.resource_delta+NEW.directory_delta+2*(CASE WHEN e.operation='editOne.replace' THEN NEW.resource_delta ELSE 0 END)
          +json_array_length(e.old_rows_json)+json_array_length(e.retired_native_claims_json))`);
    if (database.query('PRAGMA foreign_key_check').get()) throw new CalendarError('CALENDAR_STATE_INVALID');
  })();
}

export const CALENDAR_SERIES_CHILD_EDIT_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '023', description: 'Private atomic selected child edit publication', up: migrateCalendarSeriesChildEdit,
});
