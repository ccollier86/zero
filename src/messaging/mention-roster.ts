/** Read the bounded participant roster without loading any transcript or scanning unread history. */
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import type { ConversationKind, ConversationParticipant } from './contracts';
import { blockKey, captureMessagingActor, type MemberRow } from './realm-model';
import { readMessagingMembership } from './realm-queries';
import { messagingId, messagingRecord } from './validation';

export interface MessagingRoster {
  readonly kind: ConversationKind;
  readonly revision: number;
  readonly managedGroupId: string | null;
  readonly participants: readonly Pick<ConversationParticipant, 'id' | 'kind'>[];
  readonly canMention: boolean;
  readonly epochs: Readonly<Record<string, string>>;
}

export function readMessagingRoster({ database }: DatabaseReadQueryContext, input: unknown): MessagingRoster {
  const r = messagingRecord(input, ['actor', 'id']), actor = captureMessagingActor(r.actor);
  const { conversation } = readMessagingMembership(database, actor, messagingId(r.id));
  const rows = database.query<MemberRow>('SELECT * FROM messaging_members WHERE conversation_id=? AND scope_id=? AND active=1 ORDER BY joined_at,participant_id LIMIT 100')
    .all(conversation.id, actor.scopeId);
  const participants = rows.map(row => ({ id: row.participant_id, kind: row.kind }));
  let canMention = actor.kind === 'user' && !actor.portal && !conversation.archived && (conversation.kind === 'direct' || conversation.kind === 'group');
  if (canMention) {
    // Sending already rejects either direction of a block. Keep the whole picker quiet without identifying a blocker.
    const keys = participants.filter(row => row.id !== actor.id).flatMap(({ id }) => [blockKey(actor.scopeId, id, actor.id), blockKey(actor.scopeId, actor.id, id)]);
    if (keys.length && database.query(`SELECT id FROM messaging_blocks WHERE id IN (${keys.map(() => '?').join(',')}) LIMIT 1`).get(...keys)) canMention = false;
  }
  return { participants, canMention, kind: conversation.kind, revision: conversation.revision, managedGroupId: conversation.managed_group_id ?? null,
    epochs: Object.fromEntries(rows.flatMap(row => row.relationship_epoch ? [[row.participant_id, row.relationship_epoch]] : [])) };
}
