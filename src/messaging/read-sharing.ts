/** Track mutual direct-message read evidence in the same Fabric transaction as the reader's cursor. */
import type { DatabaseReadQueryConnection, DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { Row } from '../sync/types';
import type { MessagingReadSharing, MessagingReadTime } from './contracts';
import { messagingCommand } from './realm-errors';
import {
  assertMessagingContact, blockKey, captureMessagingActor, conversationMember, conversationMembers, memberKey,
  messagingIntent, type ConversationRow, type MemberRow,
} from './realm-model';
import { readMessagingMembership } from './realm-queries';
import { messagingFail, messagingId, messagingInteger, messagingRecord } from './validation';

const MAX_READ_EVENTS = 1024;
type Preference = Row & { id: string; enabled: number; revision: number; after_sequence: number; next_slot: number };

/** Require two distinct active human members of this direct conversation, even for a global staff actor. */
function directPeer(conversation: ConversationRow, member: MemberRow, find: (key: string) => MemberRow | null): MemberRow {
  const users = conversationMembers(conversation);
  const other = users.find(id => id !== member.participant_id);
  if (conversation.kind !== 'direct' || conversation.managed_group_id || users.length !== 2 || !other
    || !users.includes(member.participant_id)) messagingFail('MESSAGING_NOT_FOUND', 404);
  const peer = find(memberKey(conversation.id, other));
  if (!peer || peer.participant_id !== other || ![member, peer].every(row => row.kind === 'user'
    && row.active === 1 && row.scope_id === conversation.scope_id && row.conversation_id === conversation.id
    && (row.role === 'owner' || row.role === 'member'))) messagingFail('MESSAGING_NOT_FOUND', 404);
  return peer;
}

/** Keep the caller's revision independent of peer changes and re-project fresh settings on every retry. */
export function setMessagingReadSharing(context: DatabaseWriteCommandContext, input: unknown) {
  return messagingCommand(context, () => {
    const r = messagingRecord(input, ['actor', 'id', 'enabled', 'expectedRevision', 'requestId']);
    const actor = captureMessagingActor(r.actor), { conversation, member } = conversationMember(context, actor, r.id);
    const peer = directPeer(conversation, member, key => context.db.get('messaging_members', key) as MemberRow | null);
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
export function recordMessagingRead(context: DatabaseWriteCommandContext, conversation: ConversationRow, member: MemberRow, through: number) {
  if (conversation.kind !== 'direct' || through <= member.read_sequence) return;
  const self = context.db.get('messaging_read_sharing', member.id) as Preference | null;
  if (self?.enabled !== 1) return;
  const peer = directPeer(conversation, member, key => context.db.get('messaging_members', key) as MemberRow | null);
  const other = context.db.get('messaging_read_sharing', peer.id) as Preference | null;
  if (other?.enabled !== 1 || context.db.get('messaging_blocks', blockKey(member.scope_id, member.participant_id, peer.participant_id))
    || context.db.get('messaging_blocks', blockKey(member.scope_id, peer.participant_id, member.participant_id))) return;
  const from = Math.max(member.read_sequence + 1, member.history_from, peer.history_from, self.after_sequence + 1, other.after_sequence + 1);
  if (from > through) return;
  const id = member.id + ':' + self.next_slot;
  const event = { id, scope_id: member.scope_id, reader_key: member.id, from_sequence: from, through_sequence: through, read_at: Date.now() };
  if (context.db.get('messaging_read_events', id)) context.db.update('messaging_read_events', id, event);
  else context.db.createStrict('messaging_read_events', event);
  context.db.update('messaging_read_sharing', member.id, { next_slot: (self.next_slot + 1) % MAX_READ_EVENTS });
}

/** Revalidate current direct admission and both grants for every private settings or evidence read. */
function sharing(database: DatabaseReadQueryConnection, actorInput: unknown, id: unknown) {
  const actor = captureMessagingActor(actorInput);
  const { conversation, member } = readMessagingMembership(database, actor, messagingId(id));
  const peer = directPeer(conversation, member, key => database.query<MemberRow>('SELECT * FROM messaging_members WHERE id=?').get(key));
  const preference = database.query<Preference>('SELECT * FROM messaging_read_sharing WHERE scope_id=? AND conversation_id=? AND id=? AND participant_id=?');
  const self = preference.get(actor.scopeId, conversation.id, member.id, actor.id);
  const enabled = self?.enabled === 1;
  const other = enabled ? preference.get(actor.scopeId, conversation.id, peer.id, peer.participant_id) : null;
  const mutual = other?.enabled === 1 && !database.query('SELECT id FROM messaging_blocks WHERE id IN (?,?) LIMIT 1')
    .get(blockKey(actor.scopeId, actor.id, peer.participant_id), blockKey(actor.scopeId, peer.participant_id, actor.id));
  return { actor, conversation, member, peer, self, other, state: { enabled, mutual, revision: self?.revision ?? 0 } };
}

/** Supply the private service with the peer key for its final current-account and tenant check. */
export function readMessagingReadSharing({ database }: DatabaseReadQueryContext, input: unknown): MessagingReadSharing & { peerId: string } {
  const r = messagingRecord(input, ['actor', 'id']);
  const { state, peer } = sharing(database, r.actor, r.id);
  return { ...state, peerId: peer.participant_id };
}

export const READ_COVERAGE_SQL = 'SELECT from_sequence,read_at FROM messaging_read_events WHERE scope_id=? AND reader_key=? AND through_sequence>=? ORDER BY through_sequence LIMIT 1';

/** Look up the first covering acknowledgment for one current, own message. Missing ranges remain unknown. */
export function readMessagingReadTime({ database }: DatabaseReadQueryContext, input: unknown): MessagingReadTime & { peerId?: string } {
  const r = messagingRecord(input, ['actor', 'id', 'messageId']), messageId = messagingId(r.messageId);
  const { actor, conversation, member, peer, self, other, state } = sharing(database, r.actor, r.id);
  if (!state.mutual || !self || !other) return { readAt: null };
  const row = database.query<{ public_sequence: number; created_at: number }>(`SELECT public_sequence,created_at FROM messaging_messages
    WHERE id=? AND scope_id=? AND conversation_id=? AND author_id=? AND author_kind='user'
      AND visibility='conversation' AND deleted=0 AND edited_at IS NULL AND revision=1`)
    .get(messageId, actor.scopeId, conversation.id, actor.id);
  if (!row || row.public_sequence < Math.max(member.history_from, peer.history_from)
    || row.public_sequence <= Math.max(self.after_sequence, other.after_sequence)) return { readAt: null };
  const evidence = database.query<{ from_sequence: number; read_at: number }>(READ_COVERAGE_SQL)
    .get(actor.scopeId, peer.id, row.public_sequence);
  if (!evidence || evidence.from_sequence > row.public_sequence || evidence.read_at < row.created_at) return { readAt: null };
  return { peerId: peer.participant_id, readAt: evidence.read_at };
}
