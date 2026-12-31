/** Real private actor and SYSTEM databases, with deterministic barriers around the two commits. */
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RequestAuthorizationAccess } from '../auth/authorization-access';
import { resolveAuthBehaviorConfig } from '../auth/auth-config';
import { installAuthAuthorityRevision } from '../auth/auth-authority-revision';
import { applicationServiceDataScope, trustedSystemServiceDataScope } from '../auth/service-data-scope';
import { AuthorityCommitCoordinator } from '../databases/authority-commit-coordinator';
import { DatabaseActorAuthorityContext } from '../databases/database-actor-authority-context';
import { migration } from '../migrations/definitions/051_notification_effect_receipts';
import { NotificationService } from '../notifications/notification-service';
import { defineNotificationTables } from '../notifications/notification.plugin';
import { createReactiveDB } from '../sync/reactive-db';
import type { StepContext } from '../workflows/types';
import type { MessagingAttachmentService } from './attachment-service';
import { MessagingJobs } from './jobs';
import { MessagingService, type MessagingAuthority } from './service';
import { resolveMessagingConfig } from './config';
import type { MessagingJobExecutionDependencies } from './job-execution';
import { executeMessagingNotification } from './notification-execution';
import { drainMessagingNoticeReads } from './notification-read-execution';
import type { NoticeReadPage } from './notification-reads';
import { MessagingNoticeReadWorker } from './notification-read-worker';
import { MessagingRuntime } from './runtime';
import { messagingHash } from './validation';

const scope = applicationServiceDataScope(), scopeId = 'application', id = 'direct', check = () => {};
const alice = { scopeId, kind: 'user', id: 'alice', staff: false }, bob = { ...alice, id: 'bob' };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'notification-read-')), path = join(root, 'system.db');
  const system = createReactiveDB({ mode: 'file', path });
  installAuthAuthorityRevision(system);
  defineNotificationTables(system);
  migration.up(system.getRawDatabase());
  const notifications = new NotificationService(system);
  const coordinator = new AuthorityCommitCoordinator(), actorContext = new DatabaseActorAuthorityContext(system, path);
  const config = resolveMessagingConfig({ rootDirectory: 'messages', notifications: { markReadOnCursor: true } }, root, resolveAuthBehaviorConfig());
  if (!config) throw new Error('Synthetic config is unavailable.');
  const options = { system, config, installAllowed: true, authority: { coordinator, actorContext },
    observability: { config: { enabled: false }, store: null, sink: { emit() {} } } };
  let runtime = await MessagingRuntime.open(options);
  let eligible = true;
  const deps = { system, notifications, config, get runtime() { return runtime; }, ai: null, logging: null, assertOpen: check,
    directory: { assertScope: check, assertRecipient: check, list: () => ({ items: [], hasMore: false, nextCursor: null }),
      notificationRecipient: () => eligible } } satisfies MessagingJobExecutionDependencies;
  const command = (name: string, fields: object) => runtime.write(scope, 'messaging.' + name, fields, crypto.randomUUID(), check);
  const pending = () => runtime.read<NoticeReadPage | null>(scope, 'messaging.notification.read-pending', { scopeId }, check);
  await command('conversation.create', { actor: alice, id, kind: 'direct', userIds: [bob.id], requestId: 'create', title: '', maxParticipants: 2, contactsOnly: false });
  const send = (messageId: string, mention = false) => command('message.send', {
    actor: alice, conversationId: id, id: messageId, requestId: messageId, maxMessageLength: 20000, notificationsEnabled: true,
    ...(mention ? { text: '@bob', mentions: [{ userId: 'bob', start: 0, length: 4 }], peerRevision: 1 } : { text: 'hello' }),
  });
  const mark = (throughSequence: number, enabled = true) => command('conversation.read',
    { actor: bob, id, throughSequence, requestId: 'read-' + throughSequence, ...(enabled ? { markReadOnCursor: true } : {}) });
  const publish = async (messageId: string, afterAdmission?: () => Promise<void>) => {
    const jobId = messagingHash([messageId, 'notification']), nonce = crypto.randomUUID();
    await command('job.claim', { scopeId, id: jobId, nonce, policyHash: null, leaseMs: 30000 });
    const context = { assertCurrentAuthority: check } as unknown as StepContext<{ jobId: string }>;
    let reads = 0;
    const source = runtime.read.bind(runtime);
    const intercepted = Object.create(runtime) as MessagingRuntime;
    intercepted.read = async (...args) => {
      const value = await source(...args);
      if (++reads === 2) await afterAdmission?.();
      return value as never;
    };
    intercepted.write = runtime.write.bind(runtime);
    return executeMessagingNotification({ ...deps, runtime: intercepted }, context, scope, jobId, nonce, new AbortController().signal);
  };
  const drain = () => drainMessagingNoticeReads(deps, scope, check);
  const list = () => notifications.getForUser(bob.id, [], scope);
  return { deps, notifications, pending, command, send, publish, mark, drain, list,
    revoke() { eligible = false; },
    async restart() { await runtime.close(); runtime = await MessagingRuntime.open({ ...options, installAllowed: false }); },
    async close() { await runtime.close(); await coordinator.close(); system.dispose(); await rm(root, { recursive: true }); } };
}

test('racing publication and mention grace both requeue the exact read message without trusting metadata alone', async () => {
  const f = await fixture();
  try {
    await f.send('first');
    const metadata = { zero: { version: 1, kind: 'chat', conversationId: id, messageId: 'first' } };
    const duplicate = f.notifications.notifyUsers([bob.id], { title: 'New message', metadata }, alice.id, scope);
    const tenant = trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: 'test-tenant' });
    const elsewhere = f.notifications.notifyUsers([bob.id], { title: 'New message', metadata }, alice.id, tenant);
    await f.publish('first', async () => {
      await f.mark(1);
      expect(await f.drain()).toBe(true);
      expect(await f.pending()).toBeNull();
      expect(f.list()).toHaveLength(1);
      expect(f.list()[0]?.receipt).toBeNull();
    });
    expect(await f.pending()).toMatchObject({ from: 1, through: 1 });
    await f.drain();
    expect(f.list().find(n => n.notification_id !== duplicate.notification_id)?.receipt?.read_at).toBeNumber();
    expect(f.list().find(n => n.notification_id === duplicate.notification_id)?.receipt).toBeNull();
    expect(f.notifications.getReceipts(elsewhere.notification_id, tenant)).toEqual([]);
    await f.send('second', true);
    await f.mark(2);
    await f.drain();
    expect(await f.pending()).toBeNull();
    await f.publish('second');
    expect(await f.pending()).toMatchObject({ from: 2, through: 2 });
    await f.drain();
    expect(f.list().find(n => JSON.parse(n.metadata!).zeroMention)?.receipt?.read_at).toBeNumber();
    expect(await f.pending()).toBeNull();
  } finally { await f.close(); }
}, 30000);

test('failed SYSTEM writes leave work durable, lost retirement never redates receipts, and blocked or revoked readers stay fenced', async () => {
  const f = await fixture();
  try {
    await f.send('one'); await f.publish('one'); await f.mark(1);
    const original = f.notifications.markRead.bind(f.notifications);
    f.notifications.markRead = (...args) => { original(...args); throw new Error('synthetic rollback'); };
    await expect(f.drain()).rejects.toThrow('synthetic rollback');
    expect(f.list()[0]?.receipt).toBeNull();
    f.notifications.markRead = original;
    await f.restart();
    expect(await f.pending()).toMatchObject({ from: 1, through: 1 });
    const runtime = f.deps.runtime, write = runtime.write;
    runtime.write = () => Promise.reject(new Error('lost retirement'));
    try { await expect(f.drain()).rejects.toThrow('lost retirement'); }
    finally { runtime.write = write; }
    const stamp = f.list()[0]?.receipt;
    expect(stamp?.read_at).toBeNumber();
    expect(await f.drain()).toBe(true);
    expect(f.list()[0]?.receipt).toEqual(stamp);
    expect(await f.pending()).toBeNull();
    await f.send('two'); await f.publish('two'); await f.mark(2);
    const contact = (action: string) => f.command('contact', { actor: alice, userId: bob.id, action, requestId: action });
    await contact('block');
    await f.drain();
    await contact('unblock');
    await f.send('three'); await f.publish('three'); await f.mark(3);
    f.revoke();
    await f.drain();
    expect(f.list().filter(n => n.receipt === null)).toHaveLength(2);
    expect(await f.pending()).toBeNull();
  } finally { await f.close(); }
}, 30000);

test('disabled reads, stale completion and a bounded cursor page cannot mark future messages or bridge a disabled interval', async () => {
  const f = await fixture();
  try {
    await f.send('m1'); await f.publish('m1'); await f.mark(1, false);
    expect(await f.pending()).toBeNull();
    for (let i = 2; i <= 16; i++) await f.send('m' + i);
    await f.publish('m2'); await f.publish('m14'); await f.publish('m15'); await f.publish('m16');
    await f.mark(2);
    const first = (await f.pending())!;
    expect(first).toMatchObject({ from: 2, through: 2 });
    await f.mark(14);
    await f.mark(15, false);
    await f.mark(16);
    expect(await f.pending()).toMatchObject({ from: 2, through: 13 });
    await f.drain();
    await f.command('notification.read-complete', { scopeId, queueId: first.queueId, from: 2, through: 2 });
    expect(await f.pending()).not.toBeNull();
    while (await f.drain()) { /* drain the finite synthetic prefix */ }
    expect(f.list().filter(n => n.receipt === null).map(n => JSON.parse(n.metadata!).zero.messageId).sort()).toEqual(['m1', 'm15']);
  } finally { await f.close(); }
}, 30000);

test('the local worker coalesces wakeups, retries a failed commit without a new cursor and stops when idle', async () => {
  const f = await fixture();
  let writes = 0, failures = 0, reads = 0;
  const worker = new MessagingNoticeReadWorker({ ...f.deps, dispatchFailed() { failures++; } }, check);
  try {
    await f.send('first'); await f.publish('first'); await f.mark(1);
    const runtime = f.deps.runtime, read = runtime.read.bind(runtime), mark = f.notifications.markRead.bind(f.notifications);
    runtime.read = (...args) => { reads++; return read(...args) as never; };
    f.notifications.markRead = (...args) => {
      if (++writes === 1) throw new Error('transient SYSTEM outage');
      return mark(...args);
    };
    for (let i = 0; i < 100; i++) worker.wake(scope);
    const until = Date.now() + 5000;
    while (reads < 3 && Date.now() < until) await Bun.sleep(20);
    expect(failures).toBe(1); expect(writes).toBe(2);
    expect(f.list()[0]?.receipt?.read_at).toBeNumber();
    await Bun.sleep(100); expect(reads).toBe(3);
    await worker.close(); worker.wake(scope);
    await Bun.sleep(10); expect(reads).toBe(3);
  } finally { await worker.close(); await f.close(); }
}, 30000);

test('a lost private completion after SYSTEM publication recovers by native replay or by review without redelivery', async () => {
  const f = await fixture();
  try {
    for (const [index, message] of ['replay', 'review'].entries()) {
      await f.send(message, index === 1);
      const job = { scopeId, id: messagingHash([message, 'notification']), generation: 0, workflowId: 'failed-' + message };
      await f.command('job.dispatch', job);
      const runtime = f.deps.runtime, write = runtime.write.bind(runtime);
      runtime.write = (...args) => args[1] === 'messaging.notification.complete'
        ? Promise.reject(new Error('lost native publication completion')) : write(...args) as never;
      try {
        await expect(f.publish(message, async () => {
          await f.mark(index + 1);
          await f.drain();
        })).rejects.toThrow('lost native publication completion');
      } finally { runtime.write = write; }
      expect(await f.pending()).toBeNull();
      expect(f.list().filter(row => !row.receipt)).toHaveLength(1);
      await f.restart();
      if (!index) {
        await f.command('notification.redispatch', job);
        expect(await f.publish(message)).toMatchObject({ state: 'accepted' });
      } else {
        await expect(f.command('notification.read-recover', { ...job, workflowId: 'unrelated' })).rejects.toMatchObject({ code: 'MESSAGING_JOB_CONFLICT' });
        await f.command('notification.read-recover', job);
      }
      expect(await f.pending()).toMatchObject({ from: index + 1, through: index + 1 });
      await f.drain();
      expect(f.list()).toHaveLength(index + 1);
      expect(f.list().every(row => typeof row.receipt?.read_at === 'number')).toBe(true);
      expect(await f.pending()).toBeNull();
    }
  } finally { await f.close(); }
}, 30000);

test('request-bound launch reconciliation accepts exact visible notices only and never advances the cursor', async () => {
  const f = await fixture();
  const jobs = new MessagingJobs({ ...f.deps, dispatchFailed() {} });
  try {
    // Synthetic request identity only. Use the real actor, SYSTEM service,
    // publication effect, server facade and admission/cancellation gates.
    let current = bob.id;
    const auth = { userId: bob.id, sessionKind: 'native', scope: ['messaging:read', 'messaging:write'] };
    const authority: MessagingAuthority = { scope, assertCurrentAuthoritySync() {},
      access: { requireUser: () => ({ ...auth, userId: current }), requireAuthorizationScope() {} } as unknown as RequestAuthorizationAccess };
    const service = (enabled = true) => new MessagingService({ runtime: f.deps.runtime, directory: f.deps.directory,
      jobs, config: { ...f.deps.config, markReadOnCursor: enabled },
      attachments: { forAuthority: () => ({}) } as unknown as MessagingAttachmentService });
    expect(service(false).forAuthority(authority).reconcileNotificationReads).toBeUndefined();
    expect(service().projectionForAuthority(authority).reconcileNotificationReads).toBeUndefined();
    const reconcile = service().forAuthority(authority).reconcileNotificationReads!;
    await f.send('ordinary'); await f.publish('ordinary');
    await f.send('mention', true); await f.publish('mention');
    await f.send('future'); await f.publish('future');
    const lookup = (message: string) => f.list().find(notice => JSON.parse(notice.metadata!).zero.messageId === message)!.notification_id;
    const ordinary = lookup('ordinary'), mention = lookup('mention'), future = lookup('future');
    await f.mark(2, false);
    const fake = f.notifications.notifyUsers([bob.id], { title: 'New message',
      metadata: { zero: { version: 1, kind: 'chat', conversationId: id, messageId: 'ordinary' } } }, alice.id, scope).notification_id;
    const receipt = (notice: string) => f.list().find(row => row.notification_id === notice)?.receipt;
    await reconcile([fake, future, 'missing']);
    expect(f.list().every(notice => !notice.receipt)).toBe(true);
    current = alice.id;
    await expect(reconcile([ordinary])).rejects.toMatchObject({ code: 'MESSAGING_FORBIDDEN' });
    current = bob.id;
    auth.scope.pop();
    await expect(reconcile([ordinary])).rejects.toMatchObject({ code: 'MESSAGING_FORBIDDEN' });
    auth.scope.push('messaging:write');
    await expect(reconcile(Array(13).fill(ordinary))).rejects.toMatchObject({ code: 'MESSAGING_INPUT_INVALID' });
    await expect(reconcile([ordinary], { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(receipt(ordinary)).toBeNull();
    await reconcile([ordinary, ordinary, fake, future]);
    const read = receipt(ordinary);
    expect(read?.read_at).toBeNumber();
    expect(receipt(mention)).toBeNull();
    await reconcile([mention, ordinary]);
    expect(receipt(ordinary)).toEqual(read);
    expect(receipt(mention)?.read_at).toBeNumber();
    expect(receipt(fake)).toBeNull();
    expect(receipt(future)).toBeNull();
    expect(await f.pending()).toBeNull();
    expect(await f.command('conversation.read', { actor: bob, id, throughSequence: 0, requestId: 'probe' })).toEqual({ throughSequence: 2 });
  } finally { await jobs.close(); await f.close(); }
}, 30000);
