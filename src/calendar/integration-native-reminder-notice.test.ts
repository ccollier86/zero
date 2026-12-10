/** Actual notification receiver and SYSTEM transactions, memory only. */
import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { applicationServiceDataScope, trustedSystemServiceDataScope } from '../auth/service-data-scope';
import { migration } from '../migrations/definitions/051_notification_effect_receipts';
import { defineNotificationTables } from '../notifications/notification.plugin';
import { NotificationService } from '../notifications/notification-service';
import { createReactiveDB } from '../sync/reactive-db';
import { registerReactiveDBCommitAdmission } from '../sync/reactive-db-commit-admission';
import { CalendarError } from './error';
import { calendarNativeReminderNoticeEffectId, createCalendarNativeReminderNoticeDestination,
  type CalendarNativeReminderNoticeIntent } from './integration-native-reminder-notice';
import { calendarHash } from './validation';

const scope = applicationServiceDataScope();
const operation = { signal: new AbortController().signal, assertCurrent() {} };
const intent = (key: string, ...candidateUserIds: string[]): CalendarNativeReminderNoticeIntent => ({ intentId: calendarHash(key), candidateUserIds });
function fixture(migrate = true) {
  const system = createReactiveDB({ mode: 'memory' });
  try {
    system.getRawDatabase().run('PRAGMA temp_store=MEMORY'); defineNotificationTables(system);
    if (migrate) migration.up({ exec: (sql: string) => system.exec(sql), query: (sql: string) => system.prepare(sql) } as unknown as Database);
    const notifications = new NotificationService(system);
    const config = { system, notifications, scope, ownerId: 'synthetic-calendar-owner', assertCurrent() {}, isRecipientCurrent: () => true };
    const counts = () => ({ notices: system.prepare('SELECT count(*) AS n FROM notifications').get(),
      receipts: migrate ? system.prepare('SELECT count(*) AS n FROM _notification_effect_receipts').get() : null });
    return { system, notifications, config, counts, close() { system.dispose(); } };
  } catch (error) { system.dispose(); throw error; }
}
function latch() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; }), waiting = new Promise<void>(resolve => { release = resolve; });
  return { entered, enter, waiting, release };
}

test('closed reminder candidates yield one private native notice, not delivery; replay preserves the accepted audience and deleted state', async () => {
  const f = fixture();
  try {
    const selected = intent('reminder-a', 'eligible-user', 'revoked-user');
    let allowed = 'eligible-user'; const checked: string[] = [];
    const dest = createCalendarNativeReminderNoticeDestination({ ...f.config, isRecipientCurrent(userId, currentIntent) {
      expect(currentIntent).toBe(selected.intentId); expect(f.system.getRawDatabase().inTransaction).toBe(true);
      checked.push(userId); return allowed === userId;
    } });
    const first = await dest.accept(selected, operation);
    expect(first).toMatchObject({ state: 'accepted', acceptance: 'native-notice', replayed: false, retained: true, delivery: 'not-proven' });
    expect(first.effectId).toBe(calendarNativeReminderNoticeEffectId('application', f.config.ownerId, selected.intentId));
    if (first.notificationId === null) throw new Error('Synthetic notification was not created.');
    const notice = f.notifications.getById(first.notificationId, scope);
    expect(notice).toMatchObject({ title: 'Appointment reminder', body: null, action_url: null, metadata: null, target_type: 'users',
      target_value: '["eligible-user"]', tenant_id: null });
    expect(checked).toEqual(['eligible-user', 'revoked-user']);
    allowed = 'revoked-user';
    expect(await dest.accept(intent('reminder-a', 'revoked-user', 'eligible-user'), operation)).toEqual({ ...first, replayed: true });
    expect(checked).toEqual(['eligible-user', 'revoked-user']);
    await expect(dest.accept(intent('reminder-a', 'revoked-user'), operation)).rejects.toMatchObject({ code: 'NOTIFICATION_EFFECT_CONFLICT' });
    f.notifications.deleteNotification(first.notificationId, scope);
    expect(await dest.accept(selected, operation)).toEqual({ ...first, replayed: true, retained: false });
    expect(f.counts()).toEqual({ notices: { n: 0 }, receipts: { n: 1 } });
  } finally { f.close(); }
});

test('a changed recipient policy is checked after SYSTEM wait, but changing a caller array cannot alter the captured intent', async () => {
  const f = fixture(), pause = latch();
  const releaseAdmission = registerReactiveDBCommitAdmission(f.system, async action => { pause.enter(); await pause.waiting; return action(); });
  let pending: Promise<unknown> | undefined;
  try {
    let allowed = true, policyCalls = 0;
    const dest = createCalendarNativeReminderNoticeDestination({ ...f.config, isRecipientCurrent(id) {
      expect(id).toBe('original-user'); policyCalls++; return allowed;
    } });
    const mutable = ['original-user'], input = { ...intent('late-reminder'), candidateUserIds: mutable };
    const started = dest.accept(input, { ...operation, assertCurrent(captured) {
      expect(captured.intentId).toBe(input.intentId);
      expect(captured.candidateUserIds).toEqual(['original-user']);
      expect(Object.isFrozen(captured.candidateUserIds)).toBe(true);
    } }); pending = started;
    await pause.entered; mutable[0] = 'late-substituted-user'; allowed = false;
    expect(f.system.getRawDatabase().inTransaction).toBe(false);
    pause.release(); const receipt = await started;
    expect(receipt).toMatchObject({ state: 'accepted', acceptance: 'empty-audience', notificationId: null, retained: false,
      replayed: false, delivery: 'not-applicable' });
    allowed = true;
    expect(await dest.accept(intent('late-reminder', 'original-user'), operation)).toEqual({ ...receipt, replayed: true });
    expect(policyCalls).toBe(1);
    expect(f.counts()).toEqual({ notices: { n: 0 }, receipts: { n: 1 } });
  } finally { pause.release(); await Promise.allSettled([pending]); releaseAdmission(); f.close(); }
});

test('authority retired or cancelled during SYSTEM admission cannot publish or fabricate an empty receipt', async () => {
  for (const cancelled of [false, true]) {
    const f = fixture(), pause = latch(), caller = new AbortController(), refused = new CalendarError('CALENDAR_FORBIDDEN');
    let current = true, pending: Promise<unknown> | undefined;
    const releaseAdmission = registerReactiveDBCommitAdmission(f.system, async action => { pause.enter(); await pause.waiting; return action(); });
    try {
      const dest = createCalendarNativeReminderNoticeDestination({ ...f.config, isRecipientCurrent() { throw new Error('Recipient policy should not execute'); } });
      pending = dest.accept(intent('effect-fenced', 'user-a'), { signal: caller.signal, assertCurrent() { if (!current) throw refused; } }).catch(error => error);
      await pause.entered;
      if (cancelled) caller.abort(refused); else current = false;
      pause.release(); expect(await pending).toBe(refused);
      expect(f.counts()).toEqual({ notices: { n: 0 }, receipts: { n: 0 } });
    } finally { pause.release(); await Promise.allSettled([pending]); releaseAdmission(); f.close(); }
  }
});

test('a lost native acknowledgement can only replay the original scoped destination, not send again', async () => {
  const f = fixture();
  const lost = new Error('Synthetic lost native acknowledgement');
  const releaseAdmission = registerReactiveDBCommitAdmission(f.system, async action => { action(); throw lost; });
  try {
    const selected = intent('same-intent', 'user-a'), dest = createCalendarNativeReminderNoticeDestination(f.config);
    expect(await dest.reconcile(selected, operation)).toBeNull();
    expect(f.counts()).toEqual({ notices: { n: 0 }, receipts: { n: 0 } });
    await expect(dest.accept(selected, operation)).rejects.toBe(lost);
    expect(f.counts()).toEqual({ notices: { n: 1 }, receipts: { n: 1 } });
    const original = await dest.reconcile(selected, operation);
    expect(original).toMatchObject({ replayed: true, acceptance: 'native-notice' });
    if (!original) throw new Error('Expected a retained synthetic acceptance.');
    await expect(dest.reconcile(intent('same-intent', 'user-b'), operation)).rejects.toMatchObject({ code: 'NOTIFICATION_EFFECT_CONFLICT' });
    const wrong = createCalendarNativeReminderNoticeDestination({ ...f.config, ownerId: 'different-owner' });
    expect(await wrong.reconcile(selected, operation)).toBeNull();
    expect(f.counts()).toEqual({ notices: { n: 1 }, receipts: { n: 1 } });
    releaseAdmission();
    expect(await dest.accept(selected, operation)).toEqual(original);
    const anotherOwner = await createCalendarNativeReminderNoticeDestination({ ...f.config, ownerId: 'another-owner' }).accept(selected, operation);
    const tenant = trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: 'synthetic-tenant' });
    const anotherScope = await createCalendarNativeReminderNoticeDestination({ ...f.config, scope: tenant }).accept(selected, operation);
    expect(new Set([original.effectId, anotherOwner.effectId, anotherScope.effectId]).size).toBe(3);
    expect(f.notifications.getById(anotherScope.notificationId!, tenant)?.tenant_id).toBe(tenant.tenantId);
    expect(f.notifications.getById(anotherScope.notificationId!, scope)).toBeNull();
    expect(f.counts()).toEqual({ notices: { n: 3 }, receipts: { n: 3 } });
  } finally { releaseAdmission(); f.close(); }
});

test('receipt-only reminder recovery never evaluates a new audience and returns nothing after authority retirement', async () => {
  const f = fixture();
  try {
    const selected = intent('empty-maintained-reminder', 'unavailable-user');
    let observations = 0;
    const dest = createCalendarNativeReminderNoticeDestination({ ...f.config, isRecipientCurrent() { observations++; return false; } });
    const acceptance = await dest.accept(selected, operation);
    expect(acceptance).toMatchObject({ acceptance: 'empty-audience', retained: false });
    expect(await dest.reconcile(selected, operation)).toEqual({ ...acceptance, replayed: true });
    expect(observations).toBe(1);
    let fences = 0;
    const refusal = new CalendarError('CALENDAR_FORBIDDEN');
    await expect(dest.reconcile(selected, { ...operation, assertCurrent() { if (++fences === 3) throw refusal; } })).rejects.toBe(refusal);
    expect(observations).toBe(1);
    expect(f.counts()).toEqual({ notices: { n: 0 }, receipts: { n: 1 } });
  } finally { f.close(); }
});

test('malformed effect/candidate packets, asynchronous eligibility and unbound receiver storage fail closed', async () => {
  const f = fixture();
  let other: ReturnType<typeof fixture> | undefined, cold: ReturnType<typeof fixture> | undefined;
  try {
    other = fixture(); cold = fixture(false);
    const dest = createCalendarNativeReminderNoticeDestination(f.config), selected = intent('malformed-reminder', 'user-a');
    const list = ['user-a']; let invoked = false;
    Object.defineProperty(list, '0', { enumerable: true, get() { invoked = true; return 'user-a'; } });
    for (const bad of [{ ...selected, title: 'Private title' }, { ...selected, intentId: 'attempt-id' }, { ...selected, candidateUserIds: list },
      { ...selected, candidateUserIds: ['user-a', 'user-a'] }, { ...selected, candidateUserIds: new Array(101).fill('user-a') }]) {
      await expect(dest.accept(bad, operation)).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
    }
    expect(invoked).toBe(false);
    const asyncFilter = createCalendarNativeReminderNoticeDestination({ ...f.config, isRecipientCurrent: (async () => true) as never });
    await expect(asyncFilter.accept(selected, operation)).rejects.toMatchObject({ code: 'AUTH_STATE_INVARIANT_FAILED' });
    const wrongBinding = createCalendarNativeReminderNoticeDestination({ ...f.config, notifications: other.notifications });
    await expect(wrongBinding.accept(selected, operation)).rejects.toMatchObject({ code: 'CALENDAR_CONFIG_INVALID' });
    const missingSchema = createCalendarNativeReminderNoticeDestination(cold.config);
    await expect(missingSchema.accept(selected, operation)).rejects.toMatchObject({ code: 'NOTIFICATION_NOT_READY' });
    expect(f.counts()).toEqual({ notices: { n: 0 }, receipts: { n: 0 } });
    expect(other.counts()).toEqual({ notices: { n: 0 }, receipts: { n: 0 } });
    expect(cold.counts()).toEqual({ notices: { n: 0 }, receipts: null });
  } finally { cold?.close(); other?.close(); f.close(); }
});
