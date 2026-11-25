/** Pure coordinator checks and SQLite MEMORY admission; no file is created. */
import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { resolve } from 'node:path';
import { createExistingPlatformSQLiteService } from '../persistence/platform-sqlite';
import { DatabaseCoordinator, assertDatabaseCoordinatorExistingFilePreparationOwner } from './database-coordinator';
import type { DatabaseCoordinatorEntry } from './database-coordinator-entry';
import { DatabaseCoordinatorEntryFactory } from './database-coordinator-entry-factory';
import { DatabaseError } from './database-error';
import * as files from './database-file';
import * as admission from './database-open-admission';
import { DATABASE_FILE_PLACEMENT_POLICY, type DatabasePlacementPolicy } from './database-placement';
import { defineDatabaseRealm } from './database-realm';

const realm = defineDatabaseRealm({ name: 'synthetic-known-file', version: '1', tables: { owners: { id: 'TEXT PRIMARY KEY', owner_id: 'TEXT NOT NULL' } } });
const id = files.normalizeDatabaseId('synthetic-known-file');
const databaseRef = files.createDatabaseRef(id), instanceId = '00000000-0000-4000-8000-000000000001';
const fileIdentity = { device: '12', inode: '34' };
const pin = { fileIdentity, databaseRef, instanceId, realmName: realm.name };
const root = resolve('/dev/null/zero-known-file-test');
const requiredOwner = { table: 'owners', id: 'application', equals: { owner_id: 'synthetic-owner' } } as const;
const prepare = { schema: 'prepare', row: requiredOwner } as const;

function factory(openAdmission: admission.DatabaseOpenAdmissionResolver, placementPolicy: DatabasePlacementPolicy = DATABASE_FILE_PLACEMENT_POLICY) {
  const opened: DatabaseCoordinatorEntry[] = [];
  const runtime = new DatabaseCoordinatorEntryFactory({
    rootDirectory: () => root, realmName: realm.name, realm, openAdmission, placementPolicy,
    maxDatabaseFiles: 1, maxQueuedPerDatabase: 8, maxQueuedTotal: 8, now: Date.now, observability: null,
    assertOwnedRootCurrent() {}, queuedOperations: () => 0, incrementQueuedOperations() {}, decrementQueuedOperations() {},
    async openEntry(entry) { opened.push(entry); }, emit() {},
  });
  return { runtime, opened };
}

test('exact cold-file proof is detached, file-only, and not part of actor IPC open admission', () => {
  const original = { ...pin, fileIdentity: { ...pin.fileIdentity } };
  const normalized = admission.normalizeDatabaseExistingFilePin(original, databaseRef, realm.name);
  original.fileIdentity.inode = '35';
  expect(normalized).toEqual(pin);
  expect(Object.isFrozen(normalized.fileIdentity)).toBe(true);
  for (const bad of [{ ...pin, databaseRef: files.createDatabaseRef('other') }, { ...pin, realmName: 'other' },
    { ...pin, instanceId: 'invalid' }, { ...pin, fileIdentity: { inode: '34' } }, { ...pin, path: root }]) {
    expect(() => admission.normalizeDatabaseExistingFilePin(bad, databaseRef, realm.name))
      .toThrow(expect.objectContaining({ code: 'DATABASE_CONFIG_INVALID' }));
  }
  expect(() => admission.normalizeDatabaseOpenAdmission({ ...prepare, existingFilePin: pin }, realm))
    .toThrow(expect.objectContaining({ code: 'DATABASE_CONFIG_INVALID' }));
  expect(admission.databaseOpenAdmissionRequiresExistingFile(prepare)).toBe(true);
  expect(admission.databaseOpenAdmissionRequiresExistingFile({ schema: 'current' })).toBe(true);
  expect(admission.databaseOpenAdmissionRequiresExistingFile({ schema: 'prepare', row: { ...requiredOwner, allowMissing: true } })).toBe(false);
  expect(admission.databaseOpenAdmissionRequiresExistingFile({ schema: 'prepare' })).toBe(false);
  expect(() => admission.assertDatabaseExistingFilePinMatches(pin, normalized)).not.toThrow();
  for (const [before, after] of [[undefined, pin], [pin, undefined], [pin, original]] as const) {
    expect(() => admission.assertDatabaseExistingFilePinMatches(before, after))
      .toThrow(expect.objectContaining({ code: 'DATABASE_SCHEMA_MISMATCH' }));
  }
});

test('pinned factory proves expected inode and binding readonly before actor startup, with no writable fallback', () => {
  const inspected = spyOn(admission, 'inspectDatabaseBindingIdentityWithAdmission');
  const ordinary = spyOn(files, 'prepareExistingDatabaseFile').mockImplementation(() => { throw new Error('forbidden physical prepare'); });
  const provision = spyOn(files, 'prepareDatabaseFileWithCreationAdmission').mockImplementation(() => { throw new Error('forbidden physical create'); });
  const { runtime, opened } = factory(() => prepare);
  try {
    for (const reason of ['inode', 'instance'] as const) {
      inspected.mockImplementationOnce(() => { throw new DatabaseError('DATABASE_SCHEMA_MISMATCH', reason); });
      expect(() => runtime.createExisting(id, 0, pin)).toThrow(expect.objectContaining({ code: 'DATABASE_SCHEMA_MISMATCH' }));
      expect(opened).toHaveLength(0);
    }
    inspected.mockReturnValueOnce({ databaseRef, instanceId, realmName: realm.name });
    const entry = runtime.createExisting(id, 0, pin)!;
    expect(inspected).toHaveBeenCalledTimes(3);
    expect(inspected).toHaveBeenLastCalledWith({ filePath: files.resolveDatabaseFile(root, id).path,
      fileIdentity, databaseRef, realm, admission: prepare, instanceId });
    expect(opened).toEqual([entry]);
    expect(entry).toMatchObject({ fileIdentity, bindingIdentity: { databaseRef, instanceId, realmName: realm.name }, existingFilePin: pin, openAdmission: prepare });
    expect(ordinary).not.toHaveBeenCalled();
    expect(provision).not.toHaveBeenCalled();
    expect(runtime.managedDatabaseFiles).toBe(0);
  } finally { provision.mockRestore(); ordinary.mockRestore(); inspected.mockRestore(); }
});

test('loose owner admission, hot placement and unstarted root owners cannot admit pinned preparation', async () => {
  const inspect = spyOn(admission, 'inspectDatabaseBindingIdentityWithAdmission').mockImplementation(() => { throw new Error('physical inspection is forbidden'); });
  const coordinator = new DatabaseCoordinator({ rootDirectory: root, realm, createExecutor() { throw new Error('not started'); } });
  try {
    for (const value of [factory(() => undefined), factory(() => ({ ...prepare, row: { ...requiredOwner, allowMissing: true } })),
      factory(() => prepare, { default: 'hot', hot: { maxBytes: 16 * 1024 * 1024, durability: 'on-write' } })]) {
      expect(() => value.runtime.createExisting(id, 0, pin)).toThrow(expect.objectContaining({ code: 'DATABASE_CONFIG_INVALID' }));
      expect(value.opened).toHaveLength(0);
    }
    expect(() => assertDatabaseCoordinatorExistingFilePreparationOwner(coordinator, { rootDirectory: root, realmFingerprint: realm.fingerprint }))
      .toThrow(expect.objectContaining({ code: 'DATABASE_CLOSED', outcome: 'not-started' }));
    expect(() => assertDatabaseCoordinatorExistingFilePreparationOwner(Object.create(DatabaseCoordinator.prototype), { rootDirectory: root, realmFingerprint: realm.fingerprint }))
      .toThrow(expect.objectContaining({ code: 'DATABASE_CONFIG_INVALID', outcome: 'not-started' }));
    expect(inspect).not.toHaveBeenCalled();
  } finally { inspect.mockRestore(); await coordinator.close(); }
});

test('existing-only SQLite service will not create a parent or fall back to a different placement', () => {
  const mkdir = spyOn(fs, 'mkdirSync').mockImplementation(() => { throw new Error('creating any directory is forbidden'); });
  let invoked = false;
  const check = () => { invoked = true; };
  try {
    expect(() => createExistingPlatformSQLiteService({ mode: 'file', path: resolve(root, 'missing.sqlite') }, check))
      .toThrow(expect.objectContaining({ code: 'DATABASE_OPEN_FAILED', outcome: 'not-started' }));
    expect(() => createExistingPlatformSQLiteService({ mode: 'ephemeral' }, check)).toThrow(TypeError);
    expect(mkdir).not.toHaveBeenCalled();
    expect(invoked).toBe(false);
  } finally { mkdir.mockRestore(); }
});

test('prepare admission refuses a mismatched actual binding before any MEMORY mutation', () => {
  const db = new Database(':memory:');
  try {
    db.run('PRAGMA temp_store=MEMORY');
    db.run(`CREATE TABLE _zero_database_binding_v1 (
      singleton INTEGER NOT NULL PRIMARY KEY CHECK(singleton=1), format_version INTEGER NOT NULL CHECK(format_version=1),
      database_ref TEXT NOT NULL CHECK(length(database_ref)=64), instance_id TEXT NOT NULL CHECK(length(instance_id)=36),
      realm_name TEXT NOT NULL CHECK(length(realm_name) BETWEEN 1 AND 128)
    ) WITHOUT ROWID`);
    db.run('INSERT INTO _zero_database_binding_v1 VALUES(1,1,?,?,?)', [databaseRef, instanceId, realm.name]);
    for (const op of ['insert', 'update', 'delete']) db.run(`CREATE TRIGGER _zero_database_binding_${op}_guard_v1 BEFORE ${op} ON _zero_database_binding_v1
      BEGIN SELECT RAISE(ABORT,'zero database binding is immutable'); END`);
    db.run('CREATE TABLE owners(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL)');
    db.run('INSERT INTO owners VALUES(?,?)', ['application', 'synthetic-owner']);
    db.run('PRAGMA query_only=ON');
    const bytes = db.serialize(), selected = { database: db, realm, admission: prepare, databaseRef, instanceId };
    admission.assertDatabaseOpenAdmission(selected);
    for (const candidate of [{ ...selected, instanceId: '00000000-0000-4000-8000-000000000002' },
      { ...selected, databaseRef: files.createDatabaseRef('other') }, { ...selected, realm: defineDatabaseRealm({ name: 'different', version: '1', tables: realm.tables }) }]) {
      expect(() => admission.assertDatabaseOpenAdmission(candidate)).toThrow(expect.objectContaining({ code: 'DATABASE_SCHEMA_MISMATCH' }));
    }
    expect(db.serialize()).toEqual(bytes);
  } finally { db.close(); }
});
