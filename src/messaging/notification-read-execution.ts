/** One bounded chat-read reconciliation. SYSTEM stores a per-recipient read only
 * after the immutable publication receipt and actual target both match. */
import { serviceDataScopeKey, type ServiceDataScope } from '../auth/service-data-scope';
import { AuthError } from '../auth/types';
import { inspectNotificationOnce } from '../notifications/notification-effects';
import { notificationChatPresentation } from '../notifications/presentation';
import { withReactiveDBCommitAdmission } from '../sync/reactive-db-commit-admission';
import type { MessagingJobExecutionDependencies } from './job-execution';
import { NOTICE_READ_BATCH_SIZE, type NoticeReadBatch, type NoticeReadPage } from './notification-reads';
import type { MessagingActor } from './realm-model';
import { currentNoticeRecipient, messagingNoticeEffect } from './notification-receiver';
import { messagingArray, messagingFail, messagingHash, messagingId } from './validation';

type Dependencies = Pick<MessagingJobExecutionDependencies, 'config' | 'directory' | 'notifications' | 'runtime' | 'system'>;

/** False means the queue is empty or disabled. A failed SYSTEM commit leaves
 * the private prefix pending. Retrying a completed SYSTEM write is idempotent. */
export async function drainMessagingNoticeReads(deps: Dependencies, scope: ServiceDataScope, check: () => void): Promise<boolean> {
  if (!deps.config.notifications || !deps.config.markReadOnCursor || !deps.notifications) return false;
  const { runtime } = deps;
  const scopeId = serviceDataScopeKey(scope);
  const page = await runtime.read<NoticeReadPage | null>(scope, 'messaging.notification.read-pending', { scopeId }, check);
  if (!page) return false;
  const { queueId, from, through } = page;
  await acknowledgeNoticeReads(deps, scope, [page], check);
  const completion = { scopeId, queueId, from, through };
  await runtime.write(scope, 'messaging.notification.read-complete', completion,
    'notice-read:' + messagingHash([scopeId, queueId, from, through]), check);
  return true;
}

/** An explicit launch retry never changes the private cursor or publishes
 * alerts. Only already visible, currently eligible native IDs may match. */
export async function reconcileMessagingNoticeReads(deps: Dependencies, scope: ServiceDataScope, actor: MessagingActor,
  ids: readonly string[], check: () => void, signal?: AbortSignal): Promise<void> {
  const { runtime, notifications } = deps;
  if (!deps.config.markReadOnCursor || !notifications || !deps.config.notifications || actor.kind !== 'user'
    || actor.scopeId !== serviceDataScopeKey(scope)) messagingFail('MESSAGING_FORBIDDEN', 403);
  check();
  const candidates = [];
  for (const notificationId of new Set(messagingArray(ids, NOTICE_READ_BATCH_SIZE).map(messagingId))) {
    const notice = notifications.getByIdForUser(notificationId, actor.id, [], scope);
    const hint = notice?.target_type === 'users' && notificationChatPresentation(notice.metadata);
    if (hint) candidates.push({ notificationId, conversationId: hint.conversationId, messageId: hint.messageId });
  }
  if (!candidates.length) return;
  const batches = await runtime.read<NoticeReadBatch[]>(scope, 'messaging.notification.read-eligible', { actor, candidates }, check, signal);
  const requested = new Set(candidates.map(target => target.notificationId));
  await acknowledgeNoticeReads(deps, scope, batches.filter(batch => batch.userId === actor.id && batch.notificationId && requested.has(batch.notificationId)), check, signal);
}

async function acknowledgeNoticeReads(deps: Dependencies, scope: ServiceDataScope, batches: readonly NoticeReadBatch[],
  check: () => void, signal?: AbortSignal): Promise<void> {
  const { system, notifications, directory } = deps;
  if (!notifications || !batches.some(batch => batch.targets.length)) return;
  await withReactiveDBCommitAdmission(system, () => system.transaction(() => {
    check();
    for (const { access, targets, userId, conversationId, notificationId } of batches) {
      if (!access) continue;
      for (const target of targets) {
        const { messageId, audience, mentioned, individual, authorId, senderId, path } = target;
        const jobId = messagingHash([messageId, 'notification']);
        const { effect, params } = messagingNoticeEffect(jobId, conversationId, messageId, path, individual, audience, mentioned);
        let receipt;
        try { receipt = inspectNotificationOnce(system, effect, audience, params, senderId, scope, check); }
        catch (error) {
          // An unrelated effect can never authorize a read or stall valid notices.
          if (error instanceof AuthError && error.code === 'NOTIFICATION_EFFECT_CONFLICT') continue;
          throw error;
        }
        // A racing publication requeues this exact message in its completion transaction.
        if (!receipt?.retained || !receipt.notificationId || notificationId && notificationId !== receipt.notificationId) continue;
        const notice = notifications.getByIdForUser(receipt.notificationId, userId, [], scope);
        if (!notice || notice.target_type !== 'users' || notice.expires_at !== null && notice.expires_at <= Date.now()) continue;
        // Check the actual, potentially narrowed delivery list as well as the fixed
        // candidates. Malformed values must never be accepted as substring matches.
        const delivered: unknown = JSON.parse(notice.target_value!);
        if (!Array.isArray(delivered) || !delivered.includes(userId) || delivered.length > audience.length
          || !delivered.every(id => audience.includes(id))) continue;
        const presentation = notificationChatPresentation(notice.metadata);
        if (!presentation || presentation.conversationId !== conversationId || presentation.messageId !== messageId
          || !!presentation.mention !== mentioned) continue;
        const related = directory.relationshipRecipients?.(scope, { ...access, senderId: authorId });
        if (!currentNoticeRecipient(directory, scope, userId, access.staff, access, related)) continue;
        notifications.markRead(receipt.notificationId, userId, scope, check);
      }
    }
    check();
  }), signal ? { signal } : {});
}
