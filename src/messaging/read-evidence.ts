/** Indexed read evidence for admitted direct participants. No event may grant access to a conversation. */
import type { DatabaseReadQueryConnection } from '../databases/database-realm';
import type { Row } from '../sync/types';
import type { DurableMessage } from './contracts';
import {
  blockKey, conversationMembers, memberKey, type MessagingActor, type MemberRow, type ConversationRow,
} from './realm-model';
import { messagingFail } from './validation';

export type Preference = Row & { id: string; enabled: number; revision: number; after_sequence: number; next_slot: number };

/** Require two distinct active human members of this direct conversation, even for a global staff actor. */
export function directPeer(conversation: ConversationRow, member: MemberRow, find: (key: string) => MemberRow | null): MemberRow {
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

// Member keys are hex hashes. A separate indexed key prevents required-only
// acknowledgments leaking into mutual mode after a configuration rollback.
// Both policies share the same bounded slot IDs, so storage never doubles.
export const requiredReaderKey = (id: string) => 'required:' + id;

export const READ_COVERAGE_SQL = 'SELECT from_sequence,read_at FROM messaging_read_events WHERE scope_id=? AND reader_key=? AND through_sequence>=? ORDER BY through_sequence LIMIT 1';

/** Reuse a single admission decision for one bounded page in the same SQLite snapshot. */
export function directEvidence(database: DatabaseReadQueryConnection, actor: MessagingActor, conversation: ConversationRow, member: MemberRow) {
  const peer = directPeer(conversation, member, key => database.query<MemberRow>('SELECT * FROM messaging_members WHERE id=?').get(key));
  const preference = database.query<Preference>('SELECT * FROM messaging_read_sharing WHERE scope_id=? AND conversation_id=? AND id=? AND participant_id=?');
  const self = preference.get(actor.scopeId, conversation.id, member.id, actor.id);
  const other = self?.enabled === 1 ? preference.get(actor.scopeId, conversation.id, peer.id, peer.participant_id) : null;
  const required = actor.requiredDirectReads === true;
  const enabled = required || self?.enabled === 1;
  const mutual = (required || other?.enabled === 1) && !database.query('SELECT id FROM messaging_blocks WHERE id IN (?,?) LIMIT 1')
    .get(blockKey(actor.scopeId, actor.id, peer.participant_id), blockKey(actor.scopeId, peer.participant_id, actor.id));
  const state = { enabled, mutual, revision: self?.revision ?? 0, ...(required ? { policy: 'required' as const } : {}) };
  const firstShared = self?.enabled === 1 && other?.enabled === 1
    ? Math.max(self.after_sequence, other.after_sequence) + 1 : Infinity;
  const firstVisible = Math.max(member.history_from, peer.history_from);
  const coverage = database.query<{ from_sequence: number; read_at: number }>(READ_COVERAGE_SQL);
  function lookup(reader: string, sequence: number, createdAt: number) {
    const found = coverage.get(actor.scopeId, reader, sequence);
    if (!found || found.from_sequence > sequence || !Number.isSafeInteger(found.read_at)
      || found.read_at < createdAt || found.read_at > 8_640_000_000_000_000) return null;
    return found.read_at;
  }
  function readAt(sequence: number, createdAt: number, authorId: string) {
    // Only required mode discloses the viewer's own acknowledgement on incoming messages.
    const reader = authorId === actor.id ? peer : required && authorId === peer.participant_id ? member : null;
    if (!reader || !mutual || sequence < firstVisible || sequence > reader.read_sequence) return null;
    // Retained voluntary receipts still require both original, current grants.
    return (required ? lookup(requiredReaderKey(reader.id), sequence, createdAt) : null)
      ?? (sequence >= firstShared ? lookup(reader.id, sequence, createdAt) : null);
  }
  return { peerId: peer.participant_id, state, readAt };
}

/** The private peer key travels only to the Guardian facade for current-account revalidation. */
export type ReceiptProjection = DurableMessage & { readonly receiptPeerId?: string };

export function directMessageProjector(database: DatabaseReadQueryConnection, actor: MessagingActor,
  conversation: ConversationRow, member: MemberRow) {
  let disclosure: ReturnType<typeof directEvidence> | undefined;
  return (message: DurableMessage): ReceiptProjection => {
    if (!actor.requiredDirectReads || conversation.kind !== 'direct'
      || message.authorKind !== 'user' || message.visibility !== 'conversation' || message.deleted
      || message.editedAt !== null || message.revision !== 1) return message;
    disclosure ??= directEvidence(database, actor, conversation, member);
    const readAt = disclosure.readAt(message.sequence, message.createdAt, message.authorId);
    return readAt === null ? { ...message, readAt } : { ...message, readAt, receiptPeerId: disclosure.peerId };
  };
}
