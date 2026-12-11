/** Additive 032. Admit only the two fixed adapters. The 010 controls and
 * appointment-driven cancellation protocol keep their original identities. */
import type { Migration } from '../migrations/migrator';
import type { TableSchema } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_NATIVE_REMINDER_EFFECT_MIGRATION, calendarNativeReminderEffectTables,
  CALENDAR_NATIVE_REMINDER_EFFECT_TABLES as t } from './realm-native-reminder-effect-migration';

export const REMINDER_PENDING = '_calendar_reminder_pending';
const pending: TableSchema = Object.freeze({
  id: 'TEXT PRIMARY KEY REFERENCES _calendar_native_reminder_effect_admissions(id)',
  scope_id: 'TEXT NOT NULL', attempts: "INTEGER NOT NULL CHECK(typeof(attempts)='integer' AND attempts BETWEEN 0 AND 8)",
  next_attempt_ms: "INTEGER CHECK((next_attempt_ms IS NULL)=(attempts=8) AND (next_attempt_ms IS NULL OR (typeof(next_attempt_ms)='integer' AND next_attempt_ms>=0)))",
});
export const REMINDER_EMAIL = '_calendar_reminder_email_outcomes';
// Each ordinal addresses one immutable candidate from the original intent.
// Never persist an address, provider response, message body or provider ID.
const email: TableSchema = Object.freeze({
  id: "TEXT PRIMARY KEY NOT NULL CHECK(length(id)=64 AND id NOT GLOB '*[^a-f0-9]*')",
  scope_id: 'TEXT NOT NULL', intent_id: `TEXT NOT NULL REFERENCES ${t.admissions}(id)`, nonce: 'TEXT NOT NULL',
  ordinal: "INTEGER NOT NULL CHECK(typeof(ordinal)='integer' AND ordinal BETWEEN 0 AND 99)",
  outcome: "TEXT NOT NULL CHECK(outcome IN ('accepted','rejected','unknown','ineligible','suppressed'))",
});
export const CALENDAR_REMINDER_ADDITIONS = Object.freeze({ ...calendarNativeReminderEffectTables, [REMINDER_PENDING]: pending, [REMINDER_EMAIL]: email });

export const CALENDAR_REMINDER_MIGRATION: Readonly<Migration> = Object.freeze({
  version: '032', description: 'Calendar participant reminders, native notification receipts and reconciliation',
  up(database: Parameters<Migration['up']>[0]) {
    const originalPolicy = `CREATE TRIGGER calendar_integration_policy_source BEFORE INSERT ON _calendar_integration_policy_history WHEN
    json_extract(NEW.policy_json,'$.ruleId') IS NOT NEW.rule_id OR json_extract(NEW.policy_json,'$.adapter') IS NOT 'observation-v1'
    OR json_extract(NEW.policy_json,'$.source.identity.scopeId') IS NOT NEW.scope_id
    OR json_extract(NEW.policy_json,'$.source.identity.ownerId') IS NOT (SELECT owner_id FROM _calendar_owner WHERE id='application')
    OR json_type(NEW.policy_json,'$.dueOffsetMs') IS NOT 'integer' OR abs(json_extract(NEW.policy_json,'$.dueOffsetMs'))>2678400000
    OR json_type(NEW.policy_json,'$.maxLatenessMs') IS NOT 'integer' OR json_extract(NEW.policy_json,'$.maxLatenessMs') NOT BETWEEN 0 AND 2678400000
    BEGIN SELECT RAISE(ABORT,'Private integration policy is inconsistent'); END`;
    const originalIntent = `CREATE TRIGGER calendar_integration_intent_parent BEFORE INSERT ON _calendar_integration_intents WHEN NOT EXISTS(
    SELECT 1 FROM _calendar_integration_policy_history h JOIN _calendar_integration_policy_current p ON p.policy_id=h.id AND p.scope_id=h.scope_id
    JOIN calendar_appointments a ON a.scope_id=h.scope_id AND a.id=NEW.appointment_id
    JOIN _calendar_effect_intents e ON e.scope_id=a.scope_id AND e.target_kind='appointment' AND e.target_id=a.id AND e.revision=a.revision
    WHERE h.id=NEW.policy_id AND h.scope_id=NEW.scope_id AND h.rule_id=NEW.rule_id AND h.epoch=NEW.policy_epoch AND p.state IN ('activating','active')
      AND a.revision=NEW.appointment_revision AND e.id=NEW.source_effect_id AND NEW.due_ms=a.start_ms+json_extract(h.policy_json,'$.dueOffsetMs')
      AND NEW.expires_ms=NEW.due_ms+json_extract(h.policy_json,'$.maxLatenessMs'))
    OR NEW.owner_id IS NOT (SELECT owner_id FROM _calendar_owner WHERE id='application') OR NEW.create_key<>'cal-create:'||NEW.id OR NEW.cancel_key<>'cal-cancel:'||NEW.id
    OR json_extract(NEW.input_json,'$.kind') IS NOT 'calendar-observation-v1' OR json_extract(NEW.input_json,'$.intentId') IS NOT NEW.id
    OR json_extract(NEW.input_json,'$.appointmentRevision') IS NOT NEW.appointment_revision OR json_extract(NEW.input_json,'$.policyEpoch') IS NOT NEW.policy_epoch
    OR (SELECT count(*) FROM json_each(NEW.input_json))<>4
    BEGIN SELECT RAISE(ABORT,'Private integration source intent is inconsistent'); END`;
    database.transaction(() => {
      const replace = (name: string, original: string, replacement: string) => {
        const row = database.query<{ sql: string }, [string]>("SELECT sql FROM main.sqlite_schema WHERE type='trigger' AND name=?").get(name);
        if (!row || row.sql !== original || replacement === original) throw new CalendarError('CALENDAR_STATE_INVALID');
        database.run(`DROP TRIGGER ${name}`);
        database.run(replacement);
      };
      CALENDAR_NATIVE_REMINDER_EFFECT_MIGRATION.up(database);
      replace('calendar_integration_policy_source', originalPolicy, originalPolicy.replace(
        "json_extract(NEW.policy_json,'$.adapter') IS NOT 'observation-v1'",
        `(json_extract(NEW.policy_json,'$.adapter') IS NOT 'observation-v1' AND (
          json_extract(NEW.policy_json,'$.adapter') IS NOT 'native-reminder-v1'
          OR json_extract(NEW.policy_json,'$.source.semanticsVersion') IS NOT 'calendar-reminder-v1'
          OR json_extract(NEW.policy_json,'$.source.definition.name') IS NOT 'zero.calendar.reminder'
          OR json_extract(NEW.policy_json,'$.source.workflow.name') IS NOT 'zero.calendar.reminder.v1'
          OR json_extract(NEW.policy_json,'$.dueOffsetMs')>0
          OR length(json_extract(NEW.policy_json,'$.recipientPolicyHash')) IS NOT 64))`));
      replace('calendar_integration_intent_parent', originalIntent, originalIntent
        .replace("NEW.create_key<>'cal-create:'||NEW.id", "NEW.create_key<>(CASE json_extract(NEW.input_json,'$.kind') WHEN 'calendar-reminder-v1' THEN 'cal-reminder-create:' ELSE 'cal-create:' END)||NEW.id")
        .replace("json_extract(NEW.input_json,'$.kind') IS NOT 'calendar-observation-v1'", `NOT EXISTS(
          SELECT 1 FROM _calendar_integration_policy_history h WHERE h.id=NEW.policy_id AND (
            (json_extract(h.policy_json,'$.adapter')='observation-v1' AND json_extract(NEW.input_json,'$.kind')='calendar-observation-v1')
            OR (json_extract(h.policy_json,'$.adapter')='native-reminder-v1' AND json_extract(NEW.input_json,'$.kind')='calendar-reminder-v1'
              AND EXISTS(SELECT 1 FROM ${t.intents} i WHERE i.id=NEW.id AND i.scope_id=NEW.scope_id AND i.owner_id=NEW.owner_id
                AND i.source_effect_id=NEW.source_effect_id AND i.rule_id=NEW.rule_id AND i.appointment_id=NEW.appointment_id
                AND i.appointment_revision=NEW.appointment_revision AND i.due_ms=NEW.due_ms AND i.expires_ms=NEW.expires_ms))))`));
      database.run(`CREATE TABLE ${REMINDER_PENDING} (${Object.entries(pending).map(([key, value]) => `"${key}" ${value}`).join(',')})`);
      database.run(`CREATE INDEX calendar_reminder_pending_due ON ${REMINDER_PENDING}(scope_id,next_attempt_ms,id)`);
      database.run(`CREATE INDEX calendar_reminder_acceptance ON ${t.accepted}(scope_id,acceptance)`);
      database.run(`CREATE TABLE ${REMINDER_EMAIL} (${Object.entries(email).map(([key, value]) => `"${key}" ${value}`).join(',')})`);
      database.run(`CREATE UNIQUE INDEX calendar_reminder_email_ordinal ON ${REMINDER_EMAIL}(intent_id,ordinal)`);
      database.run(`CREATE INDEX calendar_reminder_email_outcome ON ${REMINDER_EMAIL}(scope_id,outcome,intent_id)`);
      for (const op of ['UPDATE','DELETE']) database.run(`CREATE TRIGGER calendar_reminder_email_${op}
        BEFORE ${op} ON ${REMINDER_EMAIL} BEGIN SELECT RAISE(ABORT,'Immutable Calendar email evidence'); END`);
      database.run(`CREATE TRIGGER calendar_reminder_email_insert BEFORE INSERT ON ${REMINDER_EMAIL} WHEN
        EXISTS(SELECT 1 FROM ${REMINDER_EMAIL} WHERE id=NEW.id OR (intent_id=NEW.intent_id AND ordinal=NEW.ordinal))
        OR EXISTS(SELECT 1 FROM ${t.accepted} WHERE id=NEW.intent_id)
        OR NOT EXISTS(SELECT 1 FROM ${t.admissions} a JOIN ${t.intents} i ON i.id=a.id
          WHERE a.id=NEW.intent_id AND a.nonce=NEW.nonce AND a.scope_id=NEW.scope_id AND i.scope_id=a.scope_id
            AND json_extract(i.intent_json,'$.rule.channel')='email' AND NEW.ordinal<json_array_length(i.intent_json,'$.candidateUserIds'))
        BEGIN SELECT RAISE(ABORT,'Invalid Calendar email origin'); END`);
      database.run(`CREATE TRIGGER calendar_reminder_pending_admission AFTER INSERT ON ${t.admissions}
        BEGIN INSERT INTO ${REMINDER_PENDING}(id,scope_id,attempts,next_attempt_ms) VALUES(NEW.id,NEW.scope_id,0,NEW.admitted_ms+30000); END`);
      database.run(`CREATE TRIGGER calendar_reminder_pending_parent BEFORE INSERT ON ${REMINDER_PENDING} WHEN NEW.attempts<>0
        OR EXISTS(SELECT 1 FROM ${REMINDER_PENDING} WHERE id=NEW.id) OR EXISTS(SELECT 1 FROM ${t.accepted} WHERE id=NEW.id)
        OR NOT EXISTS(SELECT 1 FROM ${t.admissions} WHERE id=NEW.id AND scope_id=NEW.scope_id AND NEW.next_attempt_ms=admitted_ms+30000)
        BEGIN SELECT RAISE(ABORT,'Invalid reminder reconciliation origin'); END`);
      database.run(`CREATE TRIGGER calendar_reminder_pending_update BEFORE UPDATE ON ${REMINDER_PENDING}
        WHEN NEW.id<>OLD.id OR NEW.scope_id<>OLD.scope_id OR NEW.attempts<>OLD.attempts+1 OR NEW.next_attempt_ms<=OLD.next_attempt_ms
        BEGIN SELECT RAISE(ABORT,'Invalid reminder reconciliation retry'); END`);
      database.run(`CREATE TRIGGER calendar_reminder_pending_delete BEFORE DELETE ON ${REMINDER_PENDING}
        WHEN NOT EXISTS(SELECT 1 FROM ${t.accepted} WHERE id=OLD.id AND scope_id=OLD.scope_id)
        BEGIN SELECT RAISE(ABORT,'Missing reminder acceptance'); END`);
      database.run(`CREATE TRIGGER calendar_reminder_pending_settled AFTER INSERT ON ${t.accepted}
        BEGIN DELETE FROM ${REMINDER_PENDING} WHERE id=NEW.id AND scope_id=NEW.scope_id; END`);
    })();
  },
});
