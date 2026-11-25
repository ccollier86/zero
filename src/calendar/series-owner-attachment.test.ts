/** Genuine 022 publication and staged 024 upgrade in SQLite MEMORY. Only the
 * native authority provider is synthetic; no file/actor custody is exercised. */
import { expect, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession } from '../databases/database-read-query-capability';
import { createDatabaseRef } from '../databases/database-file';
import { defineDatabaseRealm, runDatabaseRealmCommand, type DatabaseRealm } from '../databases/database-realm';
import { Migrator } from '../migrations/migrator';
import { hashMigration } from '../migrations/schema-snapshot';
import * as schemaSnapshot from '../migrations/schema-snapshot';
import { CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_EDIT_TABLES as e } from './realm-series-child-edit-migration';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_MIGRATION, CALENDAR_SERIES_OWNER_ATTACHMENT_TABLES as a, calendarSeriesOwnerAttachmentTables } from './realm-series-owner-attachment-migration';
import { calendarSeriesChildEditRealm as inherited } from './series-child-edit-realm';
import { calendarSeriesChildrenRealm as old } from './series-children-realm';
import { readCalendarSelectedSeriesOccupancy } from './series-children-occupancy';
import { calendarSeriesMaterializationRealm as legacy } from './series-materialization-realm';
import {
  assertCalendarSeriesSelectedOwnerAttachment as assertAttachment, attachCalendarSeriesSelectedOwner as attach,
  calendarSeriesOwnerAttachmentTransitionId as transitionId, CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION as kind,
  createCalendarSeriesOwnerAttachmentAuthority as authorize, inspectCalendarSeriesOwnerAttachmentTarget as inspectTarget,
  type CalendarSeriesOwnerAttachmentAuthority, type CalendarSeriesOwnerAttachmentTransition,
} from './series-owner-attachment';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { seriesMaterializationWriterFixture as nativeFixture } from './test-support/series-materialization-writer-fixture';
import { insertMaterializationRow as insert, type MaterializationRow } from './test-support/series-materialization-fixture';
import { calendarHash, calendarJson } from './validation';

const attachCommand = 'calendar.series.child.attach.synthetic';
const tables = calendarSeriesOwnerAttachmentTables();
const notReady = { code: 'CALENDAR_NOT_READY' }, forbidden = { code: 'CALENDAR_FORBIDDEN' }, invalid = { code: 'CALENDAR_STATE_INVALID' };

function migrate(db: Database, realm: DatabaseRealm, target: '022' | '024') {
  const m = new Migrator({ database: db, dbPath: ':memory:', createBackups: false, log() {}, migrations: realm.migrations, migrationTableStages: realm.migrationTableStages });
  try { return m.run(target); } finally { m.dispose(); }
}
function fixture(options: { drain?: boolean; selected?: boolean } = {}) {
  const selected = options.selected !== false;
  const f = nativeFixture({ count: 2 }, selected ? { realm: old, install: db => { migrate(db, old, '022'); } } : undefined);
  let authority: CalendarSeriesOwnerAttachmentAuthority | undefined;
  let allowed = true, denyAfterInsert = false;
  try {
    f.begin();
    let cursor = f.projection, complete = false;
    for (let step = 0; step < 100; step++) {
      const staged = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT).step; cursor = staged.cursor;
      if (staged.progress.checkpoint.phase === 'complete') { complete = true; break; }
    }
    if (!complete) throw new Error('Synthetic native publication did not finish');
    f.prepare(); f.publish(); if (options.drain !== false) f.cleanup();
    const realm = defineDatabaseRealm({ name: inherited.name, version: '24', tables,
      migrations: [...inherited.migrations, CALENDAR_SERIES_OWNER_ATTACHMENT_MIGRATION],
      migrationTableStages: [...inherited.migrationTableStages!, { version: '024', tables }],
      writerAdmission: inherited.writerAdmission, queries: inherited.queries,
      commands: { ...inherited.commands, [attachCommand]: context => attach(context, authority!, f.snapshot.seriesId) },
    });
    const predecessor = f.ownerRecord, successor = { ...predecessor, realm_fingerprint: realm.fingerprint };
    const binding = { databaseRef: createDatabaseRef(predecessor.id), realmName: realm.name, instanceId: '00000000-0000-4000-8000-000000000012',
      fileIdentity: { device: '1234', inode: '5678' } };
    const proof: CalendarSeriesOwnerAttachmentTransition = { kind, transitionId: transitionId(predecessor, successor, binding), predecessor, successor, binding,
      status: 'applied', preparedMs: Date.now(), appliedMs: Date.now() };
    const upgrade = () => {
      const migrated = migrate(f.db, realm, '024');
      for (const [table, definition] of Object.entries(tables)) if (!f.reactive.hasTable(table)) f.reactive.defineTable(table, definition);
      return migrated;
    };
    const admit = (evidence = proof) => {
      authority = authorize({ successorRealm: realm, transition: evidence, assertTransitionCurrent(candidate) {
        if (!allowed || candidate.transitionId !== evidence.transitionId || denyAfterInsert && f.db.query(`SELECT 1 FROM ${a.attachments} LIMIT 1`).get()) {
          throw new CalendarError('CALENDAR_FORBIDDEN');
        }
        return undefined;
      } });
      return authority;
    };
    const execute = () => runDatabaseRealmCommand(realm, f.reactive, attachCommand, null) as ReturnType<typeof attach>;
    const read = (value = authority!, id = f.snapshot.seriesId) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => assertAttachment(context, value, id));
    const preflight = (value = authority!, id = f.snapshot.seriesId) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => inspectTarget(context, value, id));
    const rows = (table: string) => f.db.query(`SELECT * FROM ${table} ORDER BY id`).all();
    return { ...f, realm, upgrade, admit, execute, read, preflight, rows, proof,
      revoke() { allowed = false; }, denyAfterWrite(value: boolean) { denyAfterInsert = value; } };
  } catch (error) { f.close(); throw error; }
}

test('024 attachment seals exact 022 issuer and retained view lineage without rewriting any earlier fact', () => {
  const f = fixture();
  try {
    const historical = [c.current,c.views,c.heads,c.resources,c.viewPublications,c.batches,n.runs,n.runState,n.publications,
      'calendar_series','_calendar_series_generations','_calendar_series_grants','_calendar_series_publications','_calendar_owner'];
    const retained = () => historical.map(table => f.rows(table));
    const before = retained(), beforeHashes = old.migrations.map(hashMigration), inheritedHashes = inherited.migrations.map(hashMigration);
    expect(f.upgrade()).toEqual(['023','024']); expect(f.upgrade()).toEqual([]);
    expect(f.realm.migrations.slice(0,23).map(hashMigration)).toEqual(inheritedHashes);
    expect(f.realm.migrations.slice(0,22).map(hashMigration)).toEqual(beforeHashes);
    expect(retained()).toEqual(before); expect(f.rows(a.attachments)).toEqual([]);
    const capability = f.admit();
    expect(() => f.read(capability)).toThrow(expect.objectContaining(notReady));
    const beforePreflight = f.db.serialize(), staged = f.preflight();
    expect(staged).not.toHaveProperty('attached_ms'); expect(staged).toMatchObject({ transition_id: f.proof.transitionId, view_revision: expect.any(Number) });
    expect(f.rows(a.attachments)).toEqual([]); expect(f.db.serialize()).toEqual(beforePreflight);
    const seq = f.reactive.currentSeq, value = f.execute();
    expect(value).toMatchObject({ series_id: f.snapshot.seriesId, scope_id: f.snapshot.scopeId, purpose: 'editOne', owner_id: f.snapshot.ownerId,
      root_hash: f.snapshot.rootHash, predecessor_realm_fingerprint: old.fingerprint, successor_realm_fingerprint: f.realm.fingerprint,
      generation_id: f.snapshot.generationId, legacy_grant_id: f.snapshot.grant.grantId, legacy_authority_digest: f.snapshot.grant.authorityDigest,
      policy_digest: f.snapshot.policyGeneration, database_ref: f.proof.binding.databaseRef, instance_id: f.proof.binding.instanceId,
      transition_id: f.proof.transitionId, pointer_revision: 1, content_revision: 1 });
    expect(f.reactive.currentSeq).toBe(seq + 1); expect(f.rows(a.attachments)).toEqual([value]);
    expect(value).toMatchObject(staged); expect(f.preflight()).toEqual(value);
    expect(f.execute()).toEqual(value); expect(f.read()).toEqual(value); expect(f.reactive.currentSeq).toBe(seq + 1);
    expect(retained()).toEqual(before);
    expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    for (const sql of [`INSERT OR REPLACE INTO ${a.attachments} SELECT * FROM ${a.attachments}`, `DELETE FROM ${a.attachments}`,
      `UPDATE ${a.attachments} SET transition_id='fake'`]) expect(() => f.db.run(sql)).toThrow();
    f.revoke(); expect(() => f.read()).toThrow(expect.objectContaining(forbidden)); expect(() => f.execute()).toThrow(expect.objectContaining(forbidden));
    expect(f.rows(a.attachments)).toEqual([value]);
  } finally { f.close(); }
}, 30_000);

function rawEditPrefix(f: ReturnType<typeof fixture>, realmFingerprint: string, operation: 'editOne.replace' | 'editOne.cancel', kind: 'replace' | 'append' = 'replace') {
  const row = (sql: string) => f.db.query<MaterializationRow, []>(sql).get()!;
  const view = row(`SELECT * FROM ${c.views} WHERE phase='current'`), pointer = row(`SELECT * FROM ${c.current}`);
  const head = row(`SELECT * FROM ${c.heads} ORDER BY id LIMIT 1`), resources = f.db.query<{ id: string; resource_id: string; resource_revision: number }, [string,number]>(
    `SELECT id,resource_id,resource_revision FROM ${c.resources} WHERE head_id=? AND selection_revision=? ORDER BY resource_id`).all(String(head.id), Number(head.selection_revision));
  const resourceVector = resources.map(x => ({ id: x.resource_id, revision: x.resource_revision })), now = Date.now();
  const id = calendarHash(['synthetic-edit-attempt', operation, realmFingerprint, kind]), grantId = calendarHash(['grant', id]), receipt = calendarHash(['human', id]);
  const scope = { scope_id: f.proof.successor.scope_id, series_id: f.snapshot.seriesId, view_id: view.id };
  const owner = { owner_id: f.proof.successor.owner_id, root_hash: f.proof.successor.root_hash, realm_fingerprint: realmFingerprint };
  const shared = { resource_ids_json: calendarJson(resourceVector.map(x => x.id)), resource_vector_json: calendarJson(resourceVector), old_set_digest: calendarHash(['old',id]) };
  const declaration: MaterializationRow = { id, ...scope, ...owner, ...shared, head_id: head.id, appointment_id: head.appointment_id,
    change_id: calendarHash(['change',id]), grant_id: grantId, receipt_id: receipt, variant_id: calendarHash(['variant',id]), publication_id: calendarHash(['publication',id]),
    initiating_user_id: 'synthetic-user', operation, reason: null, lifecycle_policy_revision: operation === 'editOne.cancel' ? 1 : null,
    old_rows_json: calendarJson(resources.map(x => ({ id: x.resource_id, rowId: x.id, revision: x.resource_revision }))),
    intent_digest: calendarHash(['intent',id]), binding_digest: head.binding_digest, version_digest: calendarHash(['version',id]),
    pointer_revision: pointer.pointer_revision, content_revision: pointer.content_revision, exception_revision: pointer.exception_revision,
    current_revision: pointer.revision, view_revision: view.revision, old_version_id: head.version_id, old_child_revision: head.child_revision,
    old_selection_revision: head.selection_revision, old_exception_revision: head.child_exception_revision };
  const grant: MaterializationRow = { id: grantId, ...scope, ...owner, ...shared, kind, generation_id: view.generation_id, source_publication_id: view.source_publication_id,
    legacy_grant_id: view.legacy_grant_id, policy_digest: f.snapshot.policyGeneration, authority_digest: calendarHash(['authority',id]),
    adoption_digest: view.adoption_digest, issuance_receipt_id: kind === 'append' ? null : receipt, batch_id: id, issued_ms: now, expires_ms: now + 60000 };
  // Deliberately stop before the remaining 023 publication facts and final
  // batch. No synthetic grant or declaration outlives this temporary turn.
  const staged = new Error('synthetic admission checked');
  try { f.db.transaction(() => { if (kind === 'replace') insert(f.db, e.declarations, declaration); insert(f.db, c.grants, grant); throw staged; })(); }
  catch (error) { if (error !== staged) throw error; }
}

test('024 extends two exact SQL guards for editOne only, preserving same-realm and denying successor append', () => {
  const f = fixture();
  try {
    f.upgrade(); f.admit();
    const before = f.db.serialize();
    expect(() => rawEditPrefix(f, f.realm.fingerprint, 'editOne.replace')).toThrow('Private atomic child edit declaration');
    expect(() => rawEditPrefix(f, old.fingerprint, 'editOne.replace')).not.toThrow();
    expect(() => rawEditPrefix(f, old.fingerprint, 'editOne.replace', 'append')).not.toThrow();
    expect(f.db.serialize()).toEqual(before);
    f.execute();
    const after = f.db.serialize();
    expect(() => rawEditPrefix(f, f.realm.fingerprint, 'editOne.replace')).not.toThrow();
    expect(() => rawEditPrefix(f, f.realm.fingerprint, 'editOne.cancel')).not.toThrow();
    expect(() => rawEditPrefix(f, inherited.fingerprint, 'editOne.replace')).toThrow('Private atomic child edit declaration');
    expect(() => rawEditPrefix(f, f.realm.fingerprint, 'editOne.replace', 'append')).toThrow('Private child delegation');
    expect(f.db.serialize()).toEqual(after);
  } finally { f.close(); }
}, 30_000);

test('023 target, pending transition, distinct instance and unbranded authority cannot attach', () => {
  const f = fixture();
  try {
    f.upgrade();
    const successor = { ...f.proof.successor, realm_fingerprint: inherited.fingerprint };
    expect(() => f.admit({ ...f.proof, successor, transitionId: transitionId(f.proof.predecessor, successor, f.proof.binding) })).toThrow(expect.objectContaining(invalid));
    expect(() => f.admit({ ...f.proof, status: 'prepared', appliedMs: null })).toThrow(expect.objectContaining(notReady));
    expect(() => f.admit({ ...f.proof, binding: { ...f.proof.binding, instanceId: '00000000-0000-4000-8000-000000000013' } })).toThrow(expect.objectContaining(invalid));
    expect(() => f.read({ assertCurrent() {} } as CalendarSeriesOwnerAttachmentAuthority)).toThrow(expect.objectContaining(forbidden));
    expect(f.rows(a.attachments)).toEqual([]);
    const source = { ...f.proof.predecessor, root_hash: calendarHash('substitute-root') };
    const target = { ...f.proof.successor, root_hash: source.root_hash };
    f.admit({ ...f.proof, predecessor: source, successor: target, transitionId: transitionId(source, target, f.proof.binding) });
    expect(() => f.execute()).toThrow(expect.objectContaining(notReady));
    expect(f.rows(a.attachments)).toEqual([]);
    f.admit(); expect(() => f.read(undefined, 'definitely-not-this-series')).toThrow(expect.objectContaining(notReady));
  } finally { f.close(); }
}, 30_000);

test('realm validation does not memoize mutable descriptors or frozen shells with mutable migration pins', () => {
  const f = fixture();
  try {
    const check = (successorRealm: DatabaseRealm) => authorize({ successorRealm, transition: f.proof, assertTransitionCurrent: () => undefined });
    const mutable = { ...f.realm };
    expect(() => check(mutable)).not.toThrow(); mutable.schemaChecksum = calendarHash('wrong-schema');
    expect(() => check(mutable)).toThrow(expect.objectContaining({ code: 'CALENDAR_CONFIG_INVALID' }));
    const mutablePin = { ...f.realm.migrationChecksums[0]! }, checksums = Object.freeze([mutablePin, ...f.realm.migrationChecksums.slice(1)]);
    const frozenShell = Object.freeze({ ...f.realm, migrationChecksums: checksums });
    expect(() => check(frozenShell)).not.toThrow(); mutablePin.checksum = calendarHash('wrong-old-migration');
    expect(() => check(frozenShell)).toThrow(expect.objectContaining({ code: 'CALENDAR_CONFIG_INVALID' }));
    const snapshots = spyOn(schemaSnapshot, 'snapshotDeclaredTables');
    try {
      expect(() => check(f.realm)).not.toThrow(); expect(snapshots).toHaveBeenCalledTimes(1);
      expect(() => check(f.realm)).not.toThrow(); expect(snapshots).toHaveBeenCalledTimes(1);
    } finally { snapshots.mockRestore(); }
  } finally { f.close(); }
}, 30_000);

test('undrained claims and a revoked late authority roll back the bounded attachment', () => {
  const f = fixture({ drain: false });
  try {
    f.upgrade(); f.admit();
    const claims = f.rows(n.claims); expect(claims.length).toBeGreaterThan(0);
    const before = f.db.serialize(), seq = f.reactive.currentSeq;
    expect(() => f.execute()).toThrow(expect.objectContaining(notReady));
    expect(f.db.serialize()).toEqual(before); expect(f.reactive.currentSeq).toBe(seq);
    f.cleanup(); expect(f.rows(n.claims)).toEqual([]);
    const drained = f.db.serialize(), afterDrain = f.reactive.currentSeq;
    f.denyAfterWrite(true); expect(() => f.execute()).toThrow(expect.objectContaining(forbidden));
    expect(f.db.serialize()).toEqual(drained); expect(f.reactive.currentSeq).toBe(afterDrain);
    f.denyAfterWrite(false); expect(f.execute()).toMatchObject({ purpose: 'editOne' });
    for (const [table, field] of [[n.runState,'state'],[c.views,'phase'],[c.changes,'state']]) {
      const plan = f.db.query(`EXPLAIN QUERY PLAN SELECT id FROM ${table} WHERE ${field}=? ORDER BY id LIMIT 1`).all('preparing');
      expect(JSON.stringify(plan)).toMatch(/SEARCH.*USING COVERING INDEX/);
    }
  } finally { f.close(); }
}, 30_000);

test('an unpromoted 021 publication remains fallback, never an attachable 022 view', () => {
  const f = fixture({ selected: false });
  try {
    expect(f.realm.migrations.slice(0,21).map(hashMigration)).toEqual(legacy.migrations.map(hashMigration));
    expect(f.upgrade()).toEqual(['022','023','024']);
    expect(f.rows(c.current)).toEqual([]); expect(f.rows(c.views)).toEqual([]); expect(f.rows(a.attachments)).toEqual([]);
    expect(() => f.admit()).toThrow(expect.objectContaining(invalid));
    const predecessor = { ...f.proof.predecessor, realm_fingerprint: old.fingerprint };
    f.admit({ ...f.proof, predecessor, transitionId: transitionId(predecessor, f.proof.successor, f.proof.binding) });
    expect(() => f.execute()).toThrow(expect.objectContaining(notReady));
    const start = Date.parse('2030-01-01T10:00:00.000Z');
    const occupancy = withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), context => readCalendarSelectedSeriesOccupancy(context, {
      scopeId: f.snapshot.scopeId, resourceIds: f.resources, occupiedStartMs: start, occupiedEndMs: start + 3_600_000, nowMs: Date.now(),
    }));
    expect(occupancy.currentConflict).toBe(true);
    expect(f.db.query(`SELECT ranges_ready FROM ${c.state} WHERE id='application'`).get()).toEqual({ ranges_ready: 0 });
    expect(f.rows(n.publications)).toHaveLength(1);
  } finally { f.close(); }
}, 30_000);
