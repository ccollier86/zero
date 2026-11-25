/** Package-private SYSTEM journals for fixed selected022 owner handoffs.
 * This is not an opener, runtime route, physical attester, or content promotion.
 * Only a future native broker may supply evidence from actual current-schema
 * admissions. It must quiesce the predecessor, retain Fabric root/liveness and
 * the exact file binding, and call these short SYSTEM transactions under real
 * exclusive admission. A journal row alone grants no actor or edit authority. */
import { AUTH_AUTHORITY_REVISION_TABLE, inspectAuthAuthorityRevisionSchema, readAuthAuthorityRevision } from '../auth/auth-authority-revision';
import type { DatabaseBindingIdentity } from '../databases/database-binding-identity';
import { createDatabaseRef } from '../databases/database-file';
import { validateDatabaseFileIdentityProof, type DatabaseFileIdentityProof } from '../databases/database-file-identity';
import type { DatabaseRealm } from '../databases/database-realm';
import { normalizeSql } from '../migrations/schema-snapshot';
import type { ReactiveDB } from '../sync/reactive-db';
import { CalendarError } from './error';
import { inspectCalendarOwnerSchema, type CalendarOwnerRecord } from './owner-schema';
import { calendarSeriesAdoptedEditRealm as adoptedSuccessor } from './series-adopted-edit-realm';
import { calendarSeriesChildEditRealm as successorRealm } from './series-child-edit-realm';
import { calendarSeriesChildrenRealm as predecessorRealm } from './series-children-realm';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION, type CalendarSeriesOwnerAttachmentTransition } from './series-owner-attachment';
import { calendarHash, calendarInteger, calendarJson, calendarRecord, calendarScope, calendarValue } from './validation';

const LEGACY_JOURNAL = '_calendar_series_owner_continuity_022_023';
const ADOPTED_JOURNAL = '_calendar_series_owner_continuity_022_024';
type Journal = typeof LEGACY_JOURNAL | typeof ADOPTED_JOURNAL;
const pair = (journal: Journal) => journal === ADOPTED_JOURNAL ? CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION : 'calendar.series.owner-continuity.022-to-023.v1';
const target = (journal: Journal) => journal === ADOPTED_JOURNAL ? adoptedSuccessor : successorRealm;
const OWNER_ID = /^calendar:[0-9a-f]{64}$/u;
const OWNER = /^cal_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const INSTANCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const MAX = Number.MAX_SAFE_INTEGER;

export interface CalendarSeriesOwnerContinuityBinding extends DatabaseBindingIdentity {
  readonly fileIdentity: DatabaseFileIdentityProof;
}

/** This is data from a trusted native caller, not an attestation API. A file
 * path or owner row supplied by an app, request, or prior receipt is not proof.
 * The caller must attest the named realm is current on this exact binding. */
export interface CalendarSeriesOwnerContinuityEvidence {
  readonly owner: CalendarOwnerRecord;
  readonly binding: CalendarSeriesOwnerContinuityBinding;
}

export interface CalendarSeriesOwnerContinuityRecord {
  readonly transitionId: string;
  readonly predecessor: CalendarOwnerRecord;
  readonly successor: CalendarOwnerRecord;
  readonly binding: CalendarSeriesOwnerContinuityBinding;
  readonly status: 'prepared' | 'applied';
  readonly preparedMs: number;
  readonly appliedMs: number | null;
}

export type CalendarSeriesAdoptedOwnerContinuityPrepared = CalendarSeriesOwnerContinuityRecord & { readonly status: 'prepared'; readonly appliedMs: null };
export type CalendarSeriesAdoptedOwnerContinuityApplied = CalendarSeriesOwnerAttachmentTransition & { readonly status: 'applied'; readonly appliedMs: number };
export type CalendarSeriesAdoptedOwnerContinuityRecord = CalendarSeriesAdoptedOwnerContinuityPrepared | CalendarSeriesAdoptedOwnerContinuityApplied;

const columns = [
  'id', 'transition_id', 'scope_id', 'owner_id', 'root_hash', 'from_fingerprint', 'to_fingerprint',
  'database_ref', 'instance_id', 'realm_name', 'device', 'inode', 'prepared_ms',
] as const;
const sameIdentity = columns.map(column => `NEW.${column} IS OLD.${column}`).join(' AND ');
const currentOwner = (edit: string, fingerprint: string) => `o.id=${edit}.id AND o.scope_id=${edit}.scope_id AND o.owner_id=${edit}.owner_id
    AND o.root_hash=${edit}.root_hash AND o.realm_fingerprint=${edit}.${fingerprint} AND o.established=1`;
function journalSchema(JOURNAL: Journal) {
  const names = Object.freeze({ insert: `${JOURNAL}_prepare`, update: `${JOURNAL}_apply`, delete: `${JOURNAL}_retain` });
  const schema: Readonly<Record<string, string>> = Object.freeze({
  [JOURNAL]: `CREATE TABLE ${JOURNAL} (
    id TEXT PRIMARY KEY NOT NULL REFERENCES _calendar_owners(id),
    transition_id TEXT NOT NULL UNIQUE CHECK(length(transition_id)=64 AND transition_id NOT GLOB '*[^a-f0-9]*'),
    scope_id TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263)),
    owner_id TEXT NOT NULL CHECK(length(owner_id)=40 AND substr(owner_id,1,4)='cal_'),
    root_hash TEXT NOT NULL CHECK(length(root_hash)=64 AND root_hash NOT GLOB '*[^a-f0-9]*'),
    from_fingerprint TEXT NOT NULL CHECK(length(from_fingerprint)=71 AND substr(from_fingerprint,1,7)='sha256:' AND substr(from_fingerprint,8) NOT GLOB '*[^a-f0-9]*'),
    to_fingerprint TEXT NOT NULL CHECK(length(to_fingerprint)=71 AND substr(to_fingerprint,1,7)='sha256:' AND substr(to_fingerprint,8) NOT GLOB '*[^a-f0-9]*' AND to_fingerprint<>from_fingerprint),
    database_ref TEXT NOT NULL CHECK(length(database_ref)=64 AND database_ref NOT GLOB '*[^a-f0-9]*'),
    instance_id TEXT NOT NULL CHECK(length(instance_id)=36), realm_name TEXT NOT NULL CHECK(length(realm_name) BETWEEN 1 AND 128),
    device TEXT NOT NULL CHECK(length(device) BETWEEN 1 AND 20 AND device NOT GLOB '*[^0-9]*'),
    inode TEXT NOT NULL CHECK(length(inode) BETWEEN 1 AND 20 AND inode NOT GLOB '*[^0-9]*'),
    status TEXT NOT NULL CHECK(status IN ('prepared','applied')),
    prepared_ms INTEGER NOT NULL CHECK(typeof(prepared_ms)='integer' AND prepared_ms BETWEEN 0 AND ${MAX}),
    applied_ms INTEGER CHECK((status='prepared' AND applied_ms IS NULL) OR (status='applied' AND typeof(applied_ms)='integer' AND applied_ms BETWEEN 0 AND ${MAX}))
  )`,
  [names.insert]: `CREATE TRIGGER ${names.insert} BEFORE INSERT ON ${JOURNAL} WHEN NEW.status<>'prepared'
    OR EXISTS(SELECT 1 FROM ${JOURNAL} WHERE id=NEW.id OR transition_id=NEW.transition_id)
    OR NOT EXISTS(SELECT 1 FROM _calendar_owners o WHERE ${currentOwner('NEW', 'from_fingerprint')})
    BEGIN SELECT RAISE(ABORT,'Private Calendar owner continuity preparation is inconsistent'); END`,
  [names.update]: `CREATE TRIGGER ${names.update} BEFORE UPDATE ON ${JOURNAL} WHEN NOT (${sameIdentity})
    OR OLD.status<>'prepared' OR NEW.status<>'applied'
    OR NOT EXISTS(SELECT 1 FROM _calendar_owners o WHERE ${currentOwner('NEW', 'to_fingerprint')})
    BEGIN SELECT RAISE(ABORT,'Private Calendar owner continuity application is inconsistent'); END`,
  [names.delete]: `CREATE TRIGGER ${names.delete} BEFORE DELETE ON ${JOURNAL}
    BEGIN SELECT RAISE(ABORT,'Private Calendar owner continuity evidence is retained'); END`,
  });
  return Object.freeze({ names, schema });
}
const schemas = Object.freeze({ [LEGACY_JOURNAL]: journalSchema(LEGACY_JOURNAL), [ADOPTED_JOURNAL]: journalSchema(ADOPTED_JOURNAL) });

type Reader = Pick<ReactiveDB, 'prepare'>;
type Cell = string | number | null;
function invalid(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function conflict(): never { throw new CalendarError('CALENDAR_REVISION_CONFLICT', 'not-committed'); }
function all<T>(database: Reader, sql: string, ...args: Cell[]): T[] {
  const statement = database.prepare(sql);
  try { return statement.all(...args) as T[]; } finally { statement.finalize(); }
}
function get<T>(database: Reader, sql: string, ...args: Cell[]): T | null {
  const statement = database.prepare(sql);
  try { return statement.get(...args) as T | null; } finally { statement.finalize(); }
}
function run(database: Reader, sql: string, ...args: Cell[]): number {
  const statement = database.prepare(sql);
  try { return statement.run(...args).changes; } finally { statement.finalize(); }
}

/** Exact versioned schema admission; an atomic install has no partial state
 * to adopt. Unknown objects targeting the journal are not silently retained. */
export function inspectCalendarSeriesOwnerContinuitySchema(database: Reader): 'ready' | 'missing' | 'invalid' {
  return inspectJournalSchema(database, LEGACY_JOURNAL);
}

export function inspectCalendarSeriesAdoptedOwnerContinuitySchema(database: Reader): 'ready' | 'missing' | 'invalid' {
  return inspectJournalSchema(database, ADOPTED_JOURNAL);
}

function inspectJournalSchema(database: Reader, JOURNAL: Journal): 'ready' | 'missing' | 'invalid' {
  const { names, schema } = schemas[JOURNAL];
  const rows = all<{ name: string; type: string; tbl_name: string; sql: string | null }>(database,
    'SELECT name,type,tbl_name,sql FROM main.sqlite_schema WHERE name COLLATE NOCASE IN (?,?,?,?) OR tbl_name=? COLLATE NOCASE',
    JOURNAL, names.insert, names.update, names.delete, JOURNAL);
  if (!rows.length) return 'missing';
  for (const [name, sql] of Object.entries(schema)) {
    const record = rows.find(row => row.name === name);
    if (!record || record.tbl_name !== JOURNAL || record.type !== (name === JOURNAL ? 'table' : 'trigger')
      || !record.sql || normalizeSql(record.sql) !== normalizeSql(sql)) return 'invalid';
  }
  if (rows.some(row => !Object.hasOwn(schema, row.name)
    && !(row.type === 'index' && row.sql === null && row.tbl_name === JOURNAL && row.name.startsWith(`sqlite_autoindex_${JOURNAL}_`)))) return 'invalid';
  return inspectCalendarOwnerSchema(database) === 'ready' ? 'ready' : 'invalid';
}

/** Explicit SYSTEM addition. Do not call at ordinary runtime startup. */
export function installCalendarSeriesOwnerContinuitySchema(database: ReactiveDB, installAllowed: boolean): boolean {
  return installJournalSchema(database, installAllowed, LEGACY_JOURNAL);
}

export function installCalendarSeriesAdoptedOwnerContinuitySchema(database: ReactiveDB, installAllowed: boolean): boolean {
  return installJournalSchema(database, installAllowed, ADOPTED_JOURNAL);
}

function installJournalSchema(database: ReactiveDB, installAllowed: boolean, journal: Journal): boolean {
  const state = inspectJournalSchema(database, journal);
  if (state === 'ready') return true;
  if (state === 'invalid') return invalid();
  if (installAllowed !== true) return false;
  return database.transaction(() => {
    const current = inspectJournalSchema(database, journal);
    if (current === 'ready') return true;
    if (current === 'invalid' || inspectCalendarOwnerSchema(database) === 'invalid') return invalid();
    if (inspectCalendarOwnerSchema(database) !== 'ready') throw new CalendarError('CALENDAR_NOT_READY');
    if (journal === ADOPTED_JOURNAL) assertGuardianClock(database);
    for (const ddl of Object.values(schemas[journal].schema)) database.exec(ddl);
    if (inspectJournalSchema(database, journal) !== 'ready') return invalid();
    return true;
  });
}

function schemaReady(database: Reader, journal: Journal): void {
  const state = inspectJournalSchema(database, journal);
  if (state === 'invalid') return invalid();
  if (state === 'missing') throw new CalendarError('CALENDAR_NOT_READY');
}

function assertGuardianClock(database: Reader): number {
  const state = inspectAuthAuthorityRevisionSchema(database);
  if (state === 'missing') throw new CalendarError('CALENDAR_NOT_READY');
  if (state !== 'ready') return invalid();
  const row = get<{ revision: number; storage: string }>(database,
    `SELECT revision,typeof(revision) AS storage FROM main.${AUTH_AUTHORITY_REVISION_TABLE} WHERE singleton=1`);
  if (!row || row.storage !== 'integer' || !Number.isSafeInteger(row.revision) || row.revision < 0
    || row.revision >= MAX || readAuthAuthorityRevision(database) !== row.revision) return invalid();
  return row.revision;
}

/** Offline preflight, never used on the hot edit path. A recovered prepared
 * journal must still be publishable before its physical preparation resumes. */
export function assertCalendarSeriesAdoptedOwnerContinuityCanPublish(database: Reader): void {
  assertGuardianClock(database);
}

function assertNoOtherJournalRow(database: Reader, journal: Journal, ownerId: string): void {
  const other = journal === ADOPTED_JOURNAL ? LEGACY_JOURNAL : ADOPTED_JOURNAL;
  const state = inspectJournalSchema(database, other);
  if (state === 'invalid') return invalid();
  if (state === 'ready' && get(database, `SELECT 1 FROM main.${other} WHERE id=?`, ownerId)) return conflict();
}

/** Offline recovery rechecks that no other fixed handoff owns this scope. */
export function assertCalendarSeriesOwnerContinuityExclusive(database: Reader, ownerId: string): void {
  assertNoOtherJournalRow(database, LEGACY_JOURNAL, ownerId);
}

export function assertCalendarSeriesAdoptedOwnerContinuityExclusive(database: Reader, ownerId: string): void {
  assertNoOtherJournalRow(database, ADOPTED_JOURNAL, ownerId);
}

function evidence(input: unknown, realm: DatabaseRealm): CalendarSeriesOwnerContinuityEvidence {
  try {
    const e = calendarRecord(calendarValue(input), ['owner','binding']);
    const o = calendarRecord(e.owner, ['id','scope_id','owner_id','root_hash','realm_fingerprint','established']);
    const b = calendarRecord(e.binding, ['databaseRef','instanceId','realmName','fileIdentity']);
    const scope = calendarScope(o.scope_id), id = 'calendar:' + calendarHash(scope);
    if (o.id !== id || typeof o.owner_id !== 'string' || !OWNER.test(o.owner_id)
      || typeof o.root_hash !== 'string' || !HASH.test(o.root_hash) || o.realm_fingerprint !== realm.fingerprint
      || o.established !== 1 || b.databaseRef !== createDatabaseRef(id) || typeof b.instanceId !== 'string' || !INSTANCE.test(b.instanceId)
      || b.realmName !== realm.name) return invalid();
    return Object.freeze({ owner: Object.freeze({ id, scope_id: scope, owner_id: o.owner_id, root_hash: o.root_hash, realm_fingerprint: realm.fingerprint, established: 1 }),
      binding: Object.freeze({ databaseRef: createDatabaseRef(id), instanceId: b.instanceId, realmName: realm.name,
        fileIdentity: validateDatabaseFileIdentityProof(b.fileIdentity) }) });
  } catch { return invalid(); }
}

function successorOwner(prior: CalendarOwnerRecord, journal: Journal): CalendarOwnerRecord {
  const realm = target(journal);
  if (predecessorRealm.version !== '22' || realm.version !== (journal === ADOPTED_JOURNAL ? '24' : '23') || predecessorRealm.name !== realm.name
    || predecessorRealm.fingerprint === realm.fingerprint) return invalid();
  return Object.freeze({ ...prior, realm_fingerprint: realm.fingerprint });
}
const ownerTuple = (owner: CalendarOwnerRecord) => [owner.id, owner.scope_id, owner.owner_id, owner.root_hash, owner.realm_fingerprint, owner.established] as const;
const bindingTuple = (binding: CalendarSeriesOwnerContinuityBinding) => [binding.databaseRef, binding.instanceId, binding.realmName, binding.fileIdentity.device, binding.fileIdentity.inode] as const;
function transitionId(predecessor: CalendarOwnerRecord, successor: CalendarOwnerRecord, binding: CalendarSeriesOwnerContinuityBinding, journal: Journal): string {
  return calendarHash([pair(journal), ownerTuple(predecessor), ownerTuple(successor), bindingTuple(binding)]);
}
const fullOwnerWhere = 'id=? AND scope_id=? AND owner_id=? AND root_hash=? AND realm_fingerprint=? AND established=?';
function systemMatches(database: Reader, owner: CalendarOwnerRecord): boolean {
  return get(database, `SELECT 1 FROM main._calendar_owners WHERE ${fullOwnerWhere}`, ...ownerTuple(owner)) !== null;
}

interface Row extends Record<typeof columns[number], Cell> {
  status: string;
  applied_ms: number | null;
}
function record(row: Row, journal: Journal): CalendarSeriesOwnerContinuityRecord {
  try {
    const { owner: predecessor, binding } = evidence({ owner: { id: row.id, scope_id: row.scope_id, owner_id: row.owner_id, root_hash: row.root_hash,
      realm_fingerprint: row.from_fingerprint, established: 1 }, binding: { databaseRef: row.database_ref, instanceId: row.instance_id, realmName: row.realm_name,
      fileIdentity: { device: row.device, inode: row.inode } } }, predecessorRealm);
    const successor = successorOwner(predecessor, journal), id = transitionId(predecessor, successor, binding, journal), preparedMs = calendarInteger(row.prepared_ms);
    if (row.transition_id !== id || row.to_fingerprint !== successor.realm_fingerprint || !['prepared', 'applied'].includes(row.status)
      || (row.status === 'prepared') !== (row.applied_ms === null)) return invalid();
    return Object.freeze({ transitionId: id, predecessor, successor, binding,
      status: row.status as CalendarSeriesOwnerContinuityRecord['status'], preparedMs,
      appliedMs: row.applied_ms === null ? null : calendarInteger(row.applied_ms) });
  } catch { return invalid(); }
}

/** Read retained evidence for recovery. `applied` is not a live owner check. */
export function readCalendarSeriesOwnerContinuity(database: Reader, ownerDatabaseId: string): CalendarSeriesOwnerContinuityRecord | null {
  return readJournal(database, ownerDatabaseId, LEGACY_JOURNAL);
}

function adoptedRecord(found: CalendarSeriesOwnerContinuityRecord): CalendarSeriesAdoptedOwnerContinuityRecord {
  if (found.status === 'prepared' && found.appliedMs === null) return Object.freeze({ ...found, status: 'prepared', appliedMs: null });
  if (found.status === 'applied' && found.appliedMs !== null) return Object.freeze({ ...found,
    kind: CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION, status: 'applied', appliedMs: found.appliedMs });
  return invalid();
}

export function readCalendarSeriesAdoptedOwnerContinuity(database: Reader, ownerDatabaseId: string): CalendarSeriesAdoptedOwnerContinuityRecord | null {
  const found = readJournal(database, ownerDatabaseId, ADOPTED_JOURNAL);
  return found && adoptedRecord(found);
}

function readJournal(database: Reader, ownerDatabaseId: string, journal: Journal): CalendarSeriesOwnerContinuityRecord | null {
  if (typeof ownerDatabaseId !== 'string' || !OWNER_ID.test(ownerDatabaseId)) return invalid();
  schemaReady(database, journal);
  const row = get<Row>(database, `SELECT * FROM main.${journal} WHERE id=?`, ownerDatabaseId);
  return row ? record(row, journal) : null;
}

/** Check the exact installed schema once at 024 runtime admission. Thereafter
 * one indexed journal point lookup and one indexed owner predicate share a SQL
 * snapshot. A missing journal is legitimate for a freshly created 024 owner;
 * an installed but inconsistent or prepared row must never become authority. */
export function createCalendarSeriesAdoptedOwnerContinuityProofReader(database: Reader):
  (owner: CalendarOwnerRecord, expected?: CalendarSeriesOwnerAttachmentTransition) => CalendarSeriesAdoptedOwnerContinuityApplied | null {
  const state = inspectCalendarSeriesAdoptedOwnerContinuitySchema(database);
  if (state === 'invalid') return invalid();
  return (owner, expected) => {
    if (!OWNER_ID.test(owner.id)) return invalid();
    const row = state === 'ready' && get<Row & { system_current: number }>(database, `SELECT j.*,
      EXISTS(SELECT 1 FROM main._calendar_owners o WHERE ${currentOwner('j', 'to_fingerprint')}) AS system_current
      FROM main.${ADOPTED_JOURNAL} j WHERE j.id=?`, owner.id);
    if (!row) {
      if (expected !== undefined) return conflict();
      return null;
    }
    const proof = adoptedRecord(record(row, ADOPTED_JOURNAL));
    if (proof.status !== 'applied' || row.system_current !== 1 || calendarJson(ownerTuple(owner)) !== calendarJson(ownerTuple(proof.successor))
      || (expected !== undefined && calendarJson(expected) !== calendarJson(proof))) return conflict();
    return proof;
  };
}

/** Record exact predecessor-current evidence before any private migration.
 * A crash after migration resumes with read + complete, never a fabricated
 * new predecessor-current admission. The journal deliberately has no abort or
 * overwrite route when a partially migrated source might already exist. */
export function prepareCalendarSeriesOwnerContinuity(database: ReactiveDB, input: CalendarSeriesOwnerContinuityEvidence): CalendarSeriesOwnerContinuityRecord {
  return prepareJournal(database, input, LEGACY_JOURNAL);
}

export function prepareCalendarSeriesAdoptedOwnerContinuity(database: ReactiveDB, input: CalendarSeriesOwnerContinuityEvidence): CalendarSeriesAdoptedOwnerContinuityRecord {
  return adoptedRecord(prepareJournal(database, input, ADOPTED_JOURNAL));
}

function prepareJournal(database: ReactiveDB, input: CalendarSeriesOwnerContinuityEvidence, journal: Journal): CalendarSeriesOwnerContinuityRecord {
  const { owner: predecessor, binding } = evidence(input, predecessorRealm), successor = successorOwner(predecessor, journal);
  const id = transitionId(predecessor, successor, binding, journal);
  return database.transaction(() => {
    const retained = readJournal(database, predecessor.id, journal);
    assertNoOtherJournalRow(database, journal, predecessor.id);
    if (retained) {
      if (retained.transitionId !== id || !systemMatches(database, retained.status === 'applied' ? successor : predecessor)) return conflict();
      return retained;
    }
    if (!systemMatches(database, predecessor)) return conflict();
    if (journal === ADOPTED_JOURNAL) assertGuardianClock(database);
    const now = calendarInteger(Date.now());
    const inserted = run(database, `INSERT INTO main.${journal} (${columns.join(',')},status,applied_ms) VALUES (${columns.map(() => '?').join(',')},'prepared',NULL)`,
      predecessor.id, id, predecessor.scope_id, predecessor.owner_id, predecessor.root_hash, predecessor.realm_fingerprint, successor.realm_fingerprint,
      ...bindingTuple(binding), now);
    if (inserted !== 1) return invalid();
    return Object.freeze({ transitionId: id, predecessor, successor, binding, status: 'prepared', preparedMs: now, appliedMs: null });
  });
}

/** Atomically settle the exact SYSTEM old tuple and prepared journal row.
 * The caller supplies actual successor-current evidence, not merely migration
 * success or a staged marker. It must keep the physical proof current through
 * this SYSTEM turn. The method performs no independent cross-file locking. */
export function completeCalendarSeriesOwnerContinuity(database: ReactiveDB, id: string, input: CalendarSeriesOwnerContinuityEvidence): CalendarSeriesOwnerContinuityRecord {
  return completeJournal(database, id, input, LEGACY_JOURNAL);
}

export function completeCalendarSeriesAdoptedOwnerContinuity(database: ReactiveDB, id: string, input: CalendarSeriesOwnerContinuityEvidence): CalendarSeriesAdoptedOwnerContinuityApplied {
  const result = adoptedRecord(completeJournal(database, id, input, ADOPTED_JOURNAL));
  if (result.status !== 'applied') return invalid();
  return result;
}

function completeJournal(database: ReactiveDB, id: string, input: CalendarSeriesOwnerContinuityEvidence, journal: Journal): CalendarSeriesOwnerContinuityRecord {
  if (typeof id !== 'string' || !HASH.test(id)) return invalid();
  const { owner: successor, binding } = evidence(input, target(journal));
  return database.transaction(() => {
    const retained = readJournal(database, successor.id, journal);
    if (!retained || retained.transitionId !== id || transitionId(retained.predecessor, successor, binding, journal) !== id) return conflict();
    assertNoOtherJournalRow(database, journal, successor.id);
    if (retained.status === 'applied') {
      if (!systemMatches(database, successor)) return conflict();
      return retained;
    }
    // Status gives the durable order. A machine clock adjustment must not
    // make an otherwise valid recovery impossible.
    const now = calendarInteger(Date.now());
    const authorityRevision = journal === ADOPTED_JOURNAL ? assertGuardianClock(database) : null;
    if (run(database, `UPDATE main._calendar_owners SET realm_fingerprint=? WHERE ${fullOwnerWhere}
      AND EXISTS(SELECT 1 FROM main.${journal} j WHERE j.id=_calendar_owners.id AND j.transition_id=? AND j.status='prepared')`,
    successor.realm_fingerprint, ...ownerTuple(retained.predecessor), id) !== 1) return conflict();
    if (run(database, `UPDATE main.${journal} SET status='applied',applied_ms=? WHERE id=? AND transition_id=? AND status='prepared'`, now, successor.id, id) !== 1) return conflict();
    // Same SYSTEM transaction and exclusive admission as the full owner CAS.
    // Cached actors compare this actual Guardian stamp at their SQLite commit.
    if (authorityRevision !== null && (run(database, `UPDATE main.${AUTH_AUTHORITY_REVISION_TABLE}
      SET revision=revision+1 WHERE singleton=1 AND typeof(revision)='integer' AND revision=?`, authorityRevision) !== 1
      || readAuthAuthorityRevision(database) !== authorityRevision + 1)) return conflict();
    return Object.freeze({ ...retained, status: 'applied', appliedMs: now });
  });
}
