/** Unregistered 031 candidate. No runtime/profile selector or public route installs this ledger. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CALENDAR_BOOKING_INVITATION_MAX_TTL_MS as maxTtl } from './booking-invitation-proof';
import { CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_REDRIVE_TABLES as prior, calendarSeriesHorizonRedriveTables } from './realm-series-horizon-redrive-migration';

export const CALENDAR_BOOKING_INVITATION_TABLES = Object.freeze({
  state: '_calendar_booking_invitation_state', ledger: '_calendar_booking_invitation_ledger',
});
export const CALENDAR_BOOKING_INVITATION_LIFETIME_LIMIT = 20_000;
const { state, ledger } = CALENDAR_BOOKING_INVITATION_TABLES;
const instant = (name: string) => `INTEGER NOT NULL CHECK(typeof(${name})='integer' AND ${name} BETWEEN 0 AND 8640000000000000)`;
const digest = (name: string) => `TEXT NOT NULL CHECK(length(${name})=64 AND ${name} NOT GLOB '*[^a-f0-9]*')`;
const additions: Readonly<Record<string, TableSchema>> = Object.freeze({
  [state]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=31)" }),
  [ledger]: Object.freeze({
    id: "TEXT PRIMARY KEY NOT NULL CHECK(length(id)=48 AND substr(id,1,5)='cbi1_' AND substr(id,6) NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(id,-1) GLOB '[AEIMQUYcgkosw048]')",
    ordinal: `INTEGER NOT NULL UNIQUE CHECK(typeof(ordinal)='integer' AND ordinal BETWEEN 1 AND ${CALENDAR_BOOKING_INVITATION_LIFETIME_LIMIT})`,
    token_digest: digest('token_digest') + ' UNIQUE', owner_digest: digest('owner_digest'), binding_digest: digest('binding_digest'),
    issued_ms: instant('issued_ms'), expires_ms: instant('expires_ms') + ` CHECK(expires_ms-issued_ms BETWEEN 1 AND ${maxTtl})`,
    revision: "INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision IN (1,2))",
    state: "TEXT NOT NULL CHECK(state IN ('open','consumed','revoked')) CHECK((state='open')=(revision=1))",
    changed_ms: instant('changed_ms') + " CHECK(changed_ms>=issued_ms AND (state<>'open' OR changed_ms=issued_ms) AND (state<>'consumed' OR changed_ms<expires_ms))",
  }),
});

export function calendarBookingInvitationTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesHorizonRedriveTables(), ...additions });
}

export function migrateCalendarBookingInvitation(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    // Like the preceding private issuers, the candidate cannot implicitly adopt
    // populated private series/bindings. It does not alter ordinary bookings.
    const tables = [prior.state, prior.requests, prior.activations, 'calendar_series'];
    if (tables.some(name => !database.query("SELECT 1 FROM main.sqlite_schema WHERE name=? AND type='table'").get(name))) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    const marker = database.query<{ id: string; version: number }, []>(`SELECT id,version FROM main.${prior.state} LIMIT 2`).all();
    if (marker.length !== 1 || marker[0]?.id !== 'application' || marker[0].version !== 30
      || tables.slice(1).some(name => database.query(`SELECT 1 FROM main.${name} LIMIT 1`).get())
      || database.query("SELECT 1 FROM main.sqlite_schema WHERE lower(name) GLOB '_calendar_booking_invitation_*' OR lower(name) GLOB 'calendar_booking_invitation_*' LIMIT 1").get()) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    for (const [table, columns] of Object.entries(additions)) {
      database.run(`CREATE TABLE ${table} (${Object.entries(columns).map(([key, ddl]) => `"${key}" ${ddl}`).join(',')})`);
    }
    database.run(`INSERT INTO ${state} VALUES('application',31)`);
    for (const op of ['insert', 'update', 'delete']) {
      database.run(`CREATE TRIGGER ${state}_${op} BEFORE ${op.toUpperCase()} ON ${state}
        BEGIN SELECT RAISE(ABORT,'Private Calendar invitation marker is immutable'); END`);
    }
    database.run(`CREATE TRIGGER ${ledger}_origin BEFORE INSERT ON ${ledger} WHEN NEW.state<>'open'
      OR EXISTS(SELECT 1 FROM ${ledger} WHERE id=NEW.id)
      OR EXISTS(SELECT 1 FROM ${ledger} WHERE token_digest=NEW.token_digest)
      OR NEW.ordinal<>1+COALESCE((SELECT max(ordinal) FROM ${ledger}),0)
      BEGIN SELECT RAISE(ABORT,'Private Calendar invitation origin is inconsistent'); END`);
    database.run(`CREATE TRIGGER ${ledger}_cas BEFORE UPDATE ON ${ledger} WHEN
      OLD.state<>'open' OR NEW.state NOT IN ('consumed','revoked') OR NEW.revision<>OLD.revision+1
      OR NEW.id IS NOT OLD.id OR NEW.ordinal IS NOT OLD.ordinal OR NEW.token_digest IS NOT OLD.token_digest
      OR NEW.owner_digest IS NOT OLD.owner_digest OR NEW.binding_digest IS NOT OLD.binding_digest
      OR NEW.issued_ms IS NOT OLD.issued_ms OR NEW.expires_ms IS NOT OLD.expires_ms
      BEGIN SELECT RAISE(ABORT,'Private Calendar invitation CAS is inconsistent'); END`);
    database.run(`CREATE TRIGGER ${ledger}_retain BEFORE DELETE ON ${ledger}
      BEGIN SELECT RAISE(ABORT,'Private Calendar invitation evidence is retained'); END`);
  })();
}

export const CALENDAR_BOOKING_INVITATION_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '031', description: 'Private Calendar booking invitation ledger candidate', up: migrateCalendarBookingInvitation,
});
