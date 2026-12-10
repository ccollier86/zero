/** Test-only registered writer; synthetic SQLite MEMORY, no actor, profile activation, or disk output. */
import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import { defineDatabaseRealm, runDatabaseRealmCommand } from '../databases/database-realm';
import { Migrator } from '../migrations/migrator';
import { createReactiveDB } from '../sync/reactive-db';
import { calendarBookingInvitationTokenDigest, issueCalendarBookingInvitation, type CalendarBookingInvitationBinding } from './booking-invitation-proof';
import { consumeCalendarBookingInvitationOnWriter, issueCalendarBookingInvitationOnWriter, revokeCalendarBookingInvitationOnWriter } from './booking-invitation-store';
import { calendarCommand, CalendarError, readCalendarRejection } from './error';
import { CALENDAR_BOOKING_INVITATION_MIGRATION as migration, CALENDAR_BOOKING_INVITATION_TABLES as t,
  calendarBookingInvitationTables, migrateCalendarBookingInvitation } from './realm-booking-invitation-migration';
import { commitCalendarAppointment } from './realm-commands';
import { calendarSeriesHorizonRedriveRealm as prior } from './series-horizon-redrive-realm';
import { normalizeCalendarTimedInterval } from './time';
import { calendarHash, calendarKey, calendarRecord } from './validation';

const initial = Date.parse('2030-01-01T08:00:00.000Z');
const expires = initial + 60_000;
const owner = { scopeId: 'tenant:synthetic', ownerId: 'synthetic-calendar-owner', rootHash: calendarHash('fixture-root') };
const actor = { scopeId: owner.scopeId, userId: 'synthetic-staff', principal: 'synthetic-staff-web-session', manageAll: true, createOwn: true };
const binding: CalendarBookingInvitationBinding = { ...owner, intakeId: 'synthetic-intake', policyRevision: 1, policyDigest: calendarHash('policy'),
  resourceSetDigest: calendarHash(['fixture-provider', 'fixture-room']), recipientBinding: calendarHash('synthetic-verified-recipient'),
  appointmentType: { id: 'fixture-type', revision: 1 } };
const appointmentType = { ...binding.appointmentType, label: 'Synthetic fixture', durationMinutes: 60,
  bufferBeforeMinutes: 0, bufferAfterMinutes: 0, colorKey: null, active: true };
const interval = normalizeCalendarTimedInterval({ startAt: '2030-01-01T10:00:00.000Z', endAt: '2030-01-01T11:00:00.000Z', timeZone: 'UTC' });
const lateFailure = new Error('synthetic writer rollback after canonical appointment');
const install = (database: Database, selected: '030' | '031') => {
  const migrator = new Migrator({ database, dbPath: ':memory:', createBackups: false, log() {}, migrations: [...prior.migrations, migration],
    migrationTableStages: [...prior.migrationTableStages!, { version: '031', tables: calendarBookingInvitationTables() }] });
  try { return migrator.run(selected); } finally { migrator.dispose(); }
};

function fixture() {
  const raw = new Database(':memory:'), clock = spyOn(Date, 'now');
  let now = initial, bookingCalls = 0;
  clock.mockImplementation(() => now);
  let closeDatabase = () => raw.close();
  try {
    install(raw, '031');
    const reactive = createReactiveDB({ database: raw, ownsDatabase: false });
    closeDatabase = () => { try { reactive.dispose(); } finally { raw.close(); } };
    const tables = calendarBookingInvitationTables();
    for (const [name, table] of Object.entries(tables)) reactive.defineTable(name, table);
    raw.run('INSERT INTO _calendar_owner(id,scope_id,owner_id) VALUES(?,?,?)', ['application', owner.scopeId, owner.ownerId]);
    const realm = defineDatabaseRealm({ name: prior.name, version: '31-invitation-test-only', tables,
      migrations: [...prior.migrations, migration], migrationTableStages: [...prior.migrationTableStages!, { version: '031', tables }],
      queries: prior.queries, commands: { ...prior.commands,
        'calendar.invitation.test-issue': (context, raw) => calendarCommand(() =>
          ({ ...issueCalendarBookingInvitationOnWriter(context, owner, binding, raw) })),
        'calendar.invitation.test-revoke': (context, raw) => calendarCommand(() =>
          ({ ...revokeCalendarBookingInvitationOnWriter(context, owner, calendarKey(raw), 1) })),
        'calendar.invitation.test-book': (context, raw) => calendarCommand(() => {
          const r = calendarRecord(raw, ['tokenDigest', 'appointmentId', 'scenario']), id = calendarKey(r.appointmentId);
          if (typeof r.tokenDigest !== 'string') throw new CalendarError('CALENDAR_INPUT_INVALID');
          const target = r.scenario === 'wrong-recipient' ? { ...binding, recipientBinding: calendarHash('other-recipient') } : binding;
          consumeCalendarBookingInvitationOnWriter(context, owner, target, r.tokenDigest, 1, r.scenario === 'async-body'
            ? async () => { bookingCalls++; }
            : transaction => {
                bookingCalls++;
                // This synthetic staff actor proves the existing booking writer
                // participates in the tx, not that an invitation supplies rights.
                commitCalendarAppointment(transaction, actor, id, 'Synthetic booking', ['fixture-provider', 'fixture-room'], interval, { appointmentType });
                if (r.scenario === 'late-expiry') now = expires;
                if (r.scenario === 'late-fault') throw lateFailure;
              });
          return { booked: true };
        }),
      },
    });
    const command = (name: string, input: unknown, rootHash = owner.rootHash) => {
      try {
        const outcome = runDatabaseRealmCommand(realm, reactive, name, cloneDatabaseSerializableValue(input), { rootHash });
        return (outcome as unknown as { value: unknown }).value;
      } catch (error) { throw readCalendarRejection(error) ?? error; }
    };
    for (const id of ['fixture-provider', 'fixture-room']) command('calendar.resource.create', {
      actor, id, requestId: id, label: 'Synthetic', kind: 'person', ownerId: actor.userId, timeZone: 'UTC',
    });
    const { revision: _revision, ...typeField } = appointmentType;
    command('calendar.type.create', { actor, requestId: 'fixture-type', ...typeField });
    return { raw, reactive, command, countCalls: () => bookingCalls, setTime: (time: number) => { now = time; },
      close() { try { clock.mockRestore(); } finally { closeDatabase(); } } };
  } catch (error) {
    try { clock.mockRestore(); } finally { closeDatabase(); }
    throw error;
  }
}

test('unregistered 031 adds only its invitation objects and refuses the wrong or collided predecessor', () => {
  const raw = new Database(':memory:');
  try {
    expect(prior.migrations.some(value => value.version === '031')).toBe(false);
    expect(prior.tables[t.ledger]).toBeUndefined();
    expect(() => migrateCalendarBookingInvitation(raw)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    install(raw, '030');
    const ledger = () => raw.query("SELECT version,checksum FROM _migrations WHERE version<'031' ORDER BY version").all();
    const schema = () => raw.query<{ name: string; sql: string }, []>('SELECT name,sql FROM main.sqlite_schema ORDER BY name').all();
    const priorLedger = ledger(), entries = schema();
    const seen = new Set(entries.map(entry => entry.name));
    raw.run('CREATE TABLE _CALENDAR_BOOKING_INVITATION_LEDGER(id TEXT PRIMARY KEY)');
    expect(() => migrateCalendarBookingInvitation(raw)).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    expect(ledger()).toEqual(priorLedger);
    expect(raw.query("SELECT 1 FROM main.sqlite_schema WHERE name=?").get(t.state)).toBeNull();
    raw.run('DROP TABLE _CALENDAR_BOOKING_INVITATION_LEDGER'); // Own synthetic empty collision fixture.
    expect(install(raw, '031')).toEqual(['031']);
    expect(ledger()).toEqual(priorLedger);
    expect(schema().filter(entry => seen.has(entry.name))).toEqual(entries);
    expect(raw.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { raw.close(); }
}, 30_000);

test('issuance is exact and digest-only; expired links can be revoked without reopening or reusing a proof', () => {
  const f = fixture();
  try {
    const minted = issueCalendarBookingInvitation(binding, initial, expires), id = minted.record.id;
    expect(() => f.command('calendar.invitation.test-issue', minted.record, calendarHash('unbound-root')))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
    expect(() => f.command('calendar.invitation.test-issue', issueCalendarBookingInvitation({ ...binding, policyRevision: 2 }, initial, expires).record))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
    expect(() => f.command('calendar.invitation.test-issue', { ...minted.record, token: 'not-a-record-field' }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
    const issued = f.command('calendar.invitation.test-issue', minted.record), token = minted.takeDeliveryToken()!;
    expect(issued).toEqual({ invitationId: id, revision: 1, expiresAt: new Date(expires).toISOString() });
    expect(f.command('calendar.invitation.test-issue', minted.record)).toEqual(issued);
    const rows = f.raw.query(`SELECT * FROM ${t.ledger}`).all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(rows)).not.toContain(binding.recipientBinding);
    expect(JSON.stringify(rows)).not.toContain(owner.ownerId);
    expect(() => f.raw.run(`INSERT OR REPLACE INTO ${t.ledger} SELECT * FROM ${t.ledger}`)).toThrow('origin is inconsistent');
    f.setTime(expires);
    expect(() => f.command('calendar.invitation.test-issue', issueCalendarBookingInvitation(binding, initial, expires).record))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    const revoked = f.command('calendar.invitation.test-revoke', id);
    expect(revoked).toEqual({ invitationId: id, revision: 2, state: 'revoked' });
    expect(f.command('calendar.invitation.test-revoke', id)).toEqual(revoked);
    expect(f.command('calendar.invitation.test-issue', minted.record)).toEqual(issued);
    expect(f.raw.query(`SELECT state,revision FROM ${t.ledger}`).get()).toEqual({ state: 'revoked', revision: 2 });
    expect(() => f.raw.run(`UPDATE ${t.ledger} SET state='open',revision=1,changed_ms=issued_ms`)).toThrow('CAS is inconsistent');
    expect(() => f.raw.run(`DELETE FROM ${t.ledger}`)).toThrow('evidence is retained');
    expect(() => f.command('calendar.invitation.test-book', { appointmentId: 'reused', tokenDigest: calendarBookingInvitationTokenDigest(token) }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    expect(f.countCalls()).toBe(0);
  } finally { f.close(); }
}, 30_000);

test('callback denial or late expiry rolls back consumption and real native appointment/reservation writes together', () => {
  const f = fixture();
  try {
    const minted = issueCalendarBookingInvitation(binding, initial, expires), id = minted.record.id;
    f.command('calendar.invitation.test-issue', minted.record);
    const token = minted.takeDeliveryToken()!, tokenDigest = calendarBookingInvitationTokenDigest(token), appointmentId = 'synthetic-appt';
    const book = (scenario: string, address: unknown = tokenDigest) =>
      f.command('calendar.invitation.test-book', { appointmentId, tokenDigest: address, scenario });
    const physical = () => ({ proof: f.raw.query(`SELECT state,revision FROM ${t.ledger} WHERE id=?`).get(id),
      appointments: f.raw.query('SELECT id FROM calendar_appointments').all(),
      reservations: f.raw.query('SELECT appointment_id,resource_id FROM _calendar_reservations ORDER BY resource_id').all(),
      seq: f.reactive.currentSeq });
    const before = physical();
    expect(() => book('wrong-recipient')).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    expect(() => book('normal', token)).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    expect(() => book('async-body')).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    expect(f.countCalls()).toBe(0);
    expect(physical()).toEqual(before);
    const blocker = { actor, id: 'synthetic-conflicting-block' };
    f.command('calendar.block.create', { ...blocker, requestId: 'synthetic-block', title: 'Synthetic block', resourceIds: ['fixture-room'],
      startAt: interval.startAt, endAt: interval.endAt, timeZone: interval.timeZone });
    const blocked = physical();
    expect(() => book('normal')).toThrow(expect.objectContaining({ code: 'CALENDAR_BOOKING_CONFLICT' }));
    expect(physical()).toEqual(blocked);
    f.command('calendar.block.cancel', { ...blocker, requestId: 'synthetic-block-close', expectedRevision: 1, confirmed: true });
    const unblocked = physical();
    expect(() => book('late-fault')).toThrow(lateFailure);
    expect(physical()).toEqual(unblocked);
    expect(() => book('late-expiry')).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    expect(physical()).toEqual(unblocked);
    f.setTime(initial + 1);
    expect(book('normal')).toEqual({ booked: true });
    expect(physical()).toMatchObject({ proof: { state: 'consumed', revision: 2 },
      appointments: [{ id: appointmentId }], reservations: [
        { appointment_id: appointmentId, resource_id: 'fixture-provider' }, { appointment_id: appointmentId, resource_id: 'fixture-room' },
      ] });
    const accepted = physical();
    expect(() => book('normal')).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    expect(() => f.command('calendar.invitation.test-revoke', id)).toThrow(expect.objectContaining({ code: 'CALENDAR_NOT_FOUND' }));
    expect(f.countCalls()).toBe(4);
    expect(physical()).toEqual(accepted);
    expect(f.raw.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
}, 30_000);
