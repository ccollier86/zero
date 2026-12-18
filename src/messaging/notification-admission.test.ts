/** Receiver-stage unit checks with explicit I/O doubles. Native job receipts and HTTP are qualified by separate integration tests. */
import { expect, test } from 'bun:test';
import { createReactiveDB } from '../sync/reactive-db';
import { applicationServiceDataScope } from '../auth/service-data-scope';
import type { StepContext } from '../workflows/types';
import type { MessagingJobExecutionDependencies } from './job-execution';
import type { MessagingNotificationContext } from './notification-queries';
import { executeMessagingNotification } from './notification-execution';
import { defineNotificationTables } from '../notifications/notification.plugin';
import { NotificationService } from '../notifications/notification-service';
import { migration } from '../migrations/definitions/051_notification_effect_receipts';
import type { MessagingNoticeAccepted } from './config';

test.each(['public', 'inbox'] as const)('notification receiver admission cannot substitute the opposite destination namespace (%s)', async origin => {
  const system = createReactiveDB({ mode: 'memory' }), scope = applicationServiceDataScope();
  let admittedOrigin: string = origin === 'public' ? 'inbox' : 'public', accepted: string[] = [];
  const source: MessagingNotificationContext = { job: { id: 'job', scope_id: 'application', conversation_id: 'conversation', message_id: 'message', kind: 'notification',
      owner_epoch: 1, context_revision: 1, policy_hash: null, dispatch_generation: 0, state: 'claimed', lease_nonce: 'nonce', lease_expires: 60000,
      attempts: 1, provider_id: null, error_code: null, created_at: 1, updated_at: 1 }, audiencePresent: true, available: true, path: '/messages',
    recipients: [{ id: 'operator', staff: true }], currentRecipientIds: ['operator'], conversationKind: 'support',
    inboxId: origin === 'inbox' ? 'team' : null, supportEntryId: origin === 'public' ? 'team' : null };
  const check = () => {};
  const deps = { system, config: { notifications: true }, assertOpen: check,
    directory: { assertScope: check, notificationRecipient: () => true,
      inboxStaffRecipient: () => admittedOrigin === 'inbox', supportRecipient: () => admittedOrigin === 'public' },
    runtime: { read: async () => source, write: async (_scope: unknown, name: string) => ({ state: name === 'messaging.job.call' ? 'calling' : 'accepted' }) },
    notifications: { notifyUsersOnce(_key: string, ids: readonly string[], _body: unknown, _sender: unknown, _scope: unknown, current: () => void, admit: (id: string) => boolean) {
      current(); accepted = ids.filter(admit); return { notificationId: 'synthetic-notice' };
    } },
  } as unknown as MessagingJobExecutionDependencies;
  const context = { assertCurrentAuthority: check } as unknown as StepContext<{ jobId: string }>;
  try {
    await executeMessagingNotification(deps, context, scope, 'job', 'nonce', new AbortController().signal); expect(accepted).toEqual([]);
    admittedOrigin = origin;
    await executeMessagingNotification(deps, context, scope, 'job', 'another-nonce', new AbortController().signal); expect(accepted).toEqual(['operator']);
  } finally { system.dispose(); }
});

/** Synthetic private source with a real SYSTEM database, scoped notices and immutable receipts. */
test('mixed group alerts commit together, stay recipient-specific and never replay or broaden after acceptance', async () => {
  const system = createReactiveDB({ mode: 'memory' }), scope = applicationServiceDataScope();
  try {
    defineNotificationTables(system);
    migration.up(system.getRawDatabase());
    const notifications = new NotificationService(system), check = () => {};
    const source: MessagingNotificationContext = {
      job: { id: 'job', scope_id: 'application', conversation_id: 'conversation', message_id: 'message', kind: 'notification',
        owner_epoch: 1, context_revision: 1, policy_hash: null, dispatch_generation: 0, state: 'calling', lease_nonce: 'nonce', lease_expires: 60000,
        attempts: 1, provider_id: null, error_code: null, created_at: Date.now(), updated_at: Date.now() },
      audiencePresent: true, available: true, path: '/messages', conversationKind: 'group', noticeSenderId: 'author',
      recipients: [{ id: 'peer', staff: false }, { id: 'peer2', staff: false },
        { id: 'selected', staff: false, mentionMembership: 'a'.repeat(64) },
        { id: 'selected2', staff: false, mentionMembership: 'c'.repeat(64) },
        { id: 'revoked', staff: false, mentionMembership: 'b'.repeat(64) }],
      currentRecipientIds: ['peer', 'peer2', 'selected', 'selected2', 'revoked'], readMentionIds: ['selected', 'selected2'],
    };
    let fail = true, revoked = true;
    const deliveries: { ids: readonly string[]; admitted: string[] }[] = [];
    const onNoticeAccepted: MessagingNoticeAccepted = (notice, delivery) => {
      deliveries.push({ ids: notice.userIds, admitted: source.currentRecipientIds.filter(delivery.isCurrentRecipient) });
    };
    const deps = { system, notifications, config: { notifications: true, onNoticeAccepted }, assertOpen: check,
      directory: { assertScope: check, notificationRecipient(_scope: unknown, id: string) {
        if (fail && id === 'selected') throw new Error('Synthetic interruption during mention effect.');
        return !revoked || id !== 'revoked';
      } },
      runtime: { read: async () => source, write: async (_scope: unknown, name: string) => ({ state: name === 'messaging.job.call' ? 'calling' : 'accepted' }) },
    } as unknown as MessagingJobExecutionDependencies;
    const context = { assertCurrentAuthority: check } as unknown as StepContext<{ jobId: string }>;
    const dispatch = () => executeMessagingNotification(deps, context, scope, source.job.id, crypto.randomUUID(), new AbortController().signal);
    const rows = () => system.prepare('SELECT notification_id, target_value, sender_id, metadata FROM notifications ORDER BY target_value')
      .all() as { notification_id: string; target_value: string; sender_id: string | null; metadata: string }[];
    await expect(dispatch()).rejects.toThrow();
    expect(rows()).toHaveLength(0);
    expect(system.prepare('SELECT COUNT(*) AS n FROM _notification_effect_receipts').get()).toEqual({ n: 0 });
    fail = false;
    await dispatch();
    const first = rows();
    const common = { version: 1, kind: 'chat', conversationId: 'conversation', messageId: 'message' };
    expect(first.map(row => [JSON.parse(row.target_value), row.sender_id, JSON.parse(row.metadata)])).toEqual([
      [['peer'], 'author', { zero: common }], [['peer2'], 'author', { zero: common }],
      [['selected'], 'author', { zero: { ...common, mention: true } }],
      [['selected2'], 'author', { zero: { ...common, mention: true } }],
    ]);
    expect(deliveries).toEqual(['peer', 'peer2', 'selected', 'selected2'].map(id => ({ ids: [id], admitted: [id] })));
    notifications.deleteNotification(first[2]!.notification_id);
    notifications.deleteNotification(first[3]!.notification_id);
    revoked = false;
    await dispatch();
    expect(rows()).toEqual(first.slice(0, 2));
    expect(deliveries).toHaveLength(4);
    // An old read cannot produce another alert after a queued workflow finally starts.
    source.job.id = 'late'; source.job.created_at = Date.now() - 60_000; revoked = true;
    await dispatch();
    expect(rows().map(row => row.target_value)).toEqual(['["peer"]', '["peer"]', '["peer2"]', '["peer2"]']);
  } finally { system.dispose(); }
});
