/** Private 027 stop admission. Never imports, relabels or retries an older issuer. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as enrollment, calendarSeriesHorizonEnrollmentTables } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';

export const CALENDAR_SERIES_HORIZON_CUTOFF_TABLES = Object.freeze({
  state: '_calendar_series_cutoff_state', requests: '_calendar_series_cutoff_requests', stops: '_calendar_series_cutoff_stops',
});
const { state, requests, stops } = CALENDAR_SERIES_HORIZON_CUTOFF_TABLES;
const scope = "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))";
const key = (field: string) => `TEXT NOT NULL CHECK(length(${field}) BETWEEN 1 AND 128 AND substr(${field},1,1) GLOB '[A-Za-z0-9]' AND ${field} NOT GLOB '*[^A-Za-z0-9._:-]*')`;
const hash = (field: string) => `TEXT NOT NULL CHECK(length(${field})=64 AND ${field} NOT GLOB '*[^a-f0-9]*')`;
const revision = (field: string, optional = false) => `INTEGER${optional ? '' : ' NOT NULL'} CHECK(${optional ? field + ' IS NULL OR ' : ''}typeof(${field})='integer' AND ${field} BETWEEN 1 AND 9007199254740991)`;
const additions: Readonly<Record<string, TableSchema>> = Object.freeze({
  [state]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=27)" }),
  [requests]: Object.freeze({ id: hash('id') + ' PRIMARY KEY', scope_id: scope, owner_id: key('owner_id'),
    principal: 'TEXT NOT NULL CHECK(length(principal) BETWEEN 1 AND 256)', user_id: key('user_id'), request_id: key('request_id'),
    digest: hash('digest'), series_id: key('series_id') + ' REFERENCES calendar_series(id)', run_id: hash('run_id') + ` REFERENCES ${enrollment.intents}(id)`,
    enrollment_revision: revision('enrollment_revision'), run_revision: revision('run_revision', true),
    accepted_ms: "INTEGER NOT NULL CHECK(typeof(accepted_ms)='integer' AND accepted_ms BETWEEN 0 AND 8640000000000000)",
  }),
  [stops]: Object.freeze({ id: hash('id') + ` PRIMARY KEY REFERENCES ${enrollment.intents}(id)`, scope_id: scope,
    series_id: key('series_id') + ' REFERENCES calendar_series(id)', receipt_id: hash('receipt_id') + ` REFERENCES ${requests}(id)`,
  }),
});

export function calendarSeriesHorizonCutoffTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesHorizonEnrollmentTables(), ...additions });
}

export function migrateCalendarSeriesHorizonCutoff(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    if (!database.query(`SELECT 1 FROM ${enrollment.state} WHERE id='application' AND version=26`).get()
      || database.query('SELECT 1 FROM calendar_series LIMIT 1').get()
      || database.query(`SELECT 1 FROM ${enrollment.intents} LIMIT 1`).get()
      || database.query("SELECT 1 FROM main.sqlite_schema WHERE name GLOB '_calendar_series_cutoff_*' OR name GLOB 'calendar_series_cutoff_*' LIMIT 1").get()) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    const declarations = Object.entries(additions).map(([name, fields]) =>
      `CREATE TABLE ${name} (${Object.entries(fields).map(([column, ddl]) => `"${column}" ${ddl}`).join(',')})`);
    for (const sql of declarations) database.run(sql);
    database.run(`INSERT INTO ${state} VALUES('application',27)`);
    database.run(`CREATE UNIQUE INDEX calendar_series_cutoff_human ON ${requests}(scope_id,principal,request_id)`);
    database.run(`CREATE UNIQUE INDEX calendar_series_cutoff_run ON ${requests}(run_id)`);
    database.run(`CREATE UNIQUE INDEX calendar_series_cutoff_receipt ON ${stops}(receipt_id)`);
    for (const table of [state, requests, stops]) for (const op of ['UPDATE', 'DELETE']) {
      database.run(`CREATE TRIGGER ${table}_${op.toLowerCase()} BEFORE ${op} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Private series cutoff evidence is immutable'); END`);
    }
    database.run(`CREATE TRIGGER ${state}_insert BEFORE INSERT ON ${state}
      BEGIN SELECT RAISE(ABORT,'Private series cutoff marker is immutable'); END`);
    database.run(`CREATE TRIGGER ${requests}_origin BEFORE INSERT ON ${requests} WHEN
      EXISTS(SELECT 1 FROM ${requests} WHERE id=NEW.id OR run_id=NEW.run_id OR (scope_id=NEW.scope_id AND principal=NEW.principal AND request_id=NEW.request_id))
      OR NOT EXISTS(SELECT 1 FROM _calendar_owner o JOIN calendar_series s
        ON s.id=NEW.series_id AND s.scope_id=o.scope_id AND s.owner_id=o.owner_id
        JOIN ${enrollment.intents} i ON i.id=NEW.run_id AND i.scope_id=s.scope_id AND i.series_id=s.id
        JOIN ${enrollment.dispatch} d ON d.id=i.id AND d.scope_id=i.scope_id AND d.series_id=i.series_id
        WHERE o.id='application' AND o.scope_id=NEW.scope_id AND o.owner_id=NEW.owner_id AND d.revision=NEW.enrollment_revision)
      OR (NEW.run_revision IS NULL AND EXISTS(SELECT 1 FROM ${native.runs} WHERE id=NEW.run_id))
      OR (NEW.run_revision IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM ${native.runs} r JOIN ${native.runState} q ON q.id=r.id AND q.scope_id=r.scope_id
        WHERE r.id=NEW.run_id AND r.series_id=NEW.series_id AND r.scope_id=NEW.scope_id AND r.owner_id=NEW.owner_id AND r.kind='horizon'
          AND q.revision=NEW.run_revision AND q.state IN ('preparing','blocked','sealed')))
      BEGIN SELECT RAISE(ABORT,'Private series cutoff origin is inconsistent'); END`);
    database.run(`CREATE TRIGGER ${stops}_origin BEFORE INSERT ON ${stops} WHEN
      EXISTS(SELECT 1 FROM ${stops} WHERE id=NEW.id OR receipt_id=NEW.receipt_id)
      OR NOT EXISTS(SELECT 1 FROM ${requests} WHERE id=NEW.receipt_id AND run_id=NEW.id AND scope_id=NEW.scope_id AND series_id=NEW.series_id)
      BEGIN SELECT RAISE(ABORT,'Private series cutoff has no accepted receipt'); END`);
    // These checks are independent of the high-level native precheck.
    // Domain receipt replay writes nothing; abort/cleanup uses reconcile.
    database.run(`CREATE TRIGGER ${native.runs}_cutoff_origin BEFORE INSERT ON ${native.runs}
      WHEN EXISTS(SELECT 1 FROM ${stops} WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'Private series attempt was stopped'); END`);
    database.run(`CREATE TRIGGER ${native.receipts}_cutoff_origin BEFORE INSERT ON ${native.receipts}
      WHEN NEW.phase IN ('batch','publish') AND EXISTS(SELECT 1 FROM ${stops} WHERE id=NEW.run_id)
      BEGIN SELECT RAISE(ABORT,'Private series attempt was stopped'); END`);
    for (const prior of ['_calendar_receipts', '_calendar_block_receipts', '_calendar_hold_receipts', '_calendar_location_receipts',
      '_calendar_type_receipts', '_calendar_lifecycle_receipts', '_calendar_integration_operator_requests', '_calendar_series_receipts', '_calendar_series_child_receipts']) {
      for (const [target, lookup] of [[prior, requests], [requests, prior]]) {
        database.run(`CREATE TRIGGER ${target}_cutoff_guard_${lookup} BEFORE INSERT ON ${target}
          WHEN EXISTS(SELECT 1 FROM ${lookup} WHERE scope_id=NEW.scope_id AND principal=NEW.principal AND request_id=NEW.request_id)
          BEGIN SELECT RAISE(ABORT,'Private calendar request identity cannot be reused'); END`);
      }
    }
  })();
}

export const CALENDAR_SERIES_HORIZON_CUTOFF_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '027', description: 'Private Calendar recurring horizon stop admission', up: migrateCalendarSeriesHorizonCutoff,
});
