/** Installation-only, core 019 → managed 033. No request-facing entrypoint,
 * no owner bind, no application commands and no permission to recreate a file. */
import { Database } from 'bun:sqlite';
import { assertDatabaseFileAuthorityCommitAdmission } from '../databases/database-authority-commit-guard';
import { readDatabaseBindingIdentity } from '../databases/database-binding-identity';
import { createDatabaseCommitAuthority } from '../databases/database-commit-authority';
import { assertDatabaseCoordinatorExistingFilePreparationOwner, DatabaseCoordinator } from '../databases/database-coordinator';
import { canonicalDatabaseRootIdentity, createDatabaseRef, resolveDatabaseFile } from '../databases/database-file';
import { openDatabaseFileIdentityGuard, sameDatabaseFileIdentity, type DatabaseFileIdentityGuard } from '../databases/database-file-identity';
import { assertDatabaseOpenAdmission, normalizeDatabaseExistingFilePin, type DatabaseExistingFilePin } from '../databases/database-open-admission';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseRealm } from '../databases/database-realm';
import { assertDatabaseRealmMigrationSource } from '../databases/database-realm-migration-tables';
import { normalizeSql } from '../migrations/schema-snapshot';
import type { ReactiveDB } from '../sync/reactive-db';
import { withReactiveDBCommitAdmission } from '../sync/reactive-db-commit-admission';
import { CalendarError } from './error';
import { CALENDAR_CORE_019_FINGERPRINT } from './integration-historical-realms';
import type { CalendarIntegrationWakeCatalog } from './integration-wake-catalog';
import { managedCalendarRealm as target } from './managed-realm';
import type { CalendarOwnerRecord } from './owner-schema';
import { calendarRealm as core } from './realm';
import { assertCalendarOwnerRecord, type CalendarRuntimeOptions } from './runtime';
import { calendarHash } from './validation';

const TABLE = '_calendar_managed_adoptions';
const immutable = ['id','scope_id','owner_id','root_hash','from_fingerprint','to_fingerprint','database_ref','instance_id','device','inode','prepared_ms'];
const schema = {
  [TABLE]: `CREATE TABLE ${TABLE} (
    id TEXT PRIMARY KEY NOT NULL REFERENCES _calendar_owners(id), scope_id TEXT NOT NULL, owner_id TEXT NOT NULL,
    root_hash TEXT NOT NULL, from_fingerprint TEXT NOT NULL, to_fingerprint TEXT NOT NULL,
    database_ref TEXT NOT NULL, instance_id TEXT NOT NULL, device TEXT NOT NULL, inode TEXT NOT NULL,
    prepared_ms INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('prepared','applied')), applied_ms INTEGER,
    CHECK((status='prepared')=(applied_ms IS NULL)))`,
  calendar_managed_adoption_apply: `CREATE TRIGGER calendar_managed_adoption_apply BEFORE UPDATE ON ${TABLE}
    WHEN OLD.status<>'prepared' OR NEW.status<>'applied' OR ${immutable.map(k => 'NEW.' + k + ' IS NOT OLD.' + k).join(' OR ')}
    BEGIN SELECT RAISE(ABORT,'Invalid Calendar adoption transition'); END`,
  calendar_managed_adoption_retain: `CREATE TRIGGER calendar_managed_adoption_retain BEFORE DELETE ON ${TABLE}
    BEGIN SELECT RAISE(ABORT,'Calendar adoption evidence is retained'); END`,
};
type Journal = Omit<CalendarOwnerRecord, 'realm_fingerprint' | 'established'> & {
  from_fingerprint: string; to_fingerprint: string; database_ref: string; instance_id: string;
  device: string; inode: string; status: 'prepared' | 'applied'; prepared_ms: number; applied_ms: number | null;
};
function invalid(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function unavailable(): never { throw new CalendarError('CALENDAR_NOT_READY'); }
export function hasJournal(system: Pick<ReactiveDB, 'prepare'>) {
  const found = system.prepare("SELECT name,sql FROM sqlite_schema WHERE (tbl_name=? COLLATE NOCASE OR name LIKE 'calendar_managed_adoption_%') AND sql IS NOT NULL LIMIT 4")
    .all(TABLE) as Array<{ name: string; sql: string }>;
  if (!found.length) return false;
  if (found.length !== Object.keys(schema).length || found.some(row => !Object.hasOwn(schema, row.name)
    || normalizeSql(row.sql) !== normalizeSql(schema[row.name as keyof typeof schema]!))) invalid();
  return true;
}
export function journal(system: Pick<ReactiveDB, 'prepare'>, owner: CalendarOwnerRecord) {
  const row = system.prepare(`SELECT * FROM ${TABLE} WHERE id=?`).get(owner.id) as Journal | null;
  if (!row) return null;
  if (owner.established !== 1 || row.id !== owner.id || row.scope_id !== owner.scope_id || row.owner_id !== owner.owner_id
    || row.root_hash !== owner.root_hash || row.from_fingerprint !== core.fingerprint || row.to_fingerprint !== target.fingerprint
    || (row.status === 'prepared' ? row.applied_ms !== null || owner.realm_fingerprint !== row.from_fingerprint
      : row.status !== 'applied' || !Number.isSafeInteger(row.applied_ms) || owner.realm_fingerprint !== row.to_fingerprint)) invalid();
  return { status: row.status, pin: normalizeDatabaseExistingFilePin({ databaseRef: row.database_ref, realmName: target.name,
    instanceId: row.instance_id, fileIdentity: { device: row.device, inode: row.inode } }, createDatabaseRef(owner.id), target.name) };
}

/** Recovery must finish under explicit setup authority. A partially upgraded
 * installation must not reopen under an older application in the meantime. */
export function assertCalendarManagedOwnerContinuity(system: ReactiveDB, records: CalendarOwnerRecord[], realm: DatabaseRealm) {
  const installed = hasJournal(system);
  for (const owner of records) {
    if (owner.realm_fingerprint === target.fingerprint && realm.fingerprint !== target.fingerprint) unavailable();
    if (!installed) continue;
    const proof = journal(system, owner);
    if (proof && (proof.status !== 'applied' || realm.fingerprint !== target.fingerprint)) unavailable();
  }
}

function row(owner: CalendarOwnerRecord) {
  return { table: '_calendar_owner', id: 'application', equals: { owner_id: owner.owner_id, scope_id: owner.scope_id } };
}
function inspect(path: string, file: DatabaseFileIdentityGuard, owner: CalendarOwnerRecord,
  purpose: 'start' | 'resume' | 'verify', previous?: DatabaseExistingFilePin) {
  const databaseRef = createDatabaseRef(owner.id);
  file.assertCurrent();
  if (previous && !sameDatabaseFileIdentity(file.proof, previous.fileIdentity)) invalid();
  const database = new Database(path, { readonly: true, strict: true });
  try {
    database.run('PRAGMA query_only=ON');
    file.assertCurrent();
    const result = database.transaction(() => {
      const identity = readDatabaseBindingIdentity(database, databaseRef, core.name);
      if (previous && identity.instanceId !== previous.instanceId) invalid();
      const pin = Object.freeze({ ...identity, fileIdentity: file.proof });
      const realm = purpose === 'start' ? core : target;
      const attest = (schema: 'current' | 'prepare') => assertDatabaseOpenAdmission({
        database, realm, admission: { schema, row: row(owner) }, databaseRef, instanceId: identity.instanceId,
      });
      if (purpose !== 'resume') {
        attest('current');
        return { pin, ready: purpose === 'verify' };
      }
      // Only a prior SYSTEM prepare on the same instance and inode admits a
      // failed migration or an intermediate exact stage of the managed ledger.
      if (!previous) invalid();
      attest('prepare');
      const applied = assertDatabaseRealmMigrationSource(database, target.migrationTableStages!, target.migrations);
      if (applied < core.migrations.length || applied > target.migrations.length) invalid();
      if (applied === target.migrations.length) attest('current');
      return { pin, ready: applied === target.migrations.length };
    }).deferred();
    file.assertCurrent();
    return result;
  } finally { database.close(true); }
}

/** Before the normal coordinator starts, serially migrate only established
 * 019 files. No SYSTEM transaction spans an actor wait. Each owner settles
 * independently so a later failure cannot erase earlier adoption evidence. */
export async function prepareCalendarManagedOwners(options: CalendarRuntimeOptions, records: CalendarOwnerRecord[],
  wakes: CalendarIntegrationWakeCatalog, signal: AbortSignal) {
  const { config, authority, system, series, persistence } = options;
  if (config.prepareExisting !== true || options.installAllowed !== true || series?.profile !== 'managed-v1'
    || !authority.actorContext || !persistence.defaultActorEntrypoint || core.fingerprint !== CALENDAR_CORE_019_FINGERPRINT
    || target.name !== core.name || target.version !== '33' || series.transport.writerPolicy.realmFingerprint !== target.fingerprint) unavailable();
  signal.throwIfAborted();
  const rootDirectory = canonicalDatabaseRootIdentity(config.rootDirectory), rootHash = calendarHash(rootDirectory);
  const installed = hasJournal(system);
  const pending: CalendarOwnerRecord[] = [];
  for (const owner of records) {
    assertCalendarOwnerRecord(owner, rootHash, target.fingerprint, true);
    if (installed) journal(system, owner);
    if (owner.realm_fingerprint === target.fingerprint) continue;
    if (owner.established !== 1 || owner.realm_fingerprint !== core.fingerprint) unavailable();
    pending.push(owner);
  }
  if (!pending.length) return;
  let admitted: CalendarOwnerRecord | undefined;
  const coordinator = new DatabaseCoordinator({
    rootDirectory, realm: target, createExecutor: persistence.createExecutor, readers: false,
    placement: { default: 'file', hot: null }, sqlite: { synchronous: 'FULL' }, maxDatabases: 1,
    maxDatabaseFiles: config.maxDatabaseFiles, sweepIntervalMs: false, operationTimeoutMs: 30_000,
    requireCommitAuthority: true, actorAuthorityContext: authority.actorContext, authorityCommitCoordinator: authority.coordinator,
    writerPolicy: cloneDatabaseSerializableValue(series.transport.writerPolicy),
    openAdmission(id) {
      if (!admitted || admitted.id !== id) unavailable();
      return { schema: 'prepare', row: row(admitted) };
    },
  });
  try {
    coordinator.start();
    for (const owner of pending) {
      const path = resolveDatabaseFile(rootDirectory, owner.id).path;
      const file = openDatabaseFileIdentityGuard(path, { access: 'read' });
      try {
        const guard = () => {
          signal.throwIfAborted();
          assertDatabaseFileAuthorityCommitAdmission(system, authority.coordinator);
          assertDatabaseCoordinatorExistingFilePreparationOwner(coordinator, { rootDirectory, realmFingerprint: target.fingerprint });
          if (calendarHash(canonicalDatabaseRootIdentity(config.rootDirectory)) !== rootHash) invalid();
          file.assertCurrent();
          const live = system.prepare('SELECT * FROM _calendar_owners WHERE id=?').get(owner.id);
          if (!live || calendarHash(live) !== calendarHash(owner)) invalid();
        };
        guard();
        const prior = hasJournal(system) ? journal(system, owner) : null;
        const source = inspect(path, file, owner, prior ? 'resume' : 'start', prior?.pin);
        const { pin } = source;
        const assertPrepared = () => {
          guard();
          const current = journal(system, owner);
          if (!current || current.status !== 'prepared' || calendarHash(current.pin) !== calendarHash(pin)) invalid();
        };
        if (!prior) await withReactiveDBCommitAdmission(system, () => system.transaction(() => {
          guard();
          if (!hasJournal(system)) for (const statement of Object.values(schema)) system.exec(statement);
          if (!hasJournal(system) || journal(system, owner)) invalid();
          const created = system.prepare(`INSERT INTO ${TABLE} (${immutable.join(',')},status,applied_ms)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,'prepared',NULL)`).run(owner.id, owner.scope_id, owner.owner_id, rootHash,
              core.fingerprint, target.fingerprint, pin.databaseRef, pin.instanceId, pin.fileIdentity.device, pin.fileIdentity.inode, Date.now());
          if (created.changes !== 1) invalid();
          assertPrepared();
        }), { signal });
        assertPrepared();
        if (!source.ready) {
          // Re-open and re-attest after the exclusive SYSTEM admission wait.
          // Fabric additionally checks the pin on its actual existing-only open.
          inspect(path, file, owner, prior ? 'resume' : 'start', pin);
          admitted = owner;
          const permit = createDatabaseCommitAuthority(authority.coordinator, owner.id, () => { assertPrepared(); return undefined; });
          const lease = await coordinator.acquireExisting(owner.id, { existingFilePin: pin, commitAuthority: permit });
          if (!lease) invalid();
          try { assertPrepared(); } finally { lease.release(); }
          if (!await coordinator.evict(owner.id)) unavailable();
          admitted = undefined;
        }
        assertPrepared();
        inspect(path, file, owner, 'verify', pin);
        await withReactiveDBCommitAdmission(system, () => system.transaction(() => {
          assertPrepared();
          const now = Date.now();
          const updated = system.prepare(`UPDATE _calendar_owners SET realm_fingerprint=?
            WHERE id=? AND scope_id=? AND owner_id=? AND root_hash=? AND realm_fingerprint=? AND established=1`)
            .run(target.fingerprint, owner.id, owner.scope_id, owner.owner_id, rootHash, core.fingerprint);
          if (updated.changes !== 1 || system.prepare(`UPDATE ${TABLE} SET status='applied',applied_ms=?
            WHERE id=? AND status='prepared'`).run(now, owner.id).changes !== 1) invalid();
          const successor = { ...owner, realm_fingerprint: target.fingerprint };
          if (journal(system, successor)?.status !== 'applied') invalid();
          wakes.seedEstablishedInTransaction(successor, now);
          file.assertCurrent();
        }), { signal });
      } finally { file.release(); }
    }
  } finally { await coordinator.close(); }
}
