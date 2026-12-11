/** Actual source writer, Jobs/Torrent seal and SYSTEM notification receipt.
 * All handles are synthetic MEMORY. Actor transport, wake and eligibility are doubles. */
import { expect, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { memorySourceJobsFixture, untilMemoryJobs } from '../jobs/test-support/memory-source-fixture';
import { migration as notices } from '../migrations/definitions/051_notification_effect_receipts';
import { defineNotificationTables } from '../notifications/notification.plugin';
import { NotificationService } from '../notifications/notification-service';
import { createEmailRuntime } from '../email/runtime';
import type { EmailMessage } from '../email/types';
import { createCalendarReminderEmail } from './reminder-email';
import { REMINDER_EMAIL } from './reminder-migration';
import { CALENDAR_REMINDER_JOB, CALENDAR_REMINDER_WORKFLOW, calendarReminderPinInput, registerCalendarReminderWorkflow } from './integration-catalog';
import { CalendarIntegrationCoordinator } from './integration-coordinator';
import { createCalendarNativeReminderNoticeDestination } from './integration-native-reminder-notice';
import { managedCalendarRealm as realm } from './managed-realm';
import { resolveCalendarReminders } from './reminder-config';
import { reconcileCalendarReminders, type CalendarReminderResult } from './reminder-dispatch';
import { memoryCalendarServiceFixture } from './test-support/memory-service-fixture';
import { calendarHash } from './validation';
import type { StepContext } from '../workflows/types';

const rule = { id: 'before', version: '1', channel: 'notification', dueOffsetMs: -60_000, maxLatenessMs: 60_000 } as const;
test('reminders opt in only through bounded fixed rules and an explicit evidence-only declaration', () => {
  expect(resolveCalendarReminders(false)).toBe(false);
  const config = { mode: 'active', rules: [rule] } as const;
  const admitted = resolveCalendarReminders(config);
  expect(admitted).toEqual(config);
  expect(admitted && Object.isFrozen(admitted.rules[0])).toBe(true);
  expect(resolveCalendarReminders({ mode: 'evidence-only', rules: [] })).toEqual({ mode: 'evidence-only', rules: [] });
  expect(resolveCalendarReminders({ ...config, rules: [{ ...rule, channel: 'email' }] })).toMatchObject({ rules: [{ channel: 'email' }] });
  for (const rules of [[], [rule, rule], [{ ...rule, dueOffsetMs: 1 }], [{ ...rule, channel: 'sms' }], [{ ...rule, onSend() {} }]]) {
    expect(() => resolveCalendarReminders({ ...config, rules })).toThrow();
  }
  expect(() => resolveCalendarReminders({ ...config, mode: 'evidence-only' })).toThrow();
});

type EmailMode = 'email' | 'email-unknown' | 'email-partial' | 'email-eligibility' | 'email-lost' | 'email-rejected' | 'email-cancel' | 'email-audit';
async function fixture(mode: 'notice' | 'revoked' | 'lost' | 'cancel' | 'interrupted' | EmailMode) {
  const isMail = mode.startsWith('email'), messages: EmailMessage[] = [];
  const auditOutcomes: string[] = [];
  const auditGate = Promise.withResolvers<void>();
  let mail: ReturnType<typeof createCalendarReminderEmail> | undefined;
  const results: CalendarReminderResult[] = [], failures: unknown[] = [];
  let coordinator: CalendarIntegrationCoordinator | undefined, jobs: Awaited<ReturnType<typeof memorySourceJobsFixture>> | undefined;
  let clock: ReturnType<typeof spyOn<typeof Date, 'now'>> | undefined, sends = 0;
  let before: (() => Promise<void>) | undefined;
  const calendar = memoryCalendarServiceFixture({ realm, tenancy: 'single', config: { participants: { userEligibility: 'user' } },
    participantDirectory: { assertBindable() {}, resolve: () => [], list: () => ({ items: [], truncated: false, nextAfter: null }), subscribe: () => () => {} } });
  const close = async () => {
    auditGate.resolve();
    try { await coordinator?.drain(); await jobs?.close(); }
    finally { try { await coordinator?.closeEvidence(); await mail?.close(); } finally { try { await calendar.close(); } finally { clock?.mockRestore(); } } }
  };
  try {
    const { system } = calendar;
    defineNotificationTables(system); notices.up({ exec: (sql: string) => system.exec(sql), query: (sql: string) => system.prepare(sql) } as unknown as Database);
    const notifications = new NotificationService(system);
    jobs = await memorySourceJobsFixture({ definition: CALENDAR_REMINDER_JOB,
      registerWorkflow(registry) { registerCalendarReminderWorkflow(registry, () => ({ async executeReminder(context: StepContext) {
        try {
          await before?.();
          const outcome = await coordinator!.executeReminder(context);
          results.push(outcome);
          if (mode === 'notice' || isMail) results.push(await coordinator!.executeReminder(context));
          return outcome;
        } catch (error) { failures.push(error); throw error; }
      } })); } });
    clock = spyOn(Date, 'now').mockImplementation(() => jobs!.now());
    const session = calendar.session('manager', { manager: true });
    const resource = await session.api.resources.create({ label: 'PRIVATE_RESOURCE', kind: 'room', timeZone: 'UTC' }, { idempotencyKey: 'resource' });
    const record = calendar.runtime.integrationOwners()[0]!, owner = calendar.runtime.forIntegrationOwner(record);
    const participants = isMail ? ['a','b','c','d'] : ['participant'];
    let cancel: (() => Promise<void>) | undefined;
    if (isMail) {
      system.exec('CREATE TABLE users (user_id TEXT PRIMARY KEY, email TEXT, email_generation INTEGER)');
      system.exec('CREATE TABLE _auth_user_contacts (user_id TEXT PRIMARY KEY, email_proof_generation INTEGER, email_proved_at INTEGER)');
      for (const id of participants) {
        system.prepare('INSERT INTO users VALUES (?,?,?)').run(id, id + '@example.test', id === 'c' ? 2 : 1);
        system.prepare('INSERT INTO _auth_user_contacts VALUES (?,1,1)').run(id);
      }
      let admitted = 0, revoked = false;
      const email = createEmailRuntime({ from: 'sender@example.test', provider: {
        name: 'test-mail',
        async send(message) {
          messages.push(message);
          if (cancel) { const stop = cancel; cancel = undefined; await stop(); }
          if (mode === 'email-unknown') throw new Error('PRIVATE lost SMTP response');
          const to = String(message.to);
          return mode === 'email-rejected' || (mode === 'email-partial' && to === 'b@example.test')
            ? { provider: 'test-mail', accepted: [], rejected: [to] }
            : { provider: 'test-mail', accepted: [to], sentCopy: 'failed' };
        },
      } }, {}, undefined, mode !== 'email-audit' ? {} : { audit: { prepare() { return {
        async admit() {
          if (++admitted === 2) {
            // Both envelopes have already been captured. Change one to a new,
            // proved mailbox and revoke the other during the audit wait.
            system.exec("UPDATE users SET email='new@example.test',email_generation=2 WHERE user_id='a'");
            system.exec("UPDATE _auth_user_contacts SET email_proof_generation=2 WHERE user_id='a'");
            revoked = true;
            auditGate.resolve();
          }
          await auditGate.promise;
        },
        async finish(outcome) { auditOutcomes.push(outcome); },
      }; } } });
      mail = createCalendarReminderEmail({ system, email, assertCurrent: owner.assertCurrent.bind(owner),
        eligible: (_owner, id) => mode !== 'email-eligibility' && (id !== 'd' || mode === 'email-cancel') && !(revoked && id === 'b') });
    }
    const noticesOnly = createCalendarNativeReminderNoticeDestination({ system, notifications, scope: owner.scope, ownerId: record.owner_id,
      assertCurrent: () => owner.assertCurrent(), isRecipientCurrent: id => mode !== 'revoked' && id === 'participant' });
    const destination = { ...noticesOnly, ...(mail ? { email: mail.dispatch } : {}) };
    coordinator = new CalendarIntegrationCoordinator({ rules: [], jobs: jobs.service,
      pin() { throw new Error('No observation graph'); }, owner: () => owner, resolveOwner: () => record,
      discover: () => ({ owners: [record], nextCursor: null }), inspect: (id, scope) => jobs!.workflows.get(id, scope),
      reminders: {
        rules: [{ id: rule.id, version: rule.version, channel: isMail ? 'email' : 'notification',
          recipientPolicyHash: calendarHash('synthetic'), dueOffsetMs: rule.dueOffsetMs, maxLatenessMs: rule.maxLatenessMs }],
        pin: () => jobs!.bridge.pinRegistered(jobs!.bridge.system({ principal: 'calendar:reminder:catalog', reason: 'Synthetic reminder', scope: owner.scope }),
          CALENDAR_REMINDER_WORKFLOW, calendarReminderPinInput(), 1),
        destination: () => ({ ...destination,
          ...(mode === 'email-lost' ? { email: async (...args: Parameters<NonNullable<typeof destination.email>>) => {
            await destination.email!(...args); throw new Error('Synthetic interrupted email settlement');
          } } : {}),
          async accept(input, operation) {
          sends++; expect(calendar.stats().activeLeases).toBe(0);
          if (mode === 'interrupted') throw new Error('Synthetic interrupted admission');
          const accepted = await destination.accept(input, operation);
          if (mode === 'lost') throw new Error('Synthetic lost notification acknowledgement');
          return accepted;
        } }),
      },
    });
    await coordinator.ready(record);
    const appointment = await session.api.appointments.create({ title: 'PRIVATE_TITLE', resourceIds: [resource.id], timeZone: 'UTC',
      participants: participants.map(userId => ({ kind: 'guardian-user' as const, userId })), bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
      startAt: new Date(jobs.now() + 60_000).toISOString(), endAt: new Date(jobs.now() + 120_000).toISOString() }, { idempotencyKey: 'book' });
    if (mode === 'cancel') before = async () => {
      before = undefined;
      await session.api.appointments.cancel(appointment.id, { expectedRevision: 1, idempotencyKey: 'cancel' });
    };
    if (mode === 'email-cancel') cancel = async () => {
      await session.api.appointments.cancel(appointment.id, { expectedRevision: 1, idempotencyKey: 'cancel' });
    };
    await coordinator.start({ scheduleAt() { return { cancel() {} }; } });
    return { owner, jobs, close, calendar, results, failures, coordinator, sends: () => sends, destination, messages, auditOutcomes,
      count: () => system.prepare('SELECT count(*) AS n FROM notifications').get() };
  } catch (error) { await close(); throw error; }
}

for (const mode of ['notice', 'revoked', 'lost', 'cancel', 'interrupted'] as const) test('real Calendar → Jobs → Torrent → notification: ' + mode, async () => {
  const f = await fixture(mode);
  try {
    await f.jobs.tick();
    await untilMemoryJobs(() => !!f.results.length || !!f.failures.length);
    if (mode === 'lost' || mode === 'interrupted') {
      expect(f.failures[0]).toBeInstanceOf(Error);
      f.jobs.advance(31_000);
      await reconcileCalendarReminders(f.owner, f.destination, f.owner.signal);
    } else {
      if (f.failures.length) throw f.failures[0];
      expect(f.results[0]!.state).toBe(mode === 'notice' ? 'native-notice' : mode === 'cancel' ? 'suppressed' : 'empty-audience');
    }
    expect(f.count()).toEqual({ n: mode === 'notice' || mode === 'lost' ? 1 : 0 });
    expect(f.sends()).toBe(mode === 'cancel' ? 0 : 1);
    const facts = await f.coordinator.inspect(f.owner.scope);
    expect(facts?.effects.admittedButUnsettled).toBe(mode === 'interrupted');
    if (mode === 'interrupted') {
      expect(facts?.effects.reminders).toMatchObject({ unknown: true, reviewRequired: false });
      for (let retry = 0; retry < 7; retry++) {
        f.jobs.advance(31_000 * 2 ** retry);
        await reconcileCalendarReminders(f.owner, f.destination, f.owner.signal);
      }
      expect((await f.coordinator.inspect(f.owner.scope))?.effects.reminders).toMatchObject({ unknown: true, reviewRequired: true });
      expect(f.sends()).toBe(1);
      expect(f.count()).toEqual({ n: 0 });
    }
    expect(JSON.stringify(facts)).not.toContain('participant');
    expect(JSON.stringify(facts)).not.toContain('PRIVATE');
    if (mode === 'notice') expect(f.results).toHaveLength(2);
  } finally { await f.close(); }
}, 20_000);

for (const mode of ['email-audit', 'email', 'email-unknown', 'email-partial', 'email-eligibility', 'email-lost', 'email-rejected', 'email-cancel'] as const) {
  test('Calendar → sealed Jobs/Torrent activity → private Zero Email: ' + mode, async () => {
    const f = await fixture(mode);
    try {
      await f.jobs.tick();
      await untilMemoryJobs(() => !!f.failures.length || f.results.length >= 2);
      if (mode === 'email-lost') expect(f.failures[0]).toBeInstanceOf(Error);
      else if (f.failures.length) throw f.failures[0];
      const sent = f.messages.length;
      if (mode === 'email-cancel') expect([1, 2]).toContain(sent);
      else expect(sent).toBe(mode === 'email-eligibility' || mode === 'email-audit' ? 0 : 2);
      if (mode === 'email-audit') {
        expect(f.auditOutcomes).toEqual(['rejected', 'rejected']);
        expect(f.results.map(result => result.state)).toEqual(['email-suppressed', 'email-suppressed']);
      }
      for (const message of f.messages) {
        expect(['a@example.test', 'b@example.test']).toContain(String(message.to));
        expect(message.cc).toBeUndefined(); expect(message.bcc).toBeUndefined();
        expect(JSON.stringify(message)).not.toContain('PRIVATE');
      }
      expect(new Set(f.messages.map(message => message.idempotencyKey)).size).toBe(sent);
      expect(f.count()).toEqual({ n: 0 });
      f.jobs.advance(31_000);
      await reconcileCalendarReminders(f.owner, f.destination, f.owner.signal);
      const facts = (await f.coordinator.inspect(f.owner.scope))!.effects.reminders!;
      expect(facts.unknown).toBe(mode === 'email-unknown');
      expect(facts.emptyAudience).toBe(mode === 'email-eligibility');
      if (mode !== 'email-eligibility') expect(facts.email).toMatchObject({
        accepted: mode !== 'email-unknown' && mode !== 'email-rejected' && mode !== 'email-audit', unknown: mode === 'email-unknown',
        partial: mode === 'email-partial' || mode === 'email-cancel', rejected: mode === 'email-partial' || mode === 'email-rejected',
        suppressed: mode === 'email-cancel' || mode === 'email-audit',
      });
      const retained = f.calendar.sourceRows(f.owner.scope, REMINDER_EMAIL);
      expect(retained).toHaveLength(4);
      expect(JSON.stringify([retained, facts, f.results])).not.toMatch(/@|PRIVATE|sender|SMTP|recipient/i);
      expect(f.messages).toHaveLength(sent);
      expect(f.sends()).toBe(0);
    } finally { await f.close(); }
  }, 20_000);
}
