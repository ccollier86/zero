/** Reuse the same viewer admission before paging, counting and projecting minimized identities. */
import type { DatabaseReadQueryConnection } from '../databases/database-realm';
import type { ConversationKind } from './contracts';
import { assertMessagingMember, blockKey, conversationMembers, memberKey, type ConversationRow, type MemberRow, type MessagingActor } from './realm-model';
import { messagingSupportStaffFilter } from './support-admission';
import { messagingArray, messagingFail, messagingId } from './validation';

export function assertInboxActor(actor: MessagingActor): void {
  if (actor.kind !== 'user' || actor.portal || actor.visitor) messagingFail('MESSAGING_FORBIDDEN', 403);
}

export function captureInboxIds(input: unknown): string[] {
  const ids = messagingArray(input, 8).map(messagingId);
  if (new Set(ids).size !== ids.length) messagingFail('MESSAGING_INPUT_INVALID', 422);
  return ids;
}

export function admittedInbox(actor: MessagingActor, archived?: boolean) {
  const where = ['m.scope_id=?', 'm.participant_id=?', 'm.kind=?', 'm.active=1', 'c.scope_id=m.scope_id'];
  const values: (string | number)[] = [actor.scopeId, actor.id, actor.kind];
  if (archived !== undefined) { where.push('c.archived=?'); values.push(archived ? 1 : 0); }
  if (!actor.staff) where.push("m.role!='staff'");
  if (actor.portal) where.push("c.kind='support'");
  const inboxes = Object.keys(actor.inboxPolicies ?? {});
  where.push(inboxes.length ? `(m.role!='customer' OR m.kind!='user' OR c.support_entry_id IS NULL OR c.visitor_session_id IS NOT NULL OR c.support_entry_id IN (${inboxes.map(() => '?').join(',')}))`
    : "(m.role!='customer' OR m.kind!='user' OR c.support_entry_id IS NULL OR c.visitor_session_id IS NOT NULL)"); values.push(...inboxes);
  const support = messagingSupportStaffFilter(actor, 'c.');
  where.push(`(m.role!='staff' OR (c.kind='support' AND ${support.sql}))`); values.push(...support.values);
  const assistants = Object.keys(actor.assistantPolicies ?? {});
  where.push(assistants.length ? `(c.kind!='assistant' OR c.assistant_id IN (${assistants.map(() => '?').join(',')}))` : "c.kind!='assistant'");
  values.push(...assistants);
  const groups = Object.entries(actor.groupPolicies ?? {});
  const groupFilter = actor.relationshipEpochs ? '(c.managed_group_id=? AND c.group_policy_hash=? AND m.relationship_epoch=?)'
    : '(c.managed_group_id=? AND c.group_policy_hash=?)';
  where.push(groups.length ? `(c.managed_group_id IS NULL OR ${groups.map(() => groupFilter).join(' OR ')})` : 'c.managed_group_id IS NULL');
  for (const [id, hash] of groups) {
    values.push(id, hash);
    if (actor.relationshipEpochs) values.push(actor.relationshipEpochs[id] ?? '');
  }
  if (actor.directEpochs !== undefined) {
    // Build the eligible (peer, epoch) set once. Re-scanning a large relationship
    // graph for every conversation would be quadratic for a quiet inbox.
    where.push(`(c.managed_group_id IS NOT NULL OR (c.kind='direct' AND EXISTS (
      SELECT 1 FROM json_each(c.members_json) member WHERE member.value<>?
        AND (member.value,c.relationship_epoch) IN (SELECT key,value FROM json_each(?)))))`);
    values.push(actor.id, JSON.stringify(actor.directEpochs));
  } else where.push('c.relationship_epoch IS NULL');
  return { where, values };
}

// Same visibility and lower bounds as projectMessagingConversation. Seek past the read cursor AND
// pre-membership history in the covering index, stopping at the first undeleted, non-self message.
export const UNREAD_CHAT = `(CASE
  WHEN c.kind='support' AND m.role='staff' AND c.internal_sequence<=m.read_sequence THEN 0
  WHEN c.kind='support' AND m.role='staff' THEN EXISTS (
    SELECT 1 FROM messaging_messages msg INDEXED BY messaging_unread_staff
    WHERE msg.conversation_id=c.id AND msg.sequence>=max(m.read_sequence+1,m.history_from)
      AND msg.deleted=0 AND msg.author_id!=m.participant_id)
  WHEN c.public_sequence<=m.read_sequence THEN 0
  ELSE EXISTS (
    SELECT 1 FROM messaging_messages msg INDEXED BY messaging_unread_public
    WHERE msg.conversation_id=c.id AND msg.visibility='conversation'
      AND msg.public_sequence>=max(m.read_sequence+1,m.history_from)
      AND msg.deleted=0 AND msg.author_id!=m.participant_id)
  END)`;

interface InboxIdentity {
  id: string; kind: ConversationKind; title: string; unread: boolean; peerId?: string;
}
export interface InboxProjection { unreadCount: number; heads: InboxIdentity[]; archivedIds?: string[] }

/** CROSS JOIN keeps the viewer's membership index outermost. Never page through transcripts to count. */
export function inboxSummaryFrom(actor: MessagingActor) {
  const { where, values } = admittedInbox(actor);
  const from = `FROM messaging_members m INDEXED BY messaging_member_directory
    CROSS JOIN messaging_conversations c ON c.id=m.conversation_id WHERE ${where.join(' AND ')}`;
  return { from, values, count: `SELECT count(*) AS count FROM (SELECT 1 ${from} AND c.archived=0 AND ${UNREAD_CHAT} LIMIT 100)` };
}

export function readInboxSummary(database: DatabaseReadQueryConnection, actor: MessagingActor, input: unknown): InboxProjection {
  assertInboxActor(actor);
  const ids = captureInboxIds(input), { from, values, count } = inboxSummaryFrom(actor);
  const unreadCount = database.query<{ count: number }>(count).get(...values)!.count;
  const heads: InboxIdentity[] = [];
  if (!ids.length) return { unreadCount, heads };
  const archivedIds: string[] = [];
  const rows = database.query<ConversationRow & { has_unread: number }>(`SELECT c.*,
    CASE WHEN c.archived=0 THEN ${UNREAD_CHAT} ELSE 0 END AS has_unread
    ${from} AND m.conversation_id IN (${ids.map(() => '?').join(',')})`).all(...values, ...ids);
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    const member = database.query<MemberRow>('SELECT * FROM messaging_members WHERE id=?').get(memberKey(id, actor.id));
    assertMessagingMember(actor, row, member);
    let peerId: string | undefined;
    if (row.kind === 'direct') {
      // Neither an active shortcut nor an archive hint survives a block.
      peerId = conversationMembers(row).find(person => person !== actor.id);
      if (!peerId || !database.query("SELECT 1 FROM messaging_members WHERE id=? AND scope_id=? AND kind='user' AND active=1")
        .get(memberKey(id, peerId), actor.scopeId)) continue;
      if (database.query('SELECT 1 FROM messaging_blocks WHERE id IN (?,?) LIMIT 1')
        .get(blockKey(actor.scopeId, actor.id, peerId), blockKey(actor.scopeId, peerId, actor.id))) continue;
    }
    if (row.archived === 1) archivedIds.push(id);
    else if (row.archived === 0) heads.push({ id, kind: row.kind, title: peerId ? '' : row.title,
      unread: row.has_unread === 1, ...(peerId ? { peerId } : {}) });
  }
  return { unreadCount, heads, ...(archivedIds.length ? { archivedIds } : {}) };
}
