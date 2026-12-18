/** Current direct-chat lookup for a People shortcut. Each direction uses one indexed seek. */
import type { DatabaseReadQueryConnection, DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import { assertMessagingMember, blockKey, captureMessagingActor, contactKey, memberKey,
  type ConversationRow, type MemberRow, type MessagingActor } from './realm-model';
import { messagingFail, messagingId, messagingRecord } from './validation';

/** Reject coercion and mismatched requests both at the public facade and inside the actor. */
export function captureDirectReuse(kind: 'direct' | 'group', value: unknown): boolean {
  if (value !== undefined && (kind !== 'direct' || typeof value !== 'boolean')) messagingFail('MESSAGING_INPUT_INVALID', 422);
  return value === true;
}

// IS handles both an ordinary NULL epoch and an exact application-managed admission.
export const MATCHING_DIRECT_SQL = `SELECT * FROM messaging_conversations INDEXED BY messaging_direct_pair
  WHERE scope_id=? AND kind='direct' AND archived=0 AND managed_group_id IS NULL AND members_json=? AND relationship_epoch IS ?
  ORDER BY public_updated_at DESC,id LIMIT 1`;

/** A retained pair string cannot grant access on its own. Check both active user rows and reject extra members. */
export function readMatchingDirect({ database }: DatabaseReadQueryContext, input: unknown) {
  const r = messagingRecord(input, ['actor', 'peer']), actor = captureMessagingActor(r.actor), peer = messagingId(r.peer);
  const epoch = actor.directEpochs?.[peer] ?? null;
  if (actor.kind !== 'user' || actor.portal || actor.id === peer || actor.directEpochs && !epoch) messagingFail('MESSAGING_FORBIDDEN', 403);
  const statement = database.query<ConversationRow>(MATCHING_DIRECT_SQL);
  const first = statement.get(actor.scopeId, JSON.stringify([actor.id, peer]), epoch);
  const second = statement.get(actor.scopeId, JSON.stringify([peer, actor.id]), epoch);
  // Messaging IDs are ASCII. Match inbox order across both creation directions, including timestamp ties.
  const row = !first || second && (second.public_updated_at > first.public_updated_at ||
    second.public_updated_at === first.public_updated_at && second.id < first.id) ? second : first;
  if (!row) return null;
  const active = database.query<MemberRow>(`SELECT * FROM messaging_members INDEXED BY messaging_member_conversation
    WHERE conversation_id=? AND scope_id=? AND active=1 LIMIT 3`).all(row.id, actor.scopeId);
  const pair = new Set([actor.id, peer]);
  if (active.length !== 2 || active.some(member => member.kind !== 'user' || member.role !== 'member' && member.role !== 'owner'
    || !pair.delete(member.participant_id) || member.id !== memberKey(row.id, member.participant_id))) messagingFail('MESSAGING_FORBIDDEN', 403);
  assertMessagingMember(actor, row, active.find(member => member.participant_id === actor.id) ?? null);
  return { id: row.id, revision: row.revision };
}

/** Run inside the same tracked writer transaction as the optional insert and the caller's receipt. */
export function matchingDirect(context: DatabaseWriteCommandContext, actor: MessagingActor, peer: string) {
  const result = context.query('messaging.direct.match', { actor: { ...actor }, peer }) as
    { ok: true; value: ReturnType<typeof readMatchingDirect> } | { ok: false; code: string; status: number };
  if (!result.ok) messagingFail(result.code, result.status);
  return result.value;
}

/** Fabric can replay a commit without re-running its writer. Recheck the shortcut's admission before releasing the result. */
export function assertDirectShortcut(database: DatabaseReadQueryConnection, actor: MessagingActor, peer: string, contactsOnly: unknown) {
  if (typeof contactsOnly !== 'boolean') messagingFail('MESSAGING_INPUT_INVALID', 422);
  const blocked = database.query('SELECT 1 FROM messaging_blocks WHERE id IN (?,?) LIMIT 1')
    .get(blockKey(actor.scopeId, actor.id, peer), blockKey(actor.scopeId, peer, actor.id));
  if (blocked) messagingFail('MESSAGING_BLOCKED');
  if (contactsOnly && !database.query("SELECT 1 FROM messaging_contacts WHERE id=? AND state='accepted'").get(contactKey(actor.scopeId, actor.id, peer))) {
    messagingFail('MESSAGING_CONTACT_REQUIRED');
  }
}
