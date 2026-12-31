/** Shared recipient admission and effect identity for publishing and acknowledging native notices. */
import type { ServiceDataScope } from '../auth/service-data-scope';
import type { NotificationOnceParams } from '../notifications/notification-effects';
import type { MessagingNotificationContext } from './notification-queries';
import type { MessagingDirectory } from './service';
import { messagingHash } from './validation';

export function messagingNoticeEffect(jobId: string, conversationId: string, messageId: string, path: string, individual: boolean,
  ids: readonly string[], mention: boolean): { effect: string; params: NotificationOnceParams } {
  const effect = individual ? 'zero.messaging.recipient:' + messagingHash([jobId, ids[0]]) : 'zero.messaging:' + jobId;
  return { effect, params: { title: 'New message', actionUrl: path + '?conversation=' + encodeURIComponent(conversationId),
    presentation: { kind: 'chat', conversationId, messageId, ...(mention ? { mention: true } : {}) } } };
}

export function currentNoticeRecipient(directory: MessagingDirectory, scope: ServiceDataScope, id: string, staff: boolean,
  source: Pick<MessagingNotificationContext, 'conversationKind' | 'relationshipEpoch' | 'inboxId' | 'supportEntryId' | 'managedGroupId' | 'internalAssistantId'>,
  related?: ReadonlySet<string>): boolean {
  return (related ? related.has(id) : !source.relationshipEpoch)
    && directory.notificationRecipient(scope, id, staff, source.conversationKind)
    && (!source.inboxId || (staff ? directory.inboxStaffRecipient?.(scope, id, source.inboxId) === true : directory.inboxRecipient?.(scope, id, source.inboxId) === true))
    && (!source.supportEntryId || !staff || directory.supportRecipient?.(scope, id, source.supportEntryId) === true)
    && (!source.managedGroupId || related !== undefined || directory.groupRecipient?.(scope, id, source.managedGroupId) === true)
    && (!source.internalAssistantId || directory.assistantRecipient?.(scope, id, source.internalAssistantId) === true);
}
