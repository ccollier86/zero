/** Private source writer and true SQLite migrations, using MEMORY only. The
 * signed reminder actor and destination lookup are deliberately not registered. */
import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession } from '../databases/database-read-query-capability';
import { defineDatabaseRealm, runDatabaseRealmCommand, runDatabaseRealmQuery } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import { jobOccurrenceId } from '../jobs/model';
import { jobSourceScheduleId } from '../jobs/source-model';
import { createReactiveDB } from '../sync/reactive-db';
import { CalendarError, calendarCommand, readCalendarRejection, type CalendarErrorCode } from './error';
import { admitCalendarNativeReminderEffectOnWriter, calendarNativeReminderJobsCreateKey, captureCalendarNativeReminderEffectOnWriter,
  readCalendarNativeReminderEffect, settleCalendarNativeReminderEffectOnWriter, type CalendarNativeReminderEffectIntent,
  type CalendarNativeReminderEffectView, type CalendarNativeReminderRuleBinding, type CalendarNativeReminderSourceAuthority } from './integration-native-reminder-effect';
import { calendarNativeReminderNoticeEffectId } from './integration-native-reminder-notice';
import { calendarRealm } from './realm';
import { CALENDAR_NATIVE_REMINDER_EFFECT_MIGRATION, calendarNativeReminderEffectTables,
  CALENDAR_NATIVE_REMINDER_EFFECT_TABLES as t } from './realm-native-reminder-effect-migration';
import { calendarHash } from './validation';

const time = Date.parse('2026-12-02T12:00:00Z');
const noticeId = 'n_10000000-0000-4000-8000-000000000001';
const originalInstance = 'synthetic-exact-torrent-instance';
const otherInstance = 'other-synthetic-torrent-instance';
const notCurrent = new CalendarError('CALENDAR_FORBIDDEN');

function fixture() {
  const db = createReactiveDB({ mode: 'memory' }), raw = db.getRawDatabase(), clock = spyOn(Date, 'now').mockReturnValue(time);
  let current = true, captureCurrent = true, executionCurrent = true, receiptCurrent = true;
  let executionChecks = 0, receiptChecks = 0, afterExecutionCheck = () => {};
  const scopeId = 'application', ownerId = 'synthetic-reminder-owner';
  const actor = { scopeId, userId: 'synthetic-user', principal: 'synthetic.session', manageAll: true, createOwn: true };
  const authority: CalendarNativeReminderSourceAuthority = { scopeId, ownerId,
    assertCurrent() { if (!current) throw notCurrent; },
    assertCaptureCurrent() { if (!captureCurrent) throw notCurrent; },
    assertExecutionCurrent() { executionChecks++; if (!executionCurrent) throw notCurrent; afterExecutionCheck(); },
    assertDestinationEvidence() { receiptChecks++; if (!receiptCurrent) throw notCurrent; } };
  const notifyRule = { id: 'native-notice', version: '1', epoch: 4,
    source: { domain: 'calendar.native-reminder', databaseId: 'calendar:' + calendarHash(scopeId), ownerId, scopeId, rootHash: 'a'.repeat(64) },
    sourceGeneration: 8, policyHash: 'b'.repeat(64), workflowHash: 'c'.repeat(64), dueOffsetMs: -30_000, maxLatenessMs: 5_000 } satisfies CalendarNativeReminderRuleBinding;
  try {
    raw.run('PRAGMA temp_store=MEMORY'); raw.run('PRAGMA foreign_keys=ON');
    const adapt = <T>(value: T) => value as unknown as DatabaseSerializableValue;
    const commandTables = { ...calendarRealm.tables, ...calendarNativeReminderEffectTables };
    const realm = defineDatabaseRealm({ name: 'synthetic-native-reminder-effect', version: '1', tables: commandTables, migrations: [],
      commands: { ...calendarRealm.commands,
        'draft.capture': (context, input) => adapt(calendarCommand(() => captureCalendarNativeReminderEffectOnWriter(context, authority, input))),
        'draft.admit': (context, input) => adapt(calendarCommand(() => admitCalendarNativeReminderEffectOnWriter(context, authority, input))),
        'draft.settle': (context, input) => adapt(calendarCommand(() => settleCalendarNativeReminderEffectOnWriter(context, authority, input))),
      },
      queries: { 'draft.effect': (context, input) => adapt(readCalendarNativeReminderEffect(context, authority, input as string)) },
    });
    for (const [name, schema] of Object.entries(calendarRealm.tables)) db.defineTable(name, schema);
    for (const migration of calendarRealm.migrations) migration.up(raw);
    CALENDAR_NATIVE_REMINDER_EFFECT_MIGRATION.up(raw);
    for (const [name, schema] of Object.entries(calendarNativeReminderEffectTables)) db.defineTable(name, schema);
    const command = <T = unknown>(name: string, content: unknown): T => {
      const result = runDatabaseRealmCommand(realm, db, name, adapt(content)) as unknown as { value: T };
      return result.value;
    };
    const read = (id: string): CalendarNativeReminderEffectView | null => {
      const copy = Database.deserialize(raw.serialize(), { readonly: true, strict: true });
      try { return withDatabaseReadQuerySession(createDatabaseReadQuerySession(copy), context =>
        runDatabaseRealmQuery(realm, context, 'draft.effect', id)) as unknown as CalendarNativeReminderEffectView | null; }
      finally { copy.close(); }
    };
    command('calendar.owner.bind', { ownerId, scopeId });
    command('calendar.resource.create', { actor, id: 'resource', requestId: 'create-resource', label: 'PRIVATE_FIXTURE_RESOURCE', kind: 'room', ownerId: null, timeZone: 'UTC' });
    command('calendar.appointment.create', { actor, requestId: 'create-appointment', id: 'original-appointment', resourceIds: ['resource'],
      title: 'PRIVATE_FIXTURE_APPOINTMENT', startAt: new Date(time + 60_000).toISOString(), endAt: new Date(time + 120_000).toISOString(),
      timeZone: 'UTC', bufferBeforeMinutes: 0, bufferAfterMinutes: 0 });
    const origin = raw.query<{ id: string }, []>("SELECT id FROM _calendar_effect_intents WHERE target_id='original-appointment' AND revision=1").get()!;
    const input = { sourceEffectId: origin.id, appointmentId: 'original-appointment', appointmentRevision: 1, rule: notifyRule,
      candidateUserIds: ['user-two', 'user-one'] };
    const capture = (value: unknown = input) => command<CalendarNativeReminderEffectIntent>('draft.capture', value);
    const execute = (intent: CalendarNativeReminderEffectIntent, instanceId = originalInstance, nonce = 'source-nonce') => {
      const scheduleId = jobSourceScheduleId(intent.rule.source, calendarNativeReminderJobsCreateKey(intent.intentId));
      return { intentId: intent.intentId, nonce, execution: { instanceId, scheduleId, occurrenceId: jobOccurrenceId(scheduleId, 1, intent.dueAtMs),
        sourceGeneration: notifyRule.sourceGeneration, policyHash: notifyRule.policyHash, workflowHash: notifyRule.workflowHash } };
    };
    const admit = (intent: CalendarNativeReminderEffectIntent, value: unknown = execute(intent)) =>
      command<{ transition: 'inserted' | 'retained'; view: CalendarNativeReminderEffectView }>('draft.admit', value);
    const result = (intent: CalendarNativeReminderEffectIntent, id: string | null = noticeId) => ({ intentId: intent.intentId, nonce: 'source-nonce',
      instanceId: originalInstance, receipt: { effectId: calendarNativeReminderNoticeEffectId(scopeId, ownerId, intent.intentId),
        acceptance: id === null ? 'empty-audience' : 'native-notice', notificationId: id } });
    const settle = (intent: CalendarNativeReminderEffectIntent, value: unknown = result(intent)) => command<CalendarNativeReminderEffectView>('draft.settle', value);
    const cancel = () => command('calendar.appointment.cancel', { actor, requestId: 'cancel-original', id: 'original-appointment', expectedRevision: 1, confirmed: true });
    return { raw, db, input, capture, execute, admit, read, settle, result, cancel,
      time: (value: number) => clock.mockReturnValue(value), revokeOwner: () => { current = false; }, retireRule: () => { executionCurrent = false; captureCurrent = false; },
      setReceiptProof: (yes: boolean) => { receiptCurrent = yes; }, raceExecution: (callback: () => void) => { afterExecutionCheck = callback; },
      checks: () => ({ executionChecks, receiptChecks }), close: () => { try { db.dispose(); } finally { clock.mockRestore(); } } };
  } catch (error) { try { db.dispose(); } finally { clock.mockRestore(); } throw error; }
}
function rejects(action: () => unknown, code: CalendarErrorCode) {
  try { action(); throw new Error('Expected synthetic native reminder rejection'); }
  catch (error) { expect(readCalendarRejection(error)?.code ?? (error as CalendarError).code).toBe(code); }
}

test('source capture seals one exact canonical appointment effect, canonical candidates and logical rule identity', () => {
  const f = fixture(); try {
    rejects(() => f.capture({ ...f.input, sourceEffectId: 'unrelated-effect' }), 'CALENDAR_INTENT_CONFLICT');
    rejects(() => f.capture({ ...f.input, rule: { ...f.input.rule, source: { ...f.input.rule.source, ownerId: 'other-owner' } } }), 'CALENDAR_FORBIDDEN');
    rejects(() => f.capture({ ...f.input, candidateUserIds: ['user-one', 'user-one'] }), 'CALENDAR_INPUT_INVALID');
    const intent = f.capture();
    expect(intent).toMatchObject({ candidateUserIds: ['user-one', 'user-two'], dueAtMs: time + 30_000, expiresAtMs: time + 35_000 });
    expect(JSON.stringify(intent)).not.toContain('PRIVATE_FIXTURE');
    expect(f.read(intent.intentId)).toEqual({ state: 'awaiting-execution', intent });
    const seq = f.db.currentSeq;
    expect(f.capture({ ...f.input, candidateUserIds: ['user-one', 'user-two'] })).toEqual(intent);
    rejects(() => f.capture({ ...f.input, candidateUserIds: ['user-one'] }), 'CALENDAR_INTENT_CONFLICT');
    rejects(() => f.capture({ ...f.input, rule: { ...f.input.rule, epoch: 5 } }), 'CALENDAR_INTENT_CONFLICT');
    expect(f.db.currentSeq).toBe(seq);
  } finally { f.close(); }
});

test('effect admission fences exact Jobs/Torrent identity, final time, current rule and appointment revision', () => {
  const f = fixture(); try {
    const intent = f.capture(), packet = f.execute(intent);
    rejects(() => f.admit(intent), 'CALENDAR_POLICY_STALE');
    f.time(intent.dueAtMs);
    rejects(() => f.admit(intent, { ...packet, execution: { ...packet.execution, occurrenceId: 'foreign-occurrence' } }), 'CALENDAR_INTENT_CONFLICT');
    rejects(() => f.admit(intent, { ...packet, execution: { ...packet.execution, sourceGeneration: packet.execution.sourceGeneration + 1 } }), 'CALENDAR_INTENT_CONFLICT');
    f.raceExecution(() => { f.time(intent.expiresAtMs + 1); });
    rejects(() => f.admit(intent), 'CALENDAR_POLICY_STALE');
    f.raceExecution(() => {}); f.time(intent.dueAtMs);
    f.retireRule(); rejects(() => f.admit(intent), 'CALENDAR_FORBIDDEN');
    f.cancel(); rejects(() => f.admit(intent), 'CALENDAR_POLICY_STALE');
    expect(f.read(intent.intentId)).toEqual({ state: 'awaiting-execution', intent });
    expect(f.db.get(t.admissions, intent.intentId)).toBeNull();
  } finally { f.close(); }
});

test('a unique admitted effect is already uncertain and cannot re-admit after a lost acknowledgement or on another instance', () => {
  const f = fixture(); try {
    const intent = f.capture(); f.time(intent.dueAtMs);
    rejects(() => f.settle(intent), 'CALENDAR_INTENT_CONFLICT');
    const start = f.admit(intent);
    expect(start).toMatchObject({ transition: 'inserted', view: { state: 'outcome-unknown', admission: { nonce: 'source-nonce' } } });
    f.retireRule(); f.time(intent.expiresAtMs + 1);
    const seq = f.db.currentSeq;
    expect(f.read(intent.intentId)).toEqual(start.view);
    expect(f.admit(intent)).toEqual({ transition: 'retained', view: start.view });
    expect(f.admit(intent, f.execute(intent, otherInstance, 'different-nonce'))).toEqual({ transition: 'retained', view: start.view });
    expect(f.checks()).toEqual({ executionChecks: 1, receiptChecks: 0 });
    expect(f.db.currentSeq).toBe(seq); expect(f.db.get(t.accepted, intent.intentId)).toBeNull();
  } finally { f.close(); }
});

for (const notificationId of [null, noticeId]) test('only exact positive receipt evidence resolves unknown after retirement: ' + (notificationId ? 'notice' : 'empty'), () => {
  const f = fixture(); try {
    const intent = f.capture(); f.time(intent.dueAtMs); f.admit(intent);
    f.cancel(); f.retireRule(); f.time(intent.expiresAtMs + 90_000);
    const packet = f.result(intent, notificationId);
    rejects(() => f.settle(intent, { ...packet, receipt: null }), 'CALENDAR_INPUT_INVALID');
    rejects(() => f.settle(intent, { ...packet, instanceId: otherInstance }), 'CALENDAR_INTENT_CONFLICT');
    rejects(() => f.settle(intent, { ...packet, nonce: 'unbound-nonce' }), 'CALENDAR_INTENT_CONFLICT');
    rejects(() => f.settle(intent, { ...packet, receipt: { ...packet.receipt, effectId: 'other-effect' } }), 'CALENDAR_INTENT_CONFLICT');
    f.setReceiptProof(false); rejects(() => f.settle(intent, packet), 'CALENDAR_FORBIDDEN');
    expect(f.read(intent.intentId)).toMatchObject({ state: 'outcome-unknown' });
    f.setReceiptProof(true); const settled = f.settle(intent, packet);
    expect(settled).toMatchObject({ state: 'accepted', receipt: packet.receipt });
    expect(f.read(intent.intentId)).toEqual(settled);
    const seq = f.db.currentSeq;
    expect(f.settle(intent, packet)).toEqual(settled); expect(f.db.currentSeq).toBe(seq);
    rejects(() => f.settle(intent, f.result(intent, notificationId === null ? noticeId : null)), 'CALENDAR_INTENT_CONFLICT');
    f.revokeOwner();
    expect(() => f.read(intent.intentId)).toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
  } finally { f.close(); }
});

test('SQLite guards prevent replacing retained intent, admission or acceptance, including REPLACE without recursive delete', () => {
  const f = fixture(); try {
    const intent = f.capture(); f.time(intent.dueAtMs); f.admit(intent); f.settle(intent);
    f.raw.run('PRAGMA recursive_triggers=OFF');
    for (const table of Object.values(t)) {
      expect(() => f.raw.run(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`)).toThrow();
      expect(() => f.raw.run(`UPDATE ${table} SET id=id`)).toThrow();
      expect(() => f.raw.run(`DELETE FROM ${table}`)).toThrow();
    }
    expect(f.read(intent.intentId)).toMatchObject({ state: 'accepted' });
    expect(f.raw.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { f.close(); }
});
