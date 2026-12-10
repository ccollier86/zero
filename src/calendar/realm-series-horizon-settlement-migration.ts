/** Private 029. A stopped attempt's physical settlement is evidence, not redrive admission. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as enrollment } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_HORIZON_RECOVERY_TABLES as recovery, calendarSeriesHorizonRecoveryTables } from './realm-series-horizon-recovery-migration';
import { CALENDAR_SERIES_HORIZON_MAX_SLICES as slices } from './series-horizon-job-input';

export const CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES = Object.freeze({
  state: '_calendar_series_horizon_settlement_state',
  certificates: '_calendar_series_horizon_settlement_certificates',
});
const { state, certificates } = CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES;
const scope = "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))";
const key = (name: string) => `TEXT NOT NULL CHECK(length(${name}) BETWEEN 1 AND 128 AND substr(${name},1,1) GLOB '[A-Za-z0-9]' AND ${name} NOT GLOB '*[^A-Za-z0-9._:-]*')`;
const hash = (name: string) => `TEXT NOT NULL CHECK(length(${name})=64 AND ${name} NOT GLOB '*[^a-f0-9]*')`;
const integer = (name: string, min: number, max: number) => `INTEGER NOT NULL CHECK(typeof(${name})='integer' AND ${name} BETWEEN ${min} AND ${max})`;
const additions: Readonly<Record<string, TableSchema>> = Object.freeze({
  [state]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=29)" }),
  [certificates]: Object.freeze({
    id: hash('id') + ` PRIMARY KEY REFERENCES ${recovery.queue}(id)`,
    scope_id: scope, owner_id: key('owner_id'), owner_digest: hash('owner_digest'),
    series_id: key('series_id') + ' REFERENCES calendar_series(id)',
    receipt_id: hash('receipt_id') + ` UNIQUE REFERENCES ${cutoff.requests}(id)`,
    queue_revision: integer('queue_revision', 1, Number.MAX_SAFE_INTEGER),
    source_id: "TEXT NOT NULL CHECK(length(source_id)=68 AND substr(source_id,1,4)='src_' AND substr(source_id,5) NOT GLOB '*[^a-f0-9]*')",
    policy_generation: integer('policy_generation', 1, Number.MAX_SAFE_INTEGER),
    policy_hash: hash('policy_hash'), input_digest: hash('input_digest'),
    calendar_state: "TEXT NOT NULL CHECK(calendar_state IN ('not-started','aborted'))",
    certificate_digest: hash('certificate_digest'),
    accepted_ms: integer('accepted_ms', 0, 8_640_000_000_000_000),
    create_missing: integer('create_missing', 0, slices),
    cancelled_no_start: integer('cancelled_no_start', 0, slices),
    cancelled_settled: integer('cancelled_settled', 0, slices)
      + ` CHECK(create_missing+cancelled_no_start+cancelled_settled=${slices})`,
  }),
});

export function calendarSeriesHorizonSettlementTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesHorizonRecoveryTables(), ...additions });
}

export function migrateCalendarSeriesHorizonSettlement(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    if (!database.query("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(recovery.state)) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    const marker = database.query<{ id: string; version: number }, []>(`SELECT id,version FROM main.${recovery.state} LIMIT 2`).all();
    // A fresh issuer does not claim historical 028 series or stop evidence.
    // An ordinary initialized Calendar owner/resource file may still be empty of series.
    if (marker.length !== 1 || marker[0]?.id !== 'application' || marker[0].version !== 28
      || ['calendar_series', enrollment.due, enrollment.intents, enrollment.dispatch, cutoff.requests, cutoff.stops, recovery.queue]
        .some(name => database.query(`SELECT 1 FROM main.${name} LIMIT 1`).get())
      || database.query("SELECT 1 FROM main.sqlite_schema WHERE lower(name) GLOB '_calendar_series_horizon_settlement_*' OR lower(name) GLOB 'calendar_series_horizon_settlement_*' LIMIT 1").get()) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    for (const [name, fields] of Object.entries(additions)) {
      database.run(`CREATE TABLE ${name} (${Object.entries(fields).map(([column, ddl]) => `"${column}" ${ddl}`).join(',')})`);
    }
    database.run(`INSERT INTO ${state} VALUES('application',29)`);
    for (const [suffix, table] of [['marker', state], ['certificate', certificates]]) {
      for (const verb of ['UPDATE', 'DELETE']) database.run(`CREATE TRIGGER calendar_series_horizon_settlement_${suffix}_${verb.toLowerCase()}
        BEFORE ${verb} ON ${table} BEGIN SELECT RAISE(ABORT,'calendar settlement evidence is immutable'); END`);
    }
    // A primary-key conflict guard also rejects INSERT OR REPLACE if SQLite
    // recursive delete triggers are disabled. Preserve the exact causal cutoff.
    database.run(`CREATE TRIGGER calendar_series_horizon_settlement_marker_insert BEFORE INSERT ON ${state}
      BEGIN SELECT RAISE(ABORT,'calendar settlement marker is immutable'); END`);
    database.run(`CREATE TRIGGER calendar_series_horizon_settlement_certificate_insert BEFORE INSERT ON ${certificates}
      WHEN EXISTS(SELECT 1 FROM ${certificates} p WHERE p.id=NEW.id OR p.receipt_id=NEW.receipt_id)
      OR NOT EXISTS(SELECT 1 FROM ${recovery.queue} q
        JOIN ${cutoff.stops} s ON s.id=q.id AND s.scope_id=q.scope_id AND s.series_id=q.series_id AND s.receipt_id=q.receipt_id
        JOIN ${cutoff.requests} r ON r.id=s.receipt_id AND r.run_id=s.id AND r.scope_id=s.scope_id AND r.series_id=s.series_id
        WHERE q.id=NEW.id AND q.scope_id=NEW.scope_id AND q.series_id=NEW.series_id AND q.receipt_id=NEW.receipt_id
          AND q.revision=NEW.queue_revision AND r.owner_id=NEW.owner_id)
      BEGIN SELECT RAISE(ABORT,'calendar settlement requires the exact retained cutoff'); END`);
  })();
}

export const CALENDAR_SERIES_HORIZON_SETTLEMENT_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '029', description: 'Private Calendar recurring horizon stop settlement certificate', up: migrateCalendarSeriesHorizonSettlement,
});
