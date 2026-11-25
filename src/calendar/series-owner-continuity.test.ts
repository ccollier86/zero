/** Real SQLite SYSTEM MEMORY only. Evidence is synthetic data, never a claim
 * about a physical file, actor generation, root lease or Guardian fence. */
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { installAuthAuthorityRevision, readAuthAuthorityRevision } from '../auth/auth-authority-revision';
import { createDatabaseRef } from '../databases/database-file';
import { createReactiveDB } from '../sync/reactive-db';
import { installCalendarOwnerSchema } from './owner-schema';
import { calendarSeriesAdoptedEditRealm } from './series-adopted-edit-realm';
import { calendarSeriesChildEditRealm } from './series-child-edit-realm';
import { calendarSeriesChildrenRealm } from './series-children-realm';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION, calendarSeriesOwnerAttachmentTransitionId } from './series-owner-attachment';
import {
  completeCalendarSeriesAdoptedOwnerContinuity as completeAdopted, createCalendarSeriesAdoptedOwnerContinuityProofReader as proofReader,
  inspectCalendarSeriesAdoptedOwnerContinuitySchema as inspectAdopted, installCalendarSeriesAdoptedOwnerContinuitySchema as installAdopted,
  prepareCalendarSeriesAdoptedOwnerContinuity as prepareAdopted, readCalendarSeriesAdoptedOwnerContinuity as readAdopted,
  completeCalendarSeriesOwnerContinuity as complete, inspectCalendarSeriesOwnerContinuitySchema as inspect,
  installCalendarSeriesOwnerContinuitySchema as install, prepareCalendarSeriesOwnerContinuity as prepare,
  readCalendarSeriesOwnerContinuity as read, type CalendarSeriesOwnerContinuityEvidence as Evidence,
} from './series-owner-continuity';
import { calendarHash } from './validation';

const journal = '_calendar_series_owner_continuity_022_023';
const adoptedJournal = '_calendar_series_owner_continuity_022_024';
const state = { code: 'CALENDAR_STATE_INVALID' }, cas = { code: 'CALENDAR_REVISION_CONFLICT' };
function owner(scope = 'tenant:synthetic-continuity'): Evidence {
  const id = 'calendar:' + calendarHash(scope);
  return { owner: { id, scope_id: scope, owner_id: 'cal_00000000-0000-4000-8000-000000000001', root_hash: calendarHash('synthetic-root'),
    realm_fingerprint: calendarSeriesChildrenRealm.fingerprint, established: 1 },
  binding: { databaseRef: createDatabaseRef(id), realmName: calendarSeriesChildrenRealm.name, instanceId: '00000000-0000-4000-8000-000000000002',
    fileIdentity: { device: '1234', inode: '5678' } } };
}
function successor(input: Evidence): Evidence {
  return { ...input, owner: { ...input.owner, realm_fingerprint: calendarSeriesChildEditRealm.fingerprint } };
}
function adoptedSuccessor(input: Evidence): Evidence {
  return { ...input, owner: { ...input.owner, realm_fingerprint: calendarSeriesAdoptedEditRealm.fingerprint } };
}
function fixture({ installed = true, source = owner() } = {}) {
  const db = createReactiveDB({ mode: 'memory' });
  try {
    installCalendarOwnerSchema(db, true);
    const o = source.owner;
    db.prepare('INSERT INTO _calendar_owners VALUES(?,?,?,?,?,?)').run(o.id, o.scope_id, o.owner_id, o.root_hash, o.realm_fingerprint, o.established);
    if (installed) expect(install(db, true)).toBe(true);
    return { db, source, target: successor(source), current: () => db.prepare('SELECT * FROM _calendar_owners WHERE id=?').get(o.id), close: () => db.dispose() };
  } catch (error) { db.dispose(); throw error; }
}

test('continuity installation is explicit, additive and exact on populated SYSTEM', () => {
  const f = fixture({ installed: false });
  try {
    const schema = () => f.db.prepare("SELECT type,name,sql FROM main.sqlite_schema WHERE tbl_name='_calendar_owners' ORDER BY name").all();
    const before = schema();
    expect(inspect(f.db)).toBe('missing');
    expect(install(f.db, false)).toBe(false);
    expect(() => read(f.db, f.source.owner.id)).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_READY' }));
    expect(() => prepare(f.db, f.source)).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_READY' }));
    expect(schema()).toEqual(before);
    expect(install(f.db, true)).toBe(true);
    expect(install(f.db, true)).toBe(true);
    expect(install(f.db, false)).toBe(true);
    expect(schema()).toEqual(before);
    expect(f.current()).toEqual(f.source.owner);
    expect(read(f.db, f.source.owner.id)).toBeNull();
    expect(inspect(f.db)).toBe('ready');
  } finally { f.close(); }
});

test('exact prepare, resume from a reopened SQLite MEMORY image, atomic settlement and replay', () => {
  const f = fixture();
  try {
    const staged = prepare(f.db, f.source);
    expect(staged).toMatchObject({ status: 'prepared', predecessor: f.source.owner, successor: f.target.owner, binding: f.source.binding, appliedMs: null });
    expect(f.current()).toEqual(f.source.owner);
    expect(prepare(f.db, f.source)).toEqual(staged);
    expect(Object.isFrozen(staged.binding.fileIdentity)).toBe(true);
    expect(Object.isFrozen(staged.predecessor)).toBe(true);
    const native = Database.deserialize(f.db.getRawDatabase().serialize(), { strict: true });
    try {
      const reopened = createReactiveDB({ database: native, ownsDatabase: false });
      try {
        expect(read(reopened, f.source.owner.id)).toEqual(staged);
        const applied = complete(reopened, staged.transitionId, f.target);
        expect(applied).toMatchObject({ ...staged, status: 'applied', appliedMs: expect.any(Number) });
        expect(reopened.prepare('SELECT * FROM _calendar_owners WHERE id=?').get(f.source.owner.id)).toEqual(f.target.owner);
        expect(read(reopened, f.source.owner.id)).toEqual(applied);
        expect(complete(reopened, staged.transitionId, f.target)).toEqual(applied);
        expect(prepare(reopened, f.source)).toEqual(applied);
        expect(f.current()).toEqual(f.source.owner);
        expect(f.db.prepare(`SELECT status FROM ${journal}`).get()).toEqual({ status: 'prepared' });
      } finally { reopened.dispose(); }
    } finally { native.close(); }
  } finally { f.close(); }
});

test('fixed package pair and exact durable file witness reject substitutions without journal changes', () => {
  const f = fixture();
  try {
    for (const malformed of [
      f.target,
      { ...f.source, owner: { ...f.source.owner, scope_id: 'tenant:another' } },
      { ...f.source, owner: { ...f.source.owner, root_hash: 'not-a-root' } },
      { ...f.source, owner: { ...f.source.owner, established: 0 } },
      { ...f.source, binding: { ...f.source.binding, databaseRef: createDatabaseRef('calendar:someone-else') } },
      { ...f.source, binding: { ...f.source.binding, realmName: 'wrong' } },
      { ...f.source, binding: { ...f.source.binding, fileIdentity: { device: '00', inode: '1' } } },
    ]) expect(() => prepare(f.db, malformed)).toThrow(expect.objectContaining(state));
    expect(read(f.db, f.source.owner.id)).toBeNull();
    const staged = prepare(f.db, f.source);
    const withBinding = (binding: Partial<Evidence['binding']>): Evidence => ({ ...f.target, binding: { ...f.target.binding, ...binding } });
    for (const different of [
      withBinding({ fileIdentity: { device: '1234', inode: '5679' } }), // exact copied database, different file
      withBinding({ fileIdentity: { device: '1235', inode: '5678' } }),
      withBinding({ instanceId: '00000000-0000-4000-8000-000000000003' }),
      { ...f.target, owner: { ...f.target.owner, root_hash: calendarHash('another-root') } },
      { ...f.target, owner: { ...f.target.owner, owner_id: 'cal_00000000-0000-4000-8000-000000000004' } },
      successor(owner('tenant:other')),
    ]) expect(() => complete(f.db, staged.transitionId, different)).toThrow(expect.objectContaining(cas));
    expect(() => complete(f.db, calendarHash('not-this-transition'), f.target)).toThrow(expect.objectContaining(cas));
    expect(() => complete(f.db, staged.transitionId, f.source)).toThrow(expect.objectContaining(state));
    expect(() => prepare(f.db, { ...f.source, binding: { ...f.source.binding, fileIdentity: { device: '1234', inode: '5679' } } })).toThrow(expect.objectContaining(cas));
    expect(read(f.db, f.source.owner.id)).toEqual(staged);
    expect(f.current()).toEqual(f.source.owner);
  } finally { f.close(); }
});

test('complete compares every predecessor SYSTEM field and does not infer adoption from a successor fingerprint', () => {
  const substitutions = {
    scope_id: 'tenant:synthetic-retargeted', owner_id: 'cal_00000000-0000-4000-8000-000000000008',
    root_hash: calendarHash('changed-root'), realm_fingerprint: calendarSeriesChildEditRealm.fingerprint, established: 0,
  };
  for (const [field, value] of Object.entries(substitutions)) {
    const f = fixture();
    try {
      const staged = prepare(f.db, f.source);
      f.db.prepare(`UPDATE _calendar_owners SET ${field}=? WHERE id=?`).run(value, f.source.owner.id);
      const changed = { ...f.source.owner, [field]: value };
      expect(f.current()).toEqual(changed);
      expect(() => complete(f.db, staged.transitionId, f.target)).toThrow(expect.objectContaining(cas));
      expect(() => prepare(f.db, f.source)).toThrow(expect.objectContaining(cas));
      expect(read(f.db, f.source.owner.id)).toEqual(staged);
      expect(f.current()).toEqual(changed);
    } finally { f.close(); }
  }
  const f = fixture({ source: successor(owner()) });
  try {
    expect(() => complete(f.db, calendarHash('missing-transition'), f.source)).toThrow(expect.objectContaining(cas));
    expect(() => prepare(f.db, owner())).toThrow(expect.objectContaining(cas));
    expect(read(f.db, f.source.owner.id)).toBeNull();
  } finally { f.close(); }
});

test('owner fingerprint and journal publication settle or roll back together; applied not current is not replay success', () => {
  const f = fixture();
  try {
    const staged = prepare(f.db, f.source), abort = new Error('synthetic SYSTEM transaction interruption');
    expect(() => f.db.transaction(() => {
      expect(complete(f.db, staged.transitionId, f.target).status).toBe('applied');
      expect(f.current()).toEqual(f.target.owner);
      throw abort;
    })).toThrow(abort);
    expect(f.current()).toEqual(f.source.owner);
    expect(read(f.db, f.source.owner.id)).toEqual(staged);
    const applied = complete(f.db, staged.transitionId, f.target);
    f.db.prepare('UPDATE _calendar_owners SET established=0 WHERE id=?').run(f.source.owner.id);
    expect(read(f.db, f.source.owner.id)).toEqual(applied);
    expect(() => complete(f.db, staged.transitionId, f.target)).toThrow(expect.objectContaining(cas));
    expect(() => prepare(f.db, f.source)).toThrow(expect.objectContaining(cas));
  } finally { f.close(); }
});

test('SYSTEM CAS and journal reads cannot be diverted through temporary names', () => {
  const f = fixture();
  try {
    f.db.exec('CREATE TEMP TABLE _calendar_owners AS SELECT * FROM main._calendar_owners');
    f.db.exec(`CREATE TEMP TABLE ${journal} AS SELECT * FROM main.${journal}`);
    const staged = prepare(f.db, f.source);
    const applied = complete(f.db, staged.transitionId, f.target);
    expect(read(f.db, f.source.owner.id)).toEqual(applied);
    expect(f.db.prepare('SELECT * FROM main._calendar_owners').get()).toEqual(f.target.owner);
    expect(f.db.prepare('SELECT * FROM temp._calendar_owners').get()).toEqual(f.source.owner);
    expect(f.db.prepare(`SELECT * FROM temp.${journal}`).get()).toBeNull();
  } finally { f.close(); }
});

test('journal facts cannot be recreated, edited, deleted, or adopted from a drifted schema', () => {
  const f = fixture();
  try {
    const staged = prepare(f.db, f.source);
    for (const sql of [
      `INSERT OR REPLACE INTO ${journal} SELECT * FROM ${journal}`,
      `UPDATE ${journal} SET status='applied',applied_ms=prepared_ms`,
      `UPDATE ${journal} SET inode='3333'`,
      `DELETE FROM ${journal}`,
    ]) expect(() => f.db.exec(sql)).toThrow();
    expect(read(f.db, f.source.owner.id)).toEqual(staged);
    expect(f.current()).toEqual(f.source.owner);
    f.db.exec(`CREATE INDEX synthetic_drift ON ${journal}(inode)`);
    expect(inspect(f.db)).toBe('invalid');
    expect(() => install(f.db, true)).toThrow(expect.objectContaining(state));
    expect(() => complete(f.db, staged.transitionId, f.target)).toThrow(expect.objectContaining(state));
    expect(f.db.prepare(`SELECT status FROM ${journal}`).get()).toEqual({ status: 'prepared' });
    expect(f.current()).toEqual(f.source.owner);
  } finally { f.close(); }
  const db = createReactiveDB({ mode: 'memory' });
  try {
    db.exec('CREATE TABLE _calendar_owners (id TEXT PRIMARY KEY, retained TEXT)');
    const schema = () => db.prepare("SELECT sql FROM main.sqlite_schema WHERE name='_calendar_owners'").get();
    const before = schema();
    expect(() => install(db, true)).toThrow(expect.objectContaining(state));
    expect(schema()).toEqual(before);
    expect(inspect(db)).toBe('missing');
  } finally { db.dispose(); }
});

test('direct 022→024 uses its fixed transition domain, exact live proof, and one Guardian revision change', () => {
  const f = fixture();
  try {
    const target = adoptedSuccessor(f.source);
    expect(proofReader(f.db)(target.owner)).toBeNull();
    expect(installAdopted(f.db, false)).toBe(false);
    expect(() => installAdopted(f.db, true)).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_READY' }));
    expect(inspectAdopted(f.db)).toBe('missing');
    installAuthAuthorityRevision(f.db);
    expect(installAdopted(f.db, true)).toBe(true);
    expect(proofReader(f.db)(target.owner)).toBeNull();
    expect(readAuthAuthorityRevision(f.db)).toBe(0);
    const pending = prepareAdopted(f.db, f.source);
    expect(pending).toMatchObject({ status: 'prepared', appliedMs: null,
      transitionId: calendarSeriesOwnerAttachmentTransitionId(f.source.owner, target.owner, target.binding) });
    expect(readAdopted(f.db, f.source.owner.id)).toEqual(pending);
    expect(read(f.db, f.source.owner.id)).toBeNull();
    expect(() => prepare(f.db, f.source)).toThrow(expect.objectContaining(cas));
    expect(() => proofReader(f.db)(target.owner)).toThrow(expect.objectContaining(cas));
    expect(() => completeAdopted(f.db, pending.transitionId, f.target)).toThrow(expect.objectContaining(state));
    expect(readAuthAuthorityRevision(f.db)).toBe(0);
    const sql: string[] = [];
    const reader = proofReader({ prepare(source) { sql.push(source); return f.db.prepare(source); } });
    expect(sql.some(statement => statement.includes('sqlite_schema'))).toBe(true);
    sql.length = 0;
    const applied = completeAdopted(f.db, pending.transitionId, target);
    expect(applied).toEqual({ ...pending, kind: CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION, status: 'applied', appliedMs: applied.appliedMs });
    expect(Number.isSafeInteger(applied.appliedMs)).toBe(true);
    expect(f.current()).toEqual(target.owner);
    expect(readAuthAuthorityRevision(f.db)).toBe(1);
    expect(reader(target.owner, applied)).toEqual(applied);
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain(`FROM main.${adoptedJournal} j WHERE j.id=?`);
    expect(sql[0]).not.toContain('sqlite_schema');
    expect(() => reader(target.owner, { ...applied, preparedMs: applied.preparedMs + 1 })).toThrow(expect.objectContaining(cas));
    expect(() => reader({ ...target.owner, root_hash: calendarHash('retargeted') })).toThrow(expect.objectContaining(cas));
    expect(() => reader(adoptedSuccessor(owner('tenant:fresh')).owner, applied)).toThrow(expect.objectContaining(cas));
    expect(reader(adoptedSuccessor(owner('tenant:fresh')).owner)).toBeNull();
    expect(completeAdopted(f.db, pending.transitionId, target)).toEqual(applied);
    expect(prepareAdopted(f.db, f.source)).toEqual(applied);
    expect(readAuthAuthorityRevision(f.db)).toBe(1);
    f.db.prepare('UPDATE main._calendar_owners SET established=0 WHERE id=?').run(target.owner.id);
    expect(readAdopted(f.db, target.owner.id)).toEqual(applied);
    expect(() => reader(target.owner, applied)).toThrow(expect.objectContaining(cas));
    f.db.exec(`CREATE INDEX adopted_journal_untrusted_index ON ${adoptedJournal}(device)`);
    expect(() => proofReader(f.db)).toThrow(expect.objectContaining(state));
  } finally { f.close(); }
});

test('024 owner CAS, applied journal and the real Guardian stamp roll back together', () => {
  const f = fixture();
  try {
    const target = adoptedSuccessor(f.source), abort = new Error('Synthetic transaction lost before commit');
    installAuthAuthorityRevision(f.db); installAdopted(f.db, true);
    const pending = prepareAdopted(f.db, f.source);
    expect(() => f.db.transaction(() => {
      expect(completeAdopted(f.db, pending.transitionId, target).status).toBe('applied');
      expect(f.current()).toEqual(target.owner);
      expect(readAuthAuthorityRevision(f.db)).toBe(1);
      throw abort;
    })).toThrow(abort);
    expect(readAuthAuthorityRevision(f.db)).toBe(0);
    expect(f.current()).toEqual(f.source.owner);
    expect(readAdopted(f.db, target.owner.id)).toEqual(pending);
    f.db.prepare('UPDATE main._auth_authority_revision SET revision=? WHERE singleton=1').run(Number.MAX_SAFE_INTEGER);
    expect(() => completeAdopted(f.db, pending.transitionId, target)).toThrow(expect.objectContaining(state));
    expect(f.current()).toEqual(f.source.owner);
    expect(readAdopted(f.db, target.owner.id)).toEqual(pending);
    expect(readAuthAuthorityRevision(f.db)).toBe(Number.MAX_SAFE_INTEGER);
  } finally { f.close(); }
});
