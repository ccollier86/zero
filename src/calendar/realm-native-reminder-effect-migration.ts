/** Effect sub-ledger composed by the managed Calendar 032 migration, never
 * registered independently of its admission and recovery authority. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';

export const CALENDAR_NATIVE_REMINDER_EFFECT_TABLES = Object.freeze({
  marker: '_calendar_native_reminder_effect_marker', intents: '_calendar_native_reminder_effect_intents',
  admissions: '_calendar_native_reminder_effect_admissions', accepted: '_calendar_native_reminder_effect_accepted',
});
const { marker, intents, admissions, accepted } = CALENDAR_NATIVE_REMINDER_EFFECT_TABLES;
const hash = (key: string) => `TEXT NOT NULL CHECK(length(${key})=64 AND ${key} NOT GLOB '*[^a-f0-9]*')`;
const seriesKey = (key: string, max = 128) => `TEXT NOT NULL CHECK(length(${key}) BETWEEN 1 AND ${max} AND substr(${key},1,1) GLOB '[A-Za-z0-9]' AND ${key} NOT GLOB '*[^A-Za-z0-9._:-]*')`;
const uint = (key: string, min = 0, max = 9_007_199_254_740_991) => `INTEGER NOT NULL CHECK(typeof(${key})='integer' AND ${key} BETWEEN ${min} AND ${max})`;
const scope = "TEXT NOT NULL CHECK(scope_id='application' OR (substr(scope_id,1,7)='tenant:' AND length(scope_id) BETWEEN 8 AND 263))";
const time = (key: string) => uint(key, 0, 8_640_000_000_000_000);
export const calendarNativeReminderEffectTables: Readonly<Record<string, TableSchema>> = Object.freeze({
  [marker]: Object.freeze({ id: "TEXT PRIMARY KEY NOT NULL CHECK(id='application')", version: "INTEGER NOT NULL CHECK(typeof(version)='integer' AND version=32)" }),
  [intents]: Object.freeze({ id: hash('id') + ' PRIMARY KEY', scope_id: scope, owner_id: seriesKey('owner_id'),
    source_effect_id: seriesKey('source_effect_id') + ' REFERENCES _calendar_effect_intents(id)',
    appointment_id: seriesKey('appointment_id') + ' REFERENCES calendar_appointments(id)', appointment_revision: uint('appointment_revision', 1),
    rule_id: seriesKey('rule_id', 64), intent_json: 'TEXT NOT NULL CHECK(length(intent_json) BETWEEN 2 AND 32768 AND json_valid(intent_json))',
    digest: hash('digest'), due_ms: time('due_ms'), expires_ms: time('expires_ms') + ' CHECK(expires_ms>=due_ms)', captured_ms: time('captured_ms') }),
  [admissions]: Object.freeze({ id: hash('id') + ` PRIMARY KEY REFERENCES ${intents}(id)`, scope_id: scope,
    owner_id: seriesKey('owner_id'), nonce: seriesKey('nonce'), execution_json: 'TEXT NOT NULL CHECK(length(execution_json) BETWEEN 2 AND 4096 AND json_valid(execution_json))',
    admitted_ms: time('admitted_ms') }),
  [accepted]: Object.freeze({ id: hash('id') + ` PRIMARY KEY REFERENCES ${admissions}(id)`, scope_id: scope,
    owner_id: seriesKey('owner_id'), nonce: seriesKey('nonce'), effect_id: seriesKey('effect_id', 200) + ' UNIQUE',
    acceptance: "TEXT NOT NULL CHECK(acceptance IN ('native-notice','empty-audience','email-accepted','email-rejected','email-partial','email-suppressed'))",
    notification_id: "TEXT UNIQUE CHECK(notification_id IS NULL OR length(notification_id) BETWEEN 1 AND 128) CHECK((acceptance='native-notice')=(notification_id IS NOT NULL))",
    accepted_ms: time('accepted_ms') }),
});

export const CALENDAR_NATIVE_REMINDER_EFFECT_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '032', description: 'Private Calendar native reminder effect intent, admission and destination acceptance',
  up(database: Parameters<Migration['up']>[0]) {
    database.transaction(() => {
      if (database.query("SELECT 1 FROM main.sqlite_schema WHERE lower(name) GLOB '_calendar_native_reminder_effect_*' LIMIT 1").get()
        || !database.query("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='_calendar_effect_intents'").get()) {
        throw new CalendarError('CALENDAR_STATE_INVALID');
      }
      for (const [name, fields] of Object.entries(calendarNativeReminderEffectTables)) {
        database.run(`CREATE TABLE ${name} (${Object.entries(fields).map(([key, value]) => `"${key}" ${value}`).join(',')})`);
      }
      database.run(`INSERT INTO ${marker} VALUES('application',32)`);
      database.run(`CREATE UNIQUE INDEX ${intents}_semantic ON ${intents}(scope_id,owner_id,source_effect_id,rule_id)`);
      for (const table of [marker, intents, admissions, accepted]) for (const verb of ['UPDATE', 'DELETE']) {
        database.run(`CREATE TRIGGER ${table}_${verb.toLowerCase()} BEFORE ${verb} ON ${table}
          BEGIN SELECT RAISE(ABORT,'Private Calendar reminder evidence is immutable'); END`);
      }
      database.run(`CREATE TRIGGER ${marker}_insert BEFORE INSERT ON ${marker}
        BEGIN SELECT RAISE(ABORT,'Private Calendar reminder effect marker is immutable'); END`);
      database.run(`CREATE TRIGGER ${intents}_insert BEFORE INSERT ON ${intents} WHEN
        EXISTS(SELECT 1 FROM ${intents} WHERE id=NEW.id OR (scope_id=NEW.scope_id AND owner_id=NEW.owner_id AND source_effect_id=NEW.source_effect_id AND rule_id=NEW.rule_id))
        OR NOT EXISTS(SELECT 1 FROM _calendar_owner o JOIN calendar_appointments p ON p.scope_id=o.scope_id
          JOIN _calendar_effect_intents e ON e.scope_id=o.scope_id AND e.target_kind='appointment' AND e.target_id=p.id AND e.revision=p.revision
          WHERE o.id='application' AND o.scope_id=NEW.scope_id AND o.owner_id=NEW.owner_id AND p.id=NEW.appointment_id
            AND p.revision=NEW.appointment_revision AND e.id=NEW.source_effect_id AND p.status<>'cancelled')
        BEGIN SELECT RAISE(ABORT,'Private Calendar reminder effect origin is inconsistent'); END`);
      database.run(`CREATE TRIGGER ${admissions}_insert BEFORE INSERT ON ${admissions} WHEN EXISTS(SELECT 1 FROM ${admissions} WHERE id=NEW.id)
        OR NOT EXISTS(SELECT 1 FROM ${intents} i JOIN calendar_appointments p ON p.id=i.appointment_id AND p.scope_id=i.scope_id
          WHERE i.id=NEW.id AND i.scope_id=NEW.scope_id AND i.owner_id=NEW.owner_id AND p.revision=i.appointment_revision
            AND p.status<>'cancelled' AND NEW.admitted_ms BETWEEN i.due_ms AND i.expires_ms)
        BEGIN SELECT RAISE(ABORT,'Private Calendar reminder effect admission is inconsistent'); END`);
      database.run(`CREATE TRIGGER ${accepted}_insert BEFORE INSERT ON ${accepted} WHEN EXISTS(SELECT 1 FROM ${accepted} WHERE id=NEW.id OR effect_id=NEW.effect_id OR notification_id=NEW.notification_id)
        OR NOT EXISTS(SELECT 1 FROM ${admissions} a WHERE a.id=NEW.id AND a.scope_id=NEW.scope_id AND a.owner_id=NEW.owner_id AND a.nonce=NEW.nonce)
        BEGIN SELECT RAISE(ABORT,'Private Calendar reminder effect acceptance is inconsistent'); END`);
    })();
  },
});
