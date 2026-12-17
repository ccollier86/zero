/** Match an ordinary group's live participants inside the tracked conversation-create command. */
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import { assertMessagingMember, captureMessagingActor, memberKey, type ConversationRow, type MemberRow, type MessagingActor } from './realm-model';
import { messagingArray, messagingFail, messagingId, messagingRecord } from './validation';

/** Only a group creation may opt in. Reject coercion at the facade and again in the actor. */
export function captureGroupReuse(kind: 'direct' | 'group', value: unknown): boolean {
  if (value !== undefined && (kind !== 'group' || typeof value !== 'boolean')) messagingFail('MESSAGING_INPUT_INVALID', 422);
  return value === true;
}

/** Messaging IDs are ASCII, so this byte order matches migration 012's SQLite BINARY order. */
export function groupRoster(members: readonly string[]): string {
  return JSON.stringify([...members].sort());
}

// Retained planner statistics can otherwise favor the support queue's broader scope/kind index.
export const MATCHING_GROUP_SQL = `SELECT * FROM messaging_conversations INDEXED BY messaging_group_roster
  WHERE scope_id=? AND kind='group' AND archived=0 AND managed_group_id IS NULL AND members_json=?
  ORDER BY created_at,id LIMIT 1`;
export const ACTIVE_GROUP_MEMBERS_SQL = `SELECT * FROM messaging_members INDEXED BY messaging_member_conversation
  WHERE conversation_id=? AND scope_id=? AND active=1 LIMIT ?`;

/** Check one deterministic candidate against its authoritative active rows, including the caller. */
export function readMatchingGroup({ database }: DatabaseReadQueryContext, input: unknown) {
  const r = messagingRecord(input, ['actor', 'members']), actor = captureMessagingActor(r.actor);
  const members = messagingArray(r.members, 100).map(messagingId), expected = new Set(members);
  if (actor.kind !== 'user' || actor.portal || actor.directEpochs !== undefined || !expected.has(actor.id)
    || expected.size !== members.length || members.length < 2) messagingFail('MESSAGING_FORBIDDEN', 403);
  const group = database.query<ConversationRow>(MATCHING_GROUP_SQL).get(actor.scopeId, groupRoster(members));
  if (!group) return null;
  const active = database.query<MemberRow>(ACTIVE_GROUP_MEMBERS_SQL).all(group.id, actor.scopeId, members.length + 1);
  if (active.length !== expected.size || active.some(row => row.kind !== 'user' || row.role !== 'member' && row.role !== 'owner'
    || !expected.delete(row.participant_id) || row.id !== memberKey(group.id, row.participant_id))) return null;
  assertMessagingMember(actor, group, active.find(row => row.participant_id === actor.id) ?? null);
  return { id: group.id, revision: group.revision };
}

/** Run the registered query on the same writer transaction, after recipient and contact admission. */
export function matchingGroup(context: DatabaseWriteCommandContext, actor: MessagingActor, members: readonly string[]) {
  const result = context.query('messaging.group.match', { actor: { ...actor }, members }) as
    { ok: true; value: ReturnType<typeof readMatchingGroup> } | { ok: false; code: string; status: number };
  if (!result.ok) messagingFail(result.code, result.status);
  return result.value;
}
