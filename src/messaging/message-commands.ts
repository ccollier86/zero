/** Message mutations and their durable jobs share one canonical commit. Network execution belongs elsewhere. */
import type { DatabaseWriteCommandContext } from '../databases/database-realm';
import { messagingCommand } from './realm-errors';
import { assertMessagingContact, assertRevision, captureMessagingActor, conversationMember, conversationMembers, messagingIntent, projectMessage, staffTimeline, type ConversationRow, type MessageRow } from './realm-model';
import { messagingArray, messagingChoice, messagingFail, messagingHash, messagingId, messagingInteger, messagingRecord, messagingText } from './validation';
import { MESSAGING_REACTIONS } from './contracts';
import { releaseAttachmentReservation, type AttachmentRow } from './attachment-model';
import type { JobConversation } from './job-model';
import { captureMessagingNotificationAudience } from './notification-model';
import { messagingMessageAssistantPolicy } from './message-assistant-policy';

export function sendMessagingMessage(context: DatabaseWriteCommandContext, input: unknown): unknown {
  return messagingCommand(context, () => {
    const r = messagingRecord(input, ['actor', 'id', 'requestId', 'conversationId', 'text', 'attachmentIds', 'visibility', 'expectedOwnerEpoch', 'peerRevision', 'maxMessageLength', 'assistantEnabled', 'assistantPolicy', 'inboxAssistants', 'notificationsEnabled', 'notificationPath']);
    const actor = captureMessagingActor(r.actor), { conversation, member } = conversationMember(context, actor, r.conversationId), staff = staffTimeline(conversation, member);
    const text = messagingText(r.text, messagingInteger(r.maxMessageLength, 1, 20000), true), id = messagingId(r.id), visibility = messagingChoice(r.visibility ?? 'conversation', ['conversation', 'staff']);
    const attachments = [...new Set(messagingArray(r.attachmentIds ?? [], 10).map(messagingId))];
    if (!text.trim() && !attachments.length || visibility === 'staff' && !staff) messagingFail('MESSAGING_INPUT_INVALID', 422);
    // The parent checked current Guardian eligibility for this exact member
    // set. Membership changes before admission must not add unchecked recipients.
    if (r.peerRevision !== undefined) {
      if (conversation.kind !== 'direct' && conversation.kind !== 'group') messagingFail('MESSAGING_INPUT_INVALID', 422);
      if (conversation.revision !== messagingInteger(r.peerRevision)) messagingFail('MESSAGING_REVISION_CONFLICT');
    }
    if (conversation.kind !== 'support' && conversation.kind !== 'assistant') for (const other of conversationMembers(conversation)) if (other !== actor.id) assertMessagingContact(context, actor, other, false);
    return messagingIntent(context, actor, r.requestId, ['message.send', conversation.id, text, attachments, visibility, r.expectedOwnerEpoch ?? null], () => {
      if (conversation.archived) messagingFail('MESSAGING_ARCHIVED');
      if (staff && visibility === 'conversation' && (conversation.owner !== 'human' || conversation.owner_id !== actor.id || conversation.owner_epoch !== messagingInteger(r.expectedOwnerEpoch))) messagingFail('MESSAGING_OWNER_CONFLICT');
      if (conversation.internal_sequence >= Number.MAX_SAFE_INTEGER - 2 || conversation.public_sequence >= Number.MAX_SAFE_INTEGER - 2) messagingFail('MESSAGING_CAPACITY', 429);
      for (const attachmentId of attachments) {
        const asset = context.db.get('messaging_attachments', attachmentId) as AttachmentRow | null;
        if (!asset || asset.scope_id !== actor.scopeId || asset.conversation_id !== conversation.id || asset.owner_id !== actor.id || asset.owner_kind !== actor.kind || asset.visibility !== visibility || asset.state !== 'ready' || asset.message_id !== null || asset.expires_at <= Date.now()) messagingFail('MESSAGING_ATTACHMENT_UNAVAILABLE', 422);
        context.db.update('messaging_attachments', attachmentId, { message_id: id });
        releaseAttachmentReservation(context, asset);
      }
      const now = Date.now(), sequence = conversation.internal_sequence + 1, publicSequence = visibility === 'conversation' ? conversation.public_sequence + 1 : null;
      const row: MessageRow = { id, scope_id: actor.scopeId, conversation_id: conversation.id, sequence, public_sequence: publicSequence, revision: 1, author_id: actor.id,
        author_kind: actor.kind, visibility, text, created_at: now, edited_at: null, deleted: 0, attachment_ids: JSON.stringify(attachments) };
      context.db.createStrict('messaging_messages', row);
      const prior = conversation as JobConversation;
      if (visibility === 'conversation' && prior.context_revision >= Number.MAX_SAFE_INTEGER - 2) messagingFail('MESSAGING_CAPACITY', 429);
      const next: JobConversation = { ...prior, internal_sequence: sequence, public_sequence: publicSequence ?? conversation.public_sequence,
        updated_at: now, ...(visibility === 'conversation' ? { public_updated_at: now, context_revision: prior.context_revision + 1, customer_turn_id: member.role === 'customer' || conversation.kind === 'assistant' && actor.kind === 'user' ? id : null } : {}) };
      context.db.update('messaging_conversations', conversation.id, next);
      if (visibility === 'conversation') {
        if (conversation.channel_id && actor.kind !== 'external') appendMessagingJob(context, conversation, id, 'delivery', now);
        const policy = messagingMessageAssistantPolicy(actor, conversation, r.assistantPolicy, r.inboxAssistants);
        if (policy && (r.assistantEnabled === true || conversation.kind === 'assistant' || conversation.kind === 'support' && conversation.support_entry_id)) queueMessagingAssistant(context, next, policy);
        if (r.notificationsEnabled === true) appendMessagingJob(context, conversation, id, 'notification', now, null, r.notificationPath);
      }
      return projectMessage(row, staff);
    });
  });
}
/** Job identity binds the accepted message and ownership epoch; one queued start does not run a provider inline. */
export function appendMessagingJob(context: DatabaseWriteCommandContext, conversation: ConversationRow, messageId: string, kind: 'assistant' | 'delivery' | 'notification', now: number, policyHash: string | null = null, notificationPath?: unknown): string {
  const revision = (conversation as JobConversation).context_revision ?? 0, id = messagingHash(kind === 'assistant' ? [messageId, kind, conversation.owner_epoch, revision] : [messageId, kind]);
  if (context.db.get('messaging_jobs', id)) return id;
  context.db.createStrict('messaging_jobs', { id, scope_id: conversation.scope_id, conversation_id: conversation.id, message_id: messageId,
    kind, owner_epoch: conversation.owner_epoch, context_revision: revision, policy_hash: policyHash, assistant_id: kind === 'assistant' ? conversation.assistant_id ?? 'default' : null, dispatch_generation: 0, state: 'pending', lease_nonce: null, lease_expires: null, attempts: 0, provider_id: null, error_code: null, created_at: now, updated_at: now });
  if (kind === 'notification') captureMessagingNotificationAudience(context, conversation, messageId, id, now, notificationPath);
  return id;
}
export function queueMessagingAssistant(context: DatabaseWriteCommandContext, conversation: JobConversation, policy: unknown): string | null {
  if (!conversation.customer_turn_id || conversation.owner !== 'assistant' || conversation.archived) return null;
  if (typeof policy !== 'string' || !/^[a-f0-9]{64}$/.test(policy)) messagingFail('MESSAGING_INPUT_INVALID', 422);
  return appendMessagingJob(context, conversation, conversation.customer_turn_id, 'assistant', Date.now(), policy);
}
export function changeMessagingMessage(context: DatabaseWriteCommandContext, input: unknown): unknown {
  return messagingCommand(context, () => {
    const r = messagingRecord(input, ['actor', 'conversationId', 'id', 'requestId', 'expectedRevision', 'text', 'action', 'maxMessageLength', 'assistantPolicy', 'inboxAssistants']);
    const actor = captureMessagingActor(r.actor), { conversation, member } = conversationMember(context, actor, r.conversationId), staff = staffTimeline(conversation, member);
    const row = context.db.get('messaging_messages', messagingId(r.id)) as MessageRow | null;
    if (!row || row.conversation_id !== conversation.id || row.scope_id !== actor.scopeId || row.visibility === 'staff' && !staff || (staff ? row.sequence : row.public_sequence!) < member.history_from) messagingFail('MESSAGING_NOT_FOUND', 404);
    if (row.author_id !== actor.id || row.author_kind !== actor.kind) messagingFail('MESSAGING_FORBIDDEN', 403);
    const action = messagingChoice(r.action, ['edit', 'remove']), text = action === 'edit' ? messagingText(r.text, messagingInteger(r.maxMessageLength, 1, 20000)) : '';
    return messagingIntent(context, actor, r.requestId, [action, row.id, r.expectedRevision, text], () => {
      assertRevision(row, r.expectedRevision);
      if (row.deleted || conversation.archived) messagingFail('MESSAGING_STAGE_CONFLICT');
      // Delivery adapters must explicitly qualify edits; never label a web-only edit as a provider update.
      if (conversation.channel_id && row.visibility === 'conversation') messagingFail('MESSAGING_STAGE_CONFLICT');
      // A leave advances the conversation revision in the same commit as its upper bound.
      const next: MessageRow = { ...row, revision: row.revision + 1, text, edited_at: Date.now(), deleted: action === 'remove' ? 1 : 0,
        ...(conversation.kind === 'group' && !conversation.managed_group_id ? { edit_conversation_revision: conversation.revision } : {}) };
      context.db.update('messaging_messages', row.id, next);
      const prior = conversation as JobConversation;
      if (row.visibility === 'conversation' && prior.context_revision >= Number.MAX_SAFE_INTEGER - 2) messagingFail('MESSAGING_CAPACITY', 429);
      const changed: JobConversation = { ...prior, updated_at: next.edited_at!, ...(row.visibility === 'conversation' ? { public_updated_at: next.edited_at!, context_revision: prior.context_revision + 1,
        ...(action === 'remove' && prior.customer_turn_id === row.id ? { customer_turn_id: null } : {}) } : {}) };
      context.db.update('messaging_conversations', conversation.id, changed);
      const policy = messagingMessageAssistantPolicy(actor, conversation, r.assistantPolicy, r.inboxAssistants);
      if (row.visibility === 'conversation' && policy) queueMessagingAssistant(context, changed, policy);
      return projectMessage(next, staff);
    });
  });
}
export function reactMessagingMessage(context: DatabaseWriteCommandContext, input: unknown): unknown {
  return messagingCommand(context, () => {
    const r = messagingRecord(input, ['actor', 'conversationId', 'id', 'requestId', 'emoji', 'selected']), actor = captureMessagingActor(r.actor), { conversation, member } = conversationMember(context, actor, r.conversationId);
    const row = context.db.get('messaging_messages', messagingId(r.id)) as MessageRow | null;
    const staff = staffTimeline(conversation, member), emoji = messagingText(r.emoji, 32);
    if (typeof r.selected !== 'boolean') messagingFail('MESSAGING_INPUT_INVALID', 422);
    messagingChoice(emoji, MESSAGING_REACTIONS);
    if (!row || row.scope_id !== actor.scopeId || row.conversation_id !== conversation.id || row.visibility === 'staff' && !staff || (staff ? row.sequence : row.public_sequence!) < member.history_from) messagingFail('MESSAGING_NOT_FOUND', 404);
    return messagingIntent(context, actor, r.requestId, ['reaction', row.id, emoji, r.selected], () => {
      if (row.deleted || conversation.archived || conversation.channel_id) messagingFail('MESSAGING_STAGE_CONFLICT');
      const id = messagingHash([row.id, actor.id, emoji]), prior = context.db.get('messaging_reactions', id);
      if (r.selected && !prior) context.db.createStrict('messaging_reactions', { id, conversation_id: conversation.id, message_id: row.id, participant_id: actor.id, emoji });
      else if (!r.selected && prior) context.db.delete('messaging_reactions', id);
      return { id: row.id, selected: r.selected };
    });
  });
}
