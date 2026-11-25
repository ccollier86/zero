/** Package-private SYSTEM journal for the selected022 → edit023 owner handoff.
 * This is not an opener, runtime route, physical attester, or content promotion.
 * Only a future native broker may supply evidence from actual current-schema
 * admissions. It must quiesce the predecessor, retain Fabric root/liveness and
 * the exact file binding, and call these short SYSTEM transactions under real
 * exclusive admission. A journal row alone grants no actor or edit authority. */
import type { DatabaseBindingIdentity } from '../databases/database-binding-identity';
import { createDatabaseRef } from '../databases/database-file';
import { validateDatabaseFileIdentityProof, type DatabaseFileIdentityProof } from '../databases/database-file-identity';
import { normalizeSql } from '../migrations/schema-snapshot';
import type { ReactiveDB } from '../sync/reactive-db';
import { CalendarError } from './error';
import { inspectCalendarOwnerSchema, type CalendarOwnerRecord } from './owner-schema';
import { calendarSeriesChildEditRealm as successorRealm } from './series-child-edit-realm';
import { calendarSeriesChildrenRealm as predecessorRealm } from './series-children-realm';
import { calendarHash, calendarInteger, calendarRecord, calendarScope, calendarValue } from './validation';

const JOURNAL = '_calendar_series_owner_continuity_022_023';
const PAIR = 'calendar.series.owner-continuity.022-to-023.v1';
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

const columns = [
  'id', 'transition_id', 'scope_id', 'owner_id', 'root_hash', 'from_fingerprint', 'to_fingerprint',
  'database_ref', 'instance_id', 'realm_name', 'device', 'inode', 'prepared_ms',
] as const;
const sameIdentity = columns.map(column => `NEW.${column} IS OLD.${column}`).join(' AND ');
const currentOwner = (edit: string, fingerprint: string) => `o.id=${edit}.id AND o.scope_id=${edit}.scope_id AND o.owner_id=${edit}.owner_id
    AND o.root_hash=${edit}.root_hash AND o.realm_fingerprint=${edit}.${fingerprint} AND o.established=1`;
const names = Object.freeze({ insert: `${JOURNAL}_prepare`, update: `${JOURNAL}_apply`, delete: `${JOURNAL}_retain` });
const SCHEMA: Readonly<Record<string, string>> = Object.freeze({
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
  const rows = all<{ name: string; type: string; tbl_name: string; sql: string | null }>(database,
    'SELECT name,type,tbl_name,sql FROM main.sqlite_schema WHERE name COLLATE NOCASE IN (?,?,?,?) OR tbl_name=? COLLATE NOCASE',
    JOURNAL, names.insert, names.update, names.delete, JOURNAL);
  if (!rows.length) return 'missing';
  for (const [name, sql] of Object.entries(SCHEMA)) {
    const record = rows.find(row => row.name === name);
    if (!record || record.tbl_name !== JOURNAL || record.type !== (name === JOURNAL ? 'table' : 'trigger')
      || !record.sql || normalizeSql(record.sql) !== normalizeSql(sql)) return 'invalid';
  }
  if (rows.some(row => !Object.hasOwn(SCHEMA, row.name)
    && !(row.type === 'index' && row.sql === null && row.tbl_name === JOURNAL && row.name.startsWith(`sqlite_autoindex_${JOURNAL}_`)))) return 'invalid';
  return inspectCalendarOwnerSchema(database) === 'ready' ? 'ready' : 'invalid';
}

/** Explicit SYSTEM addition. Do not call at ordinary runtime startup. */
export function installCalendarSeriesOwnerContinuitySchema(database: ReactiveDB, installAllowed: boolean): boolean {
  const state = inspectCalendarSeriesOwnerContinuitySchema(database);
  if (state === 'ready') return true;
  if (state === 'invalid') return invalid();
  if (installAllowed !== true) return false;
  return database.transaction(() => {
    const current = inspectCalendarSeriesOwnerContinuitySchema(database);
    if (current === 'ready') return true;
    if (current === 'invalid' || inspectCalendarOwnerSchema(database) === 'invalid') return invalid();
    if (inspectCalendarOwnerSchema(database) !== 'ready') throw new CalendarError('CALENDAR_NOT_READY');
    for (const ddl of Object.values(SCHEMA)) database.exec(ddl);
    if (inspectCalendarSeriesOwnerContinuitySchema(database) !== 'ready') return invalid();
    return true;
  });
}

function schemaReady(database: Reader): void {
  const state = inspectCalendarSeriesOwnerContinuitySchema(database);
  if (state === 'invalid') return invalid();
  if (state === 'missing') throw new CalendarError('CALENDAR_NOT_READY');
}

function evidence(input: unknown, realm: typeof predecessorRealm | typeof successorRealm): CalendarSeriesOwnerContinuityEvidence {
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

function successorOwner(prior: CalendarOwnerRecord): CalendarOwnerRecord {
  if (predecessorRealm.version !== '22' || successorRealm.version !== '23' || predecessorRealm.name !== successorRealm.name
    || predecessorRealm.fingerprint === successorRealm.fingerprint) return invalid();
  return Object.freeze({ ...prior, realm_fingerprint: successorRealm.fingerprint });
}
const ownerTuple = (owner: CalendarOwnerRecord) => [owner.id, owner.scope_id, owner.owner_id, owner.root_hash, owner.realm_fingerprint, owner.established] as const;
const bindingTuple = (binding: CalendarSeriesOwnerContinuityBinding) => [binding.databaseRef, binding.instanceId, binding.realmName, binding.fileIdentity.device, binding.fileIdentity.inode] as const;
function transitionId(predecessor: CalendarOwnerRecord, successor: CalendarOwnerRecord, binding: CalendarSeriesOwnerContinuityBinding): string {
  return calendarHash([PAIR, ownerTuple(predecessor), ownerTuple(successor), bindingTuple(binding)]);
}
const fullOwnerWhere = 'id=? AND scope_id=? AND owner_id=? AND root_hash=? AND realm_fingerprint=? AND established=?';
function systemMatches(database: Reader, owner: CalendarOwnerRecord): boolean {
  return get(database, `SELECT 1 FROM main._calendar_owners WHERE ${fullOwnerWhere}`, ...ownerTuple(owner)) !== null;
}

interface Row extends Record<typeof columns[number], Cell> {
  status: string;
  applied_ms: number | null;
}
function record(row: Row): CalendarSeriesOwnerContinuityRecord {
  try {
    const { owner: predecessor, binding } = evidence({ owner: { id: row.id, scope_id: row.scope_id, owner_id: row.owner_id, root_hash: row.root_hash,
      realm_fingerprint: row.from_fingerprint, established: 1 }, binding: { databaseRef: row.database_ref, instanceId: row.instance_id, realmName: row.realm_name,
      fileIdentity: { device: row.device, inode: row.inode } } }, predecessorRealm);
    const successor = successorOwner(predecessor), id = transitionId(predecessor, successor, binding), preparedMs = calendarInteger(row.prepared_ms);
    if (row.transition_id !== id || row.to_fingerprint !== successor.realm_fingerprint || !['prepared', 'applied'].includes(row.status)
      || (row.status === 'prepared') !== (row.applied_ms === null)) return invalid();
    return Object.freeze({ transitionId: id, predecessor, successor, binding,
      status: row.status as CalendarSeriesOwnerContinuityRecord['status'], preparedMs,
      appliedMs: row.applied_ms === null ? null : calendarInteger(row.applied_ms) });
  } catch { return invalid(); }
}

/** Read retained evidence for recovery. `applied` is not a live owner check. */
export function readCalendarSeriesOwnerContinuity(database: Reader, ownerDatabaseId: string): CalendarSeriesOwnerContinuityRecord | null {
  if (typeof ownerDatabaseId !== 'string' || !OWNER_ID.test(ownerDatabaseId)) return invalid();
  schemaReady(database);
  const row = get<Row>(database, `SELECT * FROM main.${JOURNAL} WHERE id=?`, ownerDatabaseId);
  return row ? record(row) : null;
}

/** Record exact predecessor-current evidence before any private migration.
 * A crash after migration resumes with read + complete, never a fabricated
 * new predecessor-current admission. The journal deliberately has no abort or
 * overwrite route when a partially migrated source might already exist. */
export function prepareCalendarSeriesOwnerContinuity(database: ReactiveDB, input: CalendarSeriesOwnerContinuityEvidence): CalendarSeriesOwnerContinuityRecord {
  const { owner: predecessor, binding } = evidence(input, predecessorRealm), successor = successorOwner(predecessor);
  const id = transitionId(predecessor, successor, binding);
  return database.transaction(() => {
    const retained = readCalendarSeriesOwnerContinuity(database, predecessor.id);
    if (retained) {
      if (retained.transitionId !== id || !systemMatches(database, retained.status === 'applied' ? successor : predecessor)) return conflict();
      return retained;
    }
    if (!systemMatches(database, predecessor)) return conflict();
    const now = calendarInteger(Date.now());
    const inserted = run(database, `INSERT INTO main.${JOURNAL} (${columns.join(',')},status,applied_ms) VALUES (${columns.map(() => '?').join(',')},'prepared',NULL)`,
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
  if (typeof id !== 'string' || !HASH.test(id)) return invalid();
  const { owner: successor, binding } = evidence(input, successorRealm);
  return database.transaction(() => {
    const retained = readCalendarSeriesOwnerContinuity(database, successor.id);
    if (!retained || retained.transitionId !== id || transitionId(retained.predecessor, successor, binding) !== id) return conflict();
    if (retained.status === 'applied') {
      if (!systemMatches(database, successor)) return conflict();
      return retained;
    }
    // Status gives the durable order. A machine clock adjustment must not
    // make an otherwise valid recovery impossible.
    const now = calendarInteger(Date.now());
    if (run(database, `UPDATE main._calendar_owners SET realm_fingerprint=? WHERE ${fullOwnerWhere}
      AND EXISTS(SELECT 1 FROM main.${JOURNAL} j WHERE j.id=_calendar_owners.id AND j.transition_id=? AND j.status='prepared')`,
    successor.realm_fingerprint, ...ownerTuple(retained.predecessor), id) !== 1) return conflict();
    if (run(database, `UPDATE main.${JOURNAL} SET status='applied',applied_ms=? WHERE id=? AND transition_id=? AND status='prepared'`, now, successor.id, id) !== 1) return conflict();
    return Object.freeze({ ...retained, status: 'applied', appliedMs: now });
  });
}
