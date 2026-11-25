/** Actual SYSTEM SQLite MEMORY; the file/actor oracle is intentionally
 * synthetic. Tests only qualify ordering, retry semantics and journal CAS. */
import { expect, test } from 'bun:test';
import { createDatabaseRef } from '../databases/database-file';
import { createReactiveDB } from '../sync/reactive-db';
import { CalendarError } from './error';
import { installCalendarOwnerSchema } from './owner-schema';
import { calendarSeriesChildrenRealm as predecessor } from './series-children-realm';
import { calendarSeriesChildEditRealm as successor } from './series-child-edit-realm';
import { inspectCalendarSeriesOwnerContinuitySchema, readCalendarSeriesOwnerContinuity, type CalendarSeriesOwnerContinuityBinding } from './series-owner-continuity';
import { advanceCalendarSeriesOwnerTransition, type CalendarSeriesOwnerTransitionDriver, type CalendarSeriesOwnerTransitionInspection } from './series-owner-transition';
import { calendarHash } from './validation';

function fixture(scope = 'application') {
  const system = createReactiveDB({ mode: 'memory' });
  try {
    installCalendarOwnerSchema(system, true);
    const root = calendarHash('synthetic-transition-root'), id = 'calendar:' + calendarHash(scope);
    const source = { id, scope_id: scope, owner_id: 'cal_00000000-0000-4000-8000-000000000011', root_hash: root, realm_fingerprint: predecessor.fingerprint, established: 1 };
    system.prepare('INSERT INTO main._calendar_owners VALUES(?,?,?,?,?,?)').run(...Object.values(source));
    let profile: CalendarSeriesOwnerTransitionInspection['profile'] = 'predecessor', turns = 0, prepares = 0;
    let binding: CalendarSeriesOwnerContinuityBinding = { databaseRef: createDatabaseRef(id), realmName: predecessor.name,
      instanceId: '00000000-0000-4000-8000-000000000037', fileIdentity: { device: '123', inode: '567' } };
    const journal = () => inspectCalendarSeriesOwnerContinuitySchema(system) === 'ready' ? readCalendarSeriesOwnerContinuity(system, id) : null;
    const row = () => system.prepare('SELECT * FROM main._calendar_owners WHERE id=?').get(id);
    const driver: CalendarSeriesOwnerTransitionDriver = {
      assertOfflineRootCurrent() {},
      assertFilePinCurrent(pin) { if (pin.fileIdentity.inode !== binding.fileIdentity.inode) throw new CalendarError('CALENDAR_STATE_INVALID'); },
      inspect(owner, pin) {
        expect(owner.owner_id).toBe(source.owner_id);
        if (pin) driver.assertFilePinCurrent(pin);
        return { profile, binding };
      },
      async prepareSuccessor(record) {
        prepares++;
        expect(record.status).toBe('prepared'); expect(journal()).toEqual(record); expect(row()).toEqual(source);
        profile = 'successor';
      },
      async systemTurn(operation) { turns++; return operation(); },
    };
    return { system, source, row, journal, driver,
      counts: () => [prepares, turns], setProfile: (next: typeof profile) => { profile = next; },
      setInode: (inode: string) => { binding = { ...binding, fileIdentity: { ...binding.fileIdentity, inode } }; },
      run: (options: Partial<CalendarSeriesOwnerTransitionDriver> = {}) => advanceCalendarSeriesOwnerTransition(system, scope, root, { ...driver, ...options }),
      close: () => system.dispose() };
  } catch (error) { system.dispose(); throw error; }
}

test('offline transition records the predecessor before migration, then attests and settles the exact successor once', async () => {
  const f = fixture();
  try {
    const accepted = await f.run();
    expect(accepted.status).toBe('settled');
    expect(accepted.transition).toMatchObject({ status: 'applied', predecessor: f.source, successor: { realm_fingerprint: successor.fingerprint } });
    expect(f.row()).toEqual(accepted.transition.successor); expect(f.journal()).toEqual(accepted.transition);
    expect(f.counts()).toEqual([1, 2]);
    expect(await f.run()).toEqual({ status: 'already-applied', transition: accepted.transition });
    expect(f.counts()).toEqual([1, 2]);
  } finally { f.close(); }
});

test('failure after actor migration resumes completed same-file preparation without a second actor start', async () => {
  const f = fixture('tenant:synthetic-continuity-recovery');
  try {
    await expect(f.run({ async prepareSuccessor(record) {
      await f.driver.prepareSuccessor(record);
      throw new Error('Synthetic lost acknowledgment after migration');
    } })).rejects.toThrow('Synthetic lost acknowledgment after migration');
    expect(f.journal()?.status).toBe('prepared'); expect(f.row()).toEqual(f.source);
    expect((await f.run()).status).toBe('settled'); expect(f.counts()).toEqual([1, 2]);
  } finally { f.close(); }
});

test('failure before migration retains the pin and permits resuming the still-current predecessor', async () => {
  const f = fixture();
  try {
    await expect(f.run({ async prepareSuccessor() { throw new Error('Synthetic stopped before migration'); } })).rejects.toThrow('Synthetic stopped');
    const prior = f.journal();
    expect(prior?.status).toBe('prepared'); expect(f.row()).toEqual(f.source);
    expect((await f.run()).transition.transitionId).toBe(prior!.transitionId);
    expect(f.counts()).toEqual([1, 2]);
  } finally { f.close(); }
});

test('successor without an exact prepared journal does not establish upgrade continuity', async () => {
  const f = fixture();
  try {
    f.setProfile('successor');
    await expect(f.run()).rejects.toMatchObject({ code: 'CALENDAR_NOT_READY' });
    expect(f.row()).toEqual(f.source); expect(f.journal()).toBeNull(); expect(f.counts()).toEqual([0, 0]);
  } finally { f.close(); }
});

test('swap after readonly post-migration verification but before SYSTEM CAS refuses publication', async () => {
  const f = fixture();
  try {
    let turns = 0;
    await expect(f.run({ async systemTurn(operation) {
      if (++turns === 2) f.setInode('999'); // same logical instance, different inode
      return operation();
    } })).rejects.toMatchObject({ code: 'CALENDAR_STATE_INVALID' });
    const original = f.journal();
    expect(original?.status).toBe('prepared'); expect(f.row()).toEqual(f.source);
    await expect(f.run()).rejects.toMatchObject({ code: 'CALENDAR_STATE_INVALID' });
    expect(f.journal()).toEqual(original);
  } finally { f.close(); }
});

test('nonterminal/preflight refusal never opens the preparation or even installs its journal', async () => {
  const f = fixture();
  try {
    await expect(f.run({ inspect() { throw new CalendarError('CALENDAR_NOT_READY'); } })).rejects.toMatchObject({ code: 'CALENDAR_NOT_READY' });
    expect(f.row()).toEqual(f.source); expect(f.journal()).toBeNull(); expect(f.counts()).toEqual([0, 0]);
  } finally { f.close(); }
});
