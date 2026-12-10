/** Private 028. Retained, bounded wake work for existing stop receipts only. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff, calendarSeriesHorizonCutoffTables } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as enrollment } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';

export const CALENDAR_SERIES_HORIZON_RECOVERY_TABLES = Object.freeze({
  state: '_calendar_series_horizon_recovery_state', queue: '_calendar_series_horizon_recovery_queue',
});
export const CALENDAR_SERIES_HORIZON_RECOVERY_DUE_INDEX = 'calendar_series_horizon_recovery_due';
export const CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT = 12;
const { state, queue } = CALENDAR_SERIES_HORIZON_RECOVERY_TABLES;
const scope = "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))";
const key = (name: string) => `TEXT NOT NULL CHECK(length(${name}) BETWEEN 1 AND 128 AND substr(${name},1,1) GLOB '[A-Za-z0-9]' AND ${name} NOT GLOB '*[^A-Za-z0-9._:-]*')`;
const hash = (name: string) => `TEXT NOT NULL CHECK(length(${name})=64 AND ${name} NOT GLOB '*[^a-f0-9]*')`;
const additions: Readonly<Record<string, TableSchema>> = Object.freeze({
  [state]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=28)" }),
  [queue]: Object.freeze({ id: hash('id') + ` PRIMARY KEY REFERENCES ${cutoff.stops}(id)`, scope_id: scope,
    series_id: key('series_id') + ' REFERENCES calendar_series(id)', owner_id: key('owner_id'), receipt_id: hash('receipt_id') + ` REFERENCES ${cutoff.requests}(id)`,
    state: "TEXT NOT NULL CHECK(state IN ('pending','review')) CHECK((state='review')=(review_reason IS NOT NULL))",
    revision: "INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991 AND revision=attempts+1)",
    next_at_ms: "INTEGER CHECK(next_at_ms IS NULL OR typeof(next_at_ms)='integer' AND next_at_ms BETWEEN 0 AND 8640000000000000) CHECK((state='pending')=(next_at_ms IS NOT NULL))",
    attempts: "INTEGER NOT NULL CHECK(typeof(attempts)='integer' AND attempts BETWEEN 0 AND 9007199254740990)",
    calendar_state: "TEXT NOT NULL CHECK(calendar_state IN ('unobserved','not-started','aborted','cleanup-pending'))",
    jobs_state: "TEXT NOT NULL CHECK(jobs_state IN ('unobserved','observed'))",
    review_reason: `TEXT CHECK(review_reason IS NULL OR (review_reason='physical-unverified' AND calendar_state IN ('not-started','aborted') AND jobs_state='observed')
      OR (review_reason='attempt-limit' AND attempts>=${CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT}))`,
  }),
});

export function calendarSeriesHorizonRecoveryTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesHorizonCutoffTables(), ...additions });
}

export function migrateCalendarSeriesHorizonRecovery(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    // No populated private issuer is adopted by installing a table marker.
    if (!database.query(`SELECT 1 FROM ${cutoff.state} WHERE id='application' AND version=27`).get()
      || database.query('SELECT 1 FROM calendar_series LIMIT 1').get()
      || database.query(`SELECT 1 FROM ${enrollment.intents} LIMIT 1`).get()
      || database.query(`SELECT 1 FROM ${cutoff.requests} LIMIT 1`).get()
      || database.query(`SELECT 1 FROM ${cutoff.stops} LIMIT 1`).get()
      || database.query("SELECT 1 FROM main.sqlite_schema WHERE lower(name) GLOB '_calendar_series_horizon_recovery_*' OR lower(name) GLOB 'calendar_series_horizon_recovery_*' LIMIT 1").get()) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    for (const [name, fields] of Object.entries(additions)) {
      database.run(`CREATE TABLE ${name} (${Object.entries(fields).map(([column, ddl]) => `"${column}" ${ddl}`).join(',')})`);
    }
    database.run(`INSERT INTO ${state} VALUES('application',28)`);
    database.run(`CREATE INDEX ${CALENDAR_SERIES_HORIZON_RECOVERY_DUE_INDEX} ON ${queue}(scope_id,next_at_ms,id) WHERE state='pending'`);
    for (const op of ['INSERT','UPDATE','DELETE']) database.run(`CREATE TRIGGER ${state}_${op.toLowerCase()} BEFORE ${op} ON ${state}
      BEGIN SELECT RAISE(ABORT,'Private series horizon recovery marker is immutable'); END`);
    database.run(`CREATE TRIGGER ${queue}_retain BEFORE DELETE ON ${queue}
      BEGIN SELECT RAISE(ABORT,'Private series horizon recovery is retained'); END`);
    database.run(`CREATE TRIGGER ${queue}_origin BEFORE INSERT ON ${queue} WHEN
      EXISTS(SELECT 1 FROM ${queue} WHERE id=NEW.id)
      OR NEW.state<>'pending' OR NEW.revision<>1 OR NEW.attempts<>0 OR NEW.calendar_state<>'unobserved' OR NEW.jobs_state<>'unobserved'
      OR NOT EXISTS(SELECT 1 FROM ${cutoff.stops} s JOIN ${cutoff.requests} r ON r.id=s.receipt_id
        WHERE s.id=NEW.id AND s.scope_id=NEW.scope_id AND s.series_id=NEW.series_id AND r.id=NEW.receipt_id AND r.run_id=s.id
          AND r.scope_id=s.scope_id AND r.series_id=s.series_id AND r.owner_id=NEW.owner_id AND r.accepted_ms=NEW.next_at_ms)
      BEGIN SELECT RAISE(ABORT,'Private series horizon recovery has no accepted stop'); END`);
    database.run(`CREATE TRIGGER ${queue}_stop AFTER INSERT ON ${cutoff.stops} BEGIN
      INSERT INTO ${queue}(id,scope_id,series_id,owner_id,receipt_id,state,revision,next_at_ms,attempts,calendar_state,jobs_state)
      VALUES(NEW.id,NEW.scope_id,NEW.series_id,(SELECT owner_id FROM ${cutoff.requests} WHERE id=NEW.receipt_id),NEW.receipt_id,'pending',1,
        (SELECT accepted_ms FROM ${cutoff.requests} WHERE id=NEW.receipt_id),0,'unobserved','unobserved');
    END`);
    database.run(`CREATE TRIGGER ${queue}_cas BEFORE UPDATE ON ${queue} WHEN
      NEW.id IS NOT OLD.id OR NEW.scope_id IS NOT OLD.scope_id OR NEW.series_id IS NOT OLD.series_id
      OR NEW.owner_id IS NOT OLD.owner_id OR NEW.receipt_id IS NOT OLD.receipt_id OR OLD.state<>'pending'
      OR NEW.revision<>OLD.revision+1 OR NEW.attempts<>OLD.attempts+1
      OR NEW.state='pending' AND NEW.next_at_ms<=OLD.next_at_ms
      OR OLD.jobs_state='observed' AND NEW.jobs_state<>'observed'
      OR OLD.calendar_state IN ('not-started','aborted') AND NEW.calendar_state<>OLD.calendar_state
      OR OLD.calendar_state='cleanup-pending' AND NEW.calendar_state NOT IN ('cleanup-pending','aborted')
      OR NEW.calendar_state='not-started' AND (EXISTS(SELECT 1 FROM ${native.runs} WHERE id=NEW.id)
        OR EXISTS(SELECT 1 FROM ${native.runState} WHERE id=NEW.id))
      OR NEW.calendar_state IN ('cleanup-pending','aborted') AND NOT EXISTS(SELECT 1 FROM ${native.runs} r
        JOIN ${native.runState} q ON q.id=r.id AND q.scope_id=r.scope_id WHERE r.id=NEW.id AND r.kind='horizon'
          AND r.scope_id=NEW.scope_id AND r.series_id=NEW.series_id AND r.owner_id=NEW.owner_id AND q.state='aborted')
      BEGIN SELECT RAISE(ABORT,'Private series horizon recovery CAS is inconsistent'); END`);
  })();
}

export const CALENDAR_SERIES_HORIZON_RECOVERY_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '028', description: 'Private Calendar recurring horizon stop recovery wake', up: migrateCalendarSeriesHorizonRecovery,
});
