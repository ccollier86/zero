/** Track authorized direct-message read evidence in the same Fabric transaction as the reader's cursor. */
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import { directEvidence, directPeer, requiredReaderKey, type Preference } from './read-evidence';
export { READ_COVERAGE_SQL } from './read-evidence';
import type { MessagingReadSharing, MessagingReadTime } from './contracts';
import { messagingCommand } from './realm-errors';
import {
  assertMessagingContact, blockKey, captureMessagingActor, conversationMember,
  messagingIntent, type ConversationRow, type MemberRow, type MessagingActor,
} from './realm-model';
import { readMessagingMembership } from './realm-queries';
import { messagingFail, messagingId, messagingInteger, messagingRecord } from './validation';

const MAX_READ_EVENTS = 1024;

/** Keep the caller's revision independent of peer changes and re-project fresh settings on every retry. */
export function setMessagingReadSharing(context: DatabaseWriteCommandContext, input: unknown) {
  return messagingCommand(context, () => {
    const r = messagingRecord(input, ['actor', 'id', 'enabled', 'expectedRevision', 'requestId']);
    const actor = captureMessagingActor(r.actor), { conversation, member } = conversationMember(context, actor, r.id);
    const peer = directPeer(conversation, member, key => context.db.get('messaging_members', key) as MemberRow | null);
    if (actor.requiredDirectReads) messagingFail('MESSAGING_FORBIDDEN', 403);
    const enabled = r.enabled, revision = messagingInteger(r.expectedRevision, 0);
    if (typeof enabled !== 'boolean') messagingFail('MESSAGING_INPUT_INVALID', 422);
    if (enabled) assertMessagingContact(context, actor, peer.participant_id, false);
    return messagingIntent(context, actor, r.requestId, ['read-sharing', conversation.id, enabled, revision], () => {
      const prior = context.db.get('messaging_read_sharing', member.id) as Preference | null;
      if ((prior?.revision ?? 0) !== revision) messagingFail('MESSAGING_REVISION_CONFLICT');
      if (revision >= Number.MAX_SAFE_INTEGER - 2) messagingFail('MESSAGING_CAPACITY', 429);
      const changed = (prior?.enabled === 1) !== enabled;
      const row = { id: member.id, scope_id: actor.scopeId, conversation_id: conversation.id, participant_id: actor.id,
        enabled: Number(enabled), revision: revision + 1, next_slot: prior?.next_slot ?? 0,
        after_sequence: changed ? conversation.public_sequence : prior?.after_sequence ?? 0 };
      if (prior) context.db.update('messaging_read_sharing', member.id, row);
      else context.db.createStrict('messaging_read_sharing', row);
      // Invalidate live message details only at a mutual transition. A unilateral preference stays private.
      if (changed && context.db.get('messaging_read_sharing', peer.id)?.enabled === 1) {
        if (conversation.revision >= Number.MAX_SAFE_INTEGER - 2) messagingFail('MESSAGING_CAPACITY', 429);
        context.db.update('messaging_conversations', conversation.id, { revision: conversation.revision + 1 });
      }
      return { id: conversation.id };
    });
  });
}

/** Store one non-overlapping range per advancing mark, with a fixed number of indexed slots per reader. */
export function recordMessagingRead(context: DatabaseWriteCommandContext, actor: MessagingActor, conversation: ConversationRow, member: MemberRow, through: number) {
  if (conversation.kind !== 'direct' || through <= member.read_sequence) return;
  const self = context.db.get('messaging_read_sharing', member.id) as Preference | null;
  const required = actor.requiredDirectReads === true;
  if (!required && self?.enabled !== 1) return;
  const peer = directPeer(conversation, member, key => context.db.get('messaging_members', key) as MemberRow | null);
  const other = required ? null : context.db.get('messaging_read_sharing', peer.id) as Preference | null;
  if ((!required && other?.enabled !== 1) || context.db.get('messaging_blocks', blockKey(member.scope_id, member.participant_id, peer.participant_id))
    || context.db.get('messaging_blocks', blockKey(member.scope_id, peer.participant_id, member.participant_id))) return;
  const from = Math.max(member.read_sequence + 1, member.history_from, peer.history_from,
    required ? 0 : Math.max(self!.after_sequence, other!.after_sequence) + 1);
  if (from > through) return;
  const slot = self?.next_slot ?? 0;
  const id = member.id + ':' + slot;
  const event = { id, scope_id: member.scope_id, reader_key: required ? requiredReaderKey(member.id) : member.id, from_sequence: from, through_sequence: through, read_at: Date.now() };
  if (context.db.get('messaging_read_events', id)) context.db.update('messaging_read_events', id, event);
  else context.db.createStrict('messaging_read_events', event);
  const next_slot = (slot + 1) % MAX_READ_EVENTS;
  if (self) context.db.update('messaging_read_sharing', member.id, { next_slot });
  else context.db.createStrict('messaging_read_sharing', { id: member.id, scope_id: member.scope_id, conversation_id: conversation.id,
    participant_id: member.participant_id, enabled: 0, revision: 0, after_sequence: 0, next_slot });
}

/** Supply the private service with the peer key for its final current-account and tenant check. */
export function readMessagingReadSharing({ database }: DatabaseReadQueryContext, input: unknown): MessagingReadSharing & { peerId: string } {
  const r = messagingRecord(input, ['actor', 'id']), actor = captureMessagingActor(r.actor);
  const { conversation, member } = readMessagingMembership(database, actor, messagingId(r.id));
  const { state, peerId } = directEvidence(database, actor, conversation, member);
  return { ...state, peerId };
}

/** Look up the first covering acknowledgment for one eligible direct message. Missing ranges remain unknown. */
export function readMessagingReadTime({ database }: DatabaseReadQueryContext, input: unknown): MessagingReadTime & { peerId?: string } {
  const r = messagingRecord(input, ['actor', 'id', 'messageId']), messageId = messagingId(r.messageId), actor = captureMessagingActor(r.actor);
  const { conversation, member } = readMessagingMembership(database, actor, messagingId(r.id));
  const disclosure = directEvidence(database, actor, conversation, member);
  if (!disclosure.state.mutual) return { readAt: null };
  const row = database.query<{ public_sequence: number; created_at: number; author_id: string }>(`SELECT public_sequence,created_at,author_id FROM messaging_messages
    WHERE id=? AND scope_id=? AND conversation_id=? AND author_kind='user'
      AND visibility='conversation' AND deleted=0 AND edited_at IS NULL AND revision=1`)
    .get(messageId, actor.scopeId, conversation.id);
  const readAt = row ? disclosure.readAt(row.public_sequence, row.created_at, row.author_id) : null;
  return readAt === null ? { readAt } : { peerId: disclosure.peerId, readAt };
}
