/** Private 030. A new attempt may replace only the selected, stopped and certified attempt. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as e } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_HORIZON_RECOVERY_TABLES as recovery } from './realm-series-horizon-recovery-migration';
import { CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES as settlement, calendarSeriesHorizonSettlementTables } from './realm-series-horizon-settlement-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_TABLE, CALENDAR_SERIES_HORIZON_REDRIVE_STATE_TABLE } from './series-horizon-attempt-lineage';
import { calendarHash } from './validation';

export const CALENDAR_SERIES_HORIZON_REDRIVE_TABLES = Object.freeze({
  state: CALENDAR_SERIES_HORIZON_REDRIVE_STATE_TABLE, requests: CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_TABLE,
  activations: '_calendar_series_horizon_redrive_activations',
});
const { state, requests, activations } = CALENDAR_SERIES_HORIZON_REDRIVE_TABLES;
const prefix = 'calendar_series_horizon_redrive';
const scope = "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))";
const key = (name: string) => `TEXT NOT NULL CHECK(length(${name}) BETWEEN 1 AND 128 AND substr(${name},1,1) GLOB '[A-Za-z0-9]' AND ${name} NOT GLOB '*[^A-Za-z0-9._:-]*')`;
const hash = (name: string) => `TEXT NOT NULL CHECK(length(${name})=64 AND ${name} NOT GLOB '*[^a-f0-9]*')`;
const integer = (name: string, min: number, max = Number.MAX_SAFE_INTEGER) =>
  `INTEGER NOT NULL CHECK(typeof(${name})='integer' AND ${name} BETWEEN ${min} AND ${max})`;
const additions: Readonly<Record<string, TableSchema>> = Object.freeze({
  [state]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=30)" }),
  [requests]: Object.freeze({
    id: hash('id') + ' PRIMARY KEY', scope_id: scope, owner_id: key('owner_id'), principal: 'TEXT NOT NULL CHECK(length(principal) BETWEEN 1 AND 256)',
    user_id: key('user_id'), request_id: key('request_id'), digest: hash('digest'),
    series_id: key('series_id') + ' REFERENCES calendar_series(id)',
    previous_run_id: hash('previous_run_id') + ` REFERENCES ${settlement.certificates}(id)`,
    replacement_run_id: hash('replacement_run_id') + ` REFERENCES ${activations}(id) DEFERRABLE INITIALLY DEFERRED CHECK(replacement_run_id<>previous_run_id)`,
    ordinal: integer('ordinal', 2), head_id: key('head_id') + ` REFERENCES ${native.continuationHeads}(id)`, head_revision: integer('head_revision', 1),
    expected_enrollment_revision: integer('expected_enrollment_revision', 1),
    stop_receipt_id: hash('stop_receipt_id') + ` REFERENCES ${cutoff.requests}(id)`, certificate_digest: hash('certificate_digest'),
    accepted_ms: integer('accepted_ms', 0, 8_640_000_000_000_000),
  }),
  // The receipt's deferred FK closes only when its exact pointer swap has
  // happened. Dispatch already FK-links the original-format intent.
  [activations]: Object.freeze({ id: hash('id') + ` PRIMARY KEY REFERENCES ${e.dispatch}(id)` }),
});

export function calendarSeriesHorizonRedriveTables(): Readonly<Record<string, TableSchema>> {
  return Object.freeze({ ...calendarSeriesHorizonSettlementTables(), ...additions });
}

const frontierIndex = 'calendar_series_horizon_intent_frontier';
const intentOrigin = `${e.intents}_origin`, dueCas = `${e.due}_cas`;

/** Leave the frozen 026 migration and all of its predicates untouched. This
 * upgrade recognizes the exact installed SQL before adding one redrive branch. */
function amend(sql: string, pattern: string, replacement: string): string {
  const at = sql.indexOf(pattern);
  if (at < 0 || sql.indexOf(pattern, at + pattern.length) >= 0) throw new CalendarError('CALENDAR_STATE_INVALID');
  return sql.slice(0, at) + replacement + sql.slice(at + pattern.length);
}

export function migrateCalendarSeriesHorizonRedrive(database: Parameters<Migration['up']>[0]): void {
  database.transaction(() => {
    const schema = (name: string, type: string) => database.query<{ sql: string }, [string, string]>(
      'SELECT sql FROM main.sqlite_schema WHERE name=? AND type=?').get(name, type)?.sql;
    const requiredTables = [settlement.state, settlement.certificates, 'calendar_series', e.due, e.intents, e.dispatch, cutoff.requests, cutoff.stops, recovery.queue];
    if (requiredTables.some(name => !schema(name, 'table'))) throw new CalendarError('CALENDAR_STATE_INVALID');
    const marker = database.query<{ id: string; version: number }, []>(`SELECT id,version FROM main.${settlement.state} LIMIT 2`).all();
    const originalIntent = schema(intentOrigin, 'trigger'), originalDue = schema(dueCas, 'trigger'), originalIndex = schema(frontierIndex, 'index');
    if (marker.length !== 1 || marker[0]?.id !== 'application' || marker[0].version !== 29
      || requiredTables.slice(1).some(name => database.query(`SELECT 1 FROM main.${name} LIMIT 1`).get())
      || database.query("SELECT 1 FROM main.sqlite_schema WHERE lower(name) GLOB '_calendar_series_horizon_redrive_*' OR lower(name) GLOB 'calendar_series_horizon_redrive_*' LIMIT 1").get()
      || !originalIntent || calendarHash(originalIntent) !== 'eae9428f346729acf9bfb089448cdb0779ffcd106fe9ca64039f0cea30ded93e'
      || !originalDue || calendarHash(originalDue) !== '399d1001575fcfaadc3e774eaca9c98f751019e845b02021e0f92feafdb0253c'
      || !originalIndex || calendarHash(originalIndex) !== '7300bf15b4ee70c2f94256c192cf9a8a43d537a426afb9ca9042d085a454abaf') {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    for (const [name, columns] of Object.entries(additions)) {
      database.run(`CREATE TABLE ${name} (${Object.entries(columns).map(([column, ddl]) => `"${column}" ${ddl}`).join(',')})`);
    }
    database.run(`INSERT INTO ${state} VALUES('application',30)`);
    for (const table of [state, requests, activations]) for (const op of ['UPDATE', 'DELETE']) {
      database.run(`CREATE TRIGGER ${table}_${op.toLowerCase()} BEFORE ${op} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Private horizon redrive evidence is immutable'); END`);
    }
    database.run(`CREATE TRIGGER ${state}_insert BEFORE INSERT ON ${state}
      BEGIN SELECT RAISE(ABORT,'Private horizon redrive marker is immutable'); END`);
    for (const [name, columns] of Object.entries({ human: 'scope_id,principal,request_id', previous: 'previous_run_id', replacement: 'replacement_run_id',
      ordinal: 'scope_id,series_id,head_id,head_revision,ordinal' })) {
      database.run(`CREATE UNIQUE INDEX ${prefix}_${name} ON ${requests}(${columns})`);
    }

    // The old exact cutoff/certificate is a required causal input, not an
    // authorization to set a previously closed pointer back to open.
    database.run(`CREATE TRIGGER ${requests}_origin BEFORE INSERT ON ${requests} WHEN
      EXISTS(SELECT 1 FROM ${requests} WHERE id=NEW.id OR previous_run_id=NEW.previous_run_id OR replacement_run_id=NEW.replacement_run_id
        OR (scope_id=NEW.scope_id AND principal=NEW.principal AND request_id=NEW.request_id)
        OR (scope_id=NEW.scope_id AND series_id=NEW.series_id AND head_id=NEW.head_id AND head_revision=NEW.head_revision AND ordinal=NEW.ordinal))
      OR EXISTS(SELECT 1 FROM ${e.intents} WHERE id=NEW.replacement_run_id)
      OR NOT EXISTS(SELECT 1 FROM _calendar_owner o JOIN calendar_series s ON s.scope_id=o.scope_id AND s.owner_id=o.owner_id
        JOIN ${e.due} p ON p.id=s.id AND p.scope_id=s.scope_id AND p.state='enrolled' AND p.intent_id=NEW.previous_run_id
        JOIN ${e.intents} i ON i.id=p.intent_id AND i.scope_id=p.scope_id AND i.series_id=p.id AND i.head_id=p.head_id AND i.head_revision=p.head_revision
        JOIN ${e.dispatch} d ON d.id=i.id AND d.scope_id=i.scope_id AND d.series_id=i.series_id AND d.state<>'pending' AND d.revision=NEW.expected_enrollment_revision
        JOIN ${cutoff.stops} c ON c.id=i.id AND c.scope_id=i.scope_id AND c.series_id=i.series_id AND c.receipt_id=NEW.stop_receipt_id
        JOIN ${cutoff.requests} stop ON stop.id=c.receipt_id AND stop.scope_id=c.scope_id AND stop.series_id=c.series_id AND stop.run_id=c.id AND stop.owner_id=o.owner_id
        JOIN ${settlement.certificates} cert ON cert.id=c.id AND cert.scope_id=c.scope_id AND cert.series_id=c.series_id AND cert.owner_id=o.owner_id
          AND cert.receipt_id=c.receipt_id AND cert.certificate_digest=NEW.certificate_digest
        LEFT JOIN ${requests} parent ON parent.replacement_run_id=i.id AND parent.scope_id=i.scope_id AND parent.series_id=i.series_id
          AND parent.head_id=i.head_id AND parent.head_revision=i.head_revision
        WHERE o.id='application' AND o.scope_id=NEW.scope_id AND o.owner_id=NEW.owner_id AND s.id=NEW.series_id
          AND p.head_id=NEW.head_id AND p.head_revision=NEW.head_revision AND p.window_until_ms>NEW.accepted_ms
          AND cert.accepted_ms>=stop.accepted_ms AND NEW.accepted_ms>=cert.accepted_ms AND NEW.ordinal=COALESCE(parent.ordinal,1)+1)
      BEGIN SELECT RAISE(ABORT,'Private horizon redrive receipt origin is inconsistent'); END`);

    // Bypass the former single-intent index only for a named successor with
    // an accepted causal receipt. First attempts retain the exact old checks.
    const intentAdmission = `NOT EXISTS(SELECT 1 FROM ${e.intents} WHERE id=NEW.id)
      AND (d.state='open' AND NOT EXISTS(SELECT 1 FROM ${e.intents} prior
          WHERE prior.scope_id=NEW.scope_id AND prior.series_id=NEW.series_id AND prior.head_id=NEW.head_id AND prior.head_revision=NEW.head_revision)
        OR d.state='enrolled' AND EXISTS(SELECT 1 FROM ${requests} a JOIN ${e.intents} old ON old.id=a.previous_run_id
          WHERE a.replacement_run_id=NEW.id AND a.previous_run_id=d.intent_id AND a.scope_id=NEW.scope_id AND a.series_id=NEW.series_id
            AND a.head_id=NEW.head_id AND a.head_revision=NEW.head_revision
            AND NEW.exception_revision=old.exception_revision AND json_extract(NEW.input_json,'$.frontier')=json_extract(old.input_json,'$.frontier')
            AND json_remove(json_extract(NEW.input_json,'$.window'),'$.runId')=json_remove(json_extract(old.input_json,'$.window'),'$.runId')
            AND NEW.registration_json=old.registration_json
            AND json_extract(NEW.input_json,'$.createdAtMs')=json_extract(NEW.input_json,'$.dueAtMs')
            AND json_extract(NEW.input_json,'$.createdAtMs')<=a.accepted_ms
            AND json_extract(NEW.input_json,'$.expiresAtMs')>a.accepted_ms AND json_extract(NEW.input_json,'$.expiresAtMs')<=d.window_until_ms))`;
    const switchPointer = `(OLD.state='enrolled' AND NEW.state='enrolled' AND OLD.intent_id<>NEW.intent_id AND NEW.review_code IS NULL
        AND OLD.head_id=NEW.head_id AND OLD.head_revision=NEW.head_revision AND OLD.progress_digest=NEW.progress_digest AND OLD.window_until_ms=NEW.window_until_ms
        AND EXISTS(SELECT 1 FROM ${requests} a JOIN ${e.intents} i ON i.id=a.replacement_run_id AND i.scope_id=a.scope_id AND i.series_id=a.series_id
            AND i.head_id=a.head_id AND i.head_revision=a.head_revision
          JOIN ${e.dispatch} d ON d.id=i.id AND d.scope_id=i.scope_id AND d.series_id=i.series_id AND d.state='pending' AND d.revision=1
          WHERE a.previous_run_id=OLD.intent_id AND a.replacement_run_id=NEW.intent_id AND a.scope_id=OLD.scope_id AND a.series_id=OLD.id
            AND a.head_id=OLD.head_id AND a.head_revision=OLD.head_revision AND NOT EXISTS(SELECT 1 FROM ${cutoff.stops} WHERE id=NEW.intent_id)))`;
    database.run(`DROP INDEX ${frontierIndex}`);
    database.run(amend(originalIndex, 'CREATE UNIQUE INDEX', 'CREATE INDEX'));
    database.run(`DROP TRIGGER ${intentOrigin}`);
    database.run(amend(originalIntent, "d.state='open'", intentAdmission));
    database.run(`DROP TRIGGER ${dueCas}`);
    database.run(amend(originalDue, 'OR ((NEW.head_id<>OLD.head_id', `OR ${switchPointer}\n      OR ((NEW.head_id<>OLD.head_id`));
    // INSERT OR REPLACE must not reset retained dispatch or reopen the same
    // due position. Allow the existing publication UPSERT to advance it.
    database.run(`CREATE TRIGGER ${prefix}_dispatch_retain BEFORE INSERT ON ${e.dispatch}
      WHEN EXISTS(SELECT 1 FROM ${e.dispatch} WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'Private horizon dispatch identity is retained'); END`);
    database.run(`CREATE TRIGGER ${prefix}_due_retain BEFORE INSERT ON ${e.due}
      WHEN EXISTS(SELECT 1 FROM ${e.due} WHERE id=NEW.id AND (scope_id<>NEW.scope_id OR head_id=NEW.head_id AND head_revision<>NEW.head_revision-1))
      BEGIN SELECT RAISE(ABORT,'Private horizon due identity is retained'); END`);
    database.run(`CREATE TRIGGER ${activations}_origin BEFORE INSERT ON ${activations} WHEN
      EXISTS(SELECT 1 FROM ${activations} WHERE id=NEW.id)
      OR NOT EXISTS(SELECT 1 FROM ${requests} a JOIN ${e.due} p ON p.id=a.series_id AND p.scope_id=a.scope_id AND p.state='enrolled'
        AND p.intent_id=a.replacement_run_id AND p.head_id=a.head_id AND p.head_revision=a.head_revision WHERE a.replacement_run_id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'Private horizon redrive activation has no selected replacement'); END`);
    database.run(`CREATE TRIGGER ${activations}_select AFTER UPDATE ON ${e.due}
      WHEN OLD.state='enrolled' AND NEW.state='enrolled' AND OLD.intent_id<>NEW.intent_id
      BEGIN INSERT INTO ${activations}(id) VALUES(NEW.intent_id); END`);

    // The 027 cutoff alone is insufficient for a live-pointer protocol:
    // a signed stale envelope must also fail if the frontier now points to
    // another attempt. The publish receipt still sees the old due projection;
    // its existing AFTER trigger advances the frontier only after this fence.
    const live = (id: string, scopeId: string, seriesId: string) => `EXISTS(SELECT 1 FROM ${e.due} p
      JOIN ${e.intents} i ON i.id=p.intent_id AND i.scope_id=p.scope_id AND i.series_id=p.id AND i.head_id=p.head_id AND i.head_revision=p.head_revision
      WHERE p.id=${seriesId} AND p.scope_id=${scopeId} AND p.state='enrolled' AND i.id=${id}
        AND NOT EXISTS(SELECT 1 FROM ${cutoff.stops} WHERE id=i.id))`;
    database.run(`CREATE TRIGGER ${prefix}_run_origin BEFORE INSERT ON ${native.runs} WHEN NEW.kind='horizon'
      AND NOT ${live('NEW.id', 'NEW.scope_id', 'NEW.series_id')}
      BEGIN SELECT RAISE(ABORT,'Private horizon attempt is not selected and open'); END`);
    for (const [suffix, table, filter] of [ ['receipt', native.receipts, "NEW.phase IN ('batch','publish') AND "],
      ['seal', native.seals, ''], ['publication', native.publications, ''] ] as const) {
      database.run(`CREATE TRIGGER ${prefix}_${suffix}_origin BEFORE INSERT ON ${table} WHEN ${filter}
        EXISTS(SELECT 1 FROM ${native.runs} r WHERE r.id=NEW.run_id AND r.kind='horizon' AND NOT ${live('r.id', 'r.scope_id', 'r.series_id')})
        BEGIN SELECT RAISE(ABORT,'Private horizon attempt is not selected and open'); END`);
    }

    const humanTables = ['_calendar_receipts', '_calendar_block_receipts', '_calendar_hold_receipts', '_calendar_location_receipts',
      '_calendar_type_receipts', '_calendar_lifecycle_receipts', '_calendar_integration_operator_requests', '_calendar_series_receipts',
      '_calendar_series_child_receipts', cutoff.requests];
    for (const [index, prior] of humanTables.entries()) {
      for (const [direction, target, lookup] of [['from', prior, requests], ['to', requests, prior]] as const) {
        database.run(`CREATE TRIGGER ${prefix}_human_${direction}_${index} BEFORE INSERT ON ${target}
          WHEN EXISTS(SELECT 1 FROM ${lookup} WHERE scope_id=NEW.scope_id AND principal=NEW.principal AND request_id=NEW.request_id)
          BEGIN SELECT RAISE(ABORT,'Private calendar request identity cannot be reused'); END`);
      }
    }
  })();
}

export const CALENDAR_SERIES_HORIZON_REDRIVE_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '030', description: 'Private Calendar recurring horizon audited redrive', up: migrateCalendarSeriesHorizonRedrive,
});
