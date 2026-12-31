/** Worker-only fixed-audience lookup. Retained source candidates are not transcript or a public directory. */
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import { blockKey, memberKey, type ConversationRow, type MemberRow, type MessageRow } from './realm-model';
import type { MessagingJobRow } from './job-model';
import { jobScope } from './job-model';
import { mentionMembership, type MessagingNotificationAudience, type MessagingNotificationRecipient } from './notification-model';
import { messagingArray, messagingFail, messagingId, messagingRecord } from './validation';
import { messagingNotificationPath } from './notification-link';
import { MAX_MESSAGING_MENTIONS } from './mention-boundaries';
import type { MessagingRelationshipNotice } from './relationship-policy';
export interface MessagingNotificationContext extends MessagingRelationshipNotice {
  readonly job: MessagingJobRow; readonly audiencePresent: boolean; readonly available: boolean; readonly path: string | null;
  readonly recipients: readonly MessagingNotificationRecipient[]; readonly currentRecipientIds: readonly string[];
  readonly internalAssistantId?: string | null; readonly supportEntryId?: string | null; readonly inboxId?: string | null;
  /** Distinct from the relationship policy sender. Older notice jobs must keep an anonymous fingerprint. */
  readonly noticeSenderId?: string;
  readonly readMentionIds?: readonly string[];
}

/** Visible-end reads can beat the job. Admit an already-read mention only for ten seconds from send,
 * never ten seconds from retry, restart or lease acquisition. Unread messages follow ordinary policy. */
const READ_MENTION_GRACE_MS = 10_000;
export function withinMentionReadGrace(createdAt: number): boolean {
  const age = Date.now() - createdAt;
  return age >= 0 && age < READ_MENTION_GRACE_MS;
}

/** The old array remains valid as-is, including for receipt replay after upgrading a populated app. */
export function notificationAudience(audience: MessagingNotificationAudience | null) {
  const stored: unknown = audience ? JSON.parse(audience.recipients_json) : [];
  const peer = Array.isArray(stored) ? null : messagingRecord(stored, ['version', 'senderId', 'recipients']);
  if (peer && peer.version !== 2) messagingFail('MESSAGING_JOB_CONFLICT');
  const senderId = peer ? messagingId(peer.senderId) : undefined;
  const seen = new Set<string>();
  let selected = 0;
  const recipients = messagingArray(peer ? peer.recipients : stored, 100).map((value): MessagingNotificationRecipient => {
    const r = messagingRecord(value, peer ? ['id', 'staff', 'mentionMembership'] : ['id', 'staff']);
    const id = messagingId(r.id);
    if (typeof r.staff !== 'boolean' || peer && r.staff || seen.has(id) || id === senderId) messagingFail('MESSAGING_JOB_CONFLICT');
    seen.add(id);
    if (r.mentionMembership === undefined) return { id, staff: r.staff };
    if (++selected > MAX_MESSAGING_MENTIONS || typeof r.mentionMembership !== 'string'
      || !/^[a-f0-9]{64}$/.test(r.mentionMembership)) messagingFail('MESSAGING_JOB_CONFLICT');
    return { id, staff: r.staff, mentionMembership: r.mentionMembership };
  });
  return { senderId, recipients };
}

export function readMessagingNotification({ database }: DatabaseReadQueryContext, input: unknown): MessagingNotificationContext {
  const r = messagingRecord(input, ['scopeId', 'id']), scopeId = jobScope(r.scopeId);
  const job = database.query<MessagingJobRow>('SELECT * FROM messaging_jobs WHERE id=? AND scope_id=?').get(messagingId(r.id), scopeId);
  if (!job || job.kind !== 'notification') messagingFail('MESSAGING_NOT_FOUND', 404);
  const audience = database.query<MessagingNotificationAudience>('SELECT * FROM messaging_notification_audiences WHERE id=? AND scope_id=?').get(job.id, scopeId);
  const conversation = database.query<Pick<ConversationRow, 'id' | 'archived' | 'kind' | 'managed_group_id' | 'assistant_id' | 'support_entry_id' | 'visitor_session_id' | 'relationship_epoch'>>('SELECT id,archived,kind,managed_group_id,assistant_id,support_entry_id,visitor_session_id,relationship_epoch FROM messaging_conversations WHERE id=? AND scope_id=?').get(job.conversation_id, scopeId);
  const message = database.query<Pick<MessageRow, 'deleted' | 'visibility' | 'sequence' | 'public_sequence' | 'author_id' | 'author_kind' | 'edited_at'>>(
    'SELECT deleted,visibility,sequence,public_sequence,author_id,author_kind,edited_at FROM messaging_messages WHERE id=? AND conversation_id=? AND scope_id=?'
  ).get(job.message_id, job.conversation_id, scopeId);
  const { recipients, senderId: noticeSenderId } = notificationAudience(audience);
  if (noticeSenderId && (conversation && conversation.kind !== 'direct' && conversation.kind !== 'group'
    || message && (message.author_kind !== 'user' || message.author_id !== noticeSenderId))) messagingFail('MESSAGING_JOB_CONFLICT');
  const available = !!audience && !!conversation && !conversation.archived && !!message && !message.deleted && message.visibility === 'conversation';
  const internalSequence = message?.sequence ?? 0, publicSequence = message?.public_sequence ?? 0;
  const relationshipEpochs: Record<string, string> = Object.create(null);
  const readMentionIds: string[] = [];
  const currentRecipientIds = available ? recipients.filter(recipient => {
    const member = database.query<MemberRow>('SELECT * FROM messaging_members WHERE id=? AND scope_id=?').get(memberKey(job.conversation_id, recipient.id), scopeId);
    if (member?.relationship_epoch) relationshipEpochs[recipient.id] = member.relationship_epoch;
    const sequence = recipient.staff ? internalSequence : publicSequence;
    if (!member || member.kind !== 'user' || member.active !== 1 || recipient.staff && member.role !== 'staff' || member.history_from > sequence) return false;
    if (!recipient.mentionMembership) return member.read_sequence < sequence;
    // An edit withdraws the original selection. Never move a withdrawn mention into
    // the ordinary cohort because its fixed destination receipt could already exist.
    if (!noticeSenderId || message?.edited_at !== null || mentionMembership(member) !== recipient.mentionMembership) return false;
    if (database.query('SELECT id FROM messaging_blocks WHERE id IN (?,?) LIMIT 1')
      .get(blockKey(scopeId, noticeSenderId, recipient.id), blockKey(scopeId, recipient.id, noticeSenderId))) return false;
    if (member.read_sequence < sequence) return true;
    if (!withinMentionReadGrace(job.created_at)) return false;
    readMentionIds.push(recipient.id);
    return true;
  }).map(recipient => recipient.id) : [];
  return { job, audiencePresent: !!audience, available, path: audience ? messagingNotificationPath(audience.path) : null, recipients, currentRecipientIds,
    ...(noticeSenderId ? { noticeSenderId } : {}), ...(readMentionIds.length ? { readMentionIds } : {}),
    conversationKind: conversation?.kind ?? null, senderId: message?.author_id ?? null, relationshipEpochs, relationshipEpoch: conversation?.relationship_epoch ?? null,
    inboxId: conversation?.kind === 'support' && !conversation.visitor_session_id ? conversation.support_entry_id ?? null : null,
    managedGroupId: conversation?.managed_group_id ?? null, internalAssistantId: conversation?.kind === 'assistant' ? conversation.assistant_id ?? null : null,
    supportEntryId: conversation?.visitor_session_id ? conversation.support_entry_id ?? null : null };
}
