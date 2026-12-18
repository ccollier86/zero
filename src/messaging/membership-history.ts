/** Voluntary group departures retain a read-only, revision-bounded public timeline. */
import type { DatabaseReadQueryConnection, DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { MessagingHistoryMessage, MessagingHistoryPeriod, MessagingPage } from './contracts';
import { captureMessagingActor, memberKey, projectMessage, type ConversationRow, type MemberRow, type MessageRow, type MessagingActor } from './realm-model';
import { messagingSearch } from './realm-queries';
import { messagingFail, messagingId, messagingInteger, messagingRecord } from './validation';

interface Period {
  id: string; conversation_id: string; history_from: number; history_through: number;
  leave_revision: number; title: string; left_at: number;
}

/** Only ordinary groups admit this path. A portal or relationship-bound actor cannot inherit a grant. */
function assertHistoryActor(actor: MessagingActor): void {
  if (actor.kind !== 'user' || actor.portal || actor.visitor || actor.directEpochs !== undefined || actor.relationshipEpochs !== undefined)
    messagingFail('MESSAGING_NOT_FOUND', 404);
}

/** Capture a voluntary exit or invalidate every earlier period in the same tracked membership change. */
export function endGroupMembership({ db }: DatabaseWriteCommandContext, actor: MessagingActor, conversation: ConversationRow, member: MemberRow): void {
  assertHistoryActor(actor);
  if (conversation.kind !== 'group' || conversation.scope_id !== actor.scopeId || conversation.managed_group_id || conversation.relationship_epoch || member.relationship_epoch ||
    member.kind !== 'user' || member.role !== 'member' || member.active !== 1 || member.conversation_id !== conversation.id ||
    member.scope_id !== actor.scopeId || member.id !== memberKey(conversation.id, member.participant_id)) messagingFail('MESSAGING_NOT_FOUND', 404);
  const generation = messagingInteger(member.history_generation, 0);
  if (member.participant_id !== actor.id) {
    db.update('messaging_members', member.id, { active: 0, history_generation: generation + 1 });
    return;
  }
  db.createStrict('messaging_history_periods', {
    id: crypto.randomUUID(), scope_id: actor.scopeId, participant_id: actor.id, conversation_id: conversation.id,
    member_id: member.id, history_generation: generation, history_from: member.history_from, history_through: conversation.public_sequence,
    title: conversation.title, left_at: Date.now(), leave_revision: conversation.revision,
  });
  db.update('messaging_members', member.id, { active: 0, has_voluntary_history: 1 });
}

// The member row survives both exit and re-entry. Check its revocation generation, never its live roster.
const ADMITTED_PERIOD = `SELECT p.* FROM messaging_history_periods p
  JOIN messaging_members m ON m.id=p.member_id AND m.scope_id=p.scope_id AND m.conversation_id=p.conversation_id
    AND m.participant_id=p.participant_id AND m.kind='user' AND m.role IN ('member','owner') AND m.relationship_epoch IS NULL
    AND m.has_voluntary_history=1 AND m.history_generation=p.history_generation
  JOIN messaging_conversations c ON c.id=p.conversation_id AND c.scope_id=p.scope_id
    AND c.kind='group' AND c.managed_group_id IS NULL AND c.relationship_epoch IS NULL
  WHERE p.id=? AND p.scope_id=? AND p.participant_id=?`;

/** Resolve by opaque period ID with the server-minted actor on every request. */
function readPeriod(database: DatabaseReadQueryConnection, actor: MessagingActor, id: string): Period {
  assertHistoryActor(actor);
  const period = database.query<Period>(ADMITTED_PERIOD).get(id, actor.scopeId, actor.id);
  if (!period) messagingFail('MESSAGING_NOT_FOUND', 404);
  return period;
}

/** The revision of the last edit orders edits and exits even if their timestamps coincide. */
function retainedContent(period: Period, row: MessageRow): boolean {
  return row.deleted === 0 && typeof row.edit_conversation_revision === 'number' && row.edit_conversation_revision <= period.leave_revision;
}

/** Reuse the same bounds and revision checks before releasing a historical attachment. */
export function assertHistoryMessage(database: DatabaseReadQueryConnection, actor: MessagingActor, periodId: string, message: MessageRow): void {
  const period = readPeriod(database, actor, periodId);
  if (message.scope_id !== actor.scopeId || message.conversation_id !== period.conversation_id || message.visibility !== 'conversation' ||
    message.public_sequence === null || !(message.public_sequence >= period.history_from && message.public_sequence <= period.history_through) ||
    !retainedContent(period, message)) messagingFail('MESSAGING_NOT_FOUND', 404);
}

/** Page before checking revocations to bound work even when all earlier grants were revoked. */
export function listMessagingHistoryPeriods({ database }: DatabaseReadQueryContext, input: unknown): MessagingPage<MessagingHistoryPeriod> {
  const r = messagingRecord(input, ['actor', 'query']), actor = captureMessagingActor(r.actor);
  assertHistoryActor(actor);
  const q = messagingRecord(r.query ?? {}, ['after', 'limit']), limit = messagingInteger(q.limit ?? 25, 1, 50);
  const values: (string | number)[] = [actor.scopeId, actor.id];
  if (q.after !== undefined) {
    const id = messagingId(q.after);
    const cursor = database.query<{ left_at: number }>('SELECT left_at FROM messaging_history_periods WHERE id=? AND scope_id=? AND participant_id=?')
      .get(id, actor.scopeId, actor.id);
    if (!cursor) messagingFail('MESSAGING_NOT_FOUND', 404);
    values.push(cursor.left_at, id);
  }
  const rows = database.query<{ id: string }>(`SELECT id FROM messaging_history_periods INDEXED BY messaging_history_page
    WHERE scope_id=? AND participant_id=? ${q.after === undefined ? '' : 'AND (left_at,id)<(?,?)'}
    ORDER BY left_at DESC,id DESC LIMIT ?`).all(...values, limit + 1);
  const items: MessagingHistoryPeriod[] = [], admitted = database.query<Period>(ADMITTED_PERIOD);
  for (const row of rows.slice(0, limit)) {
    const period = admitted.get(row.id, actor.scopeId, actor.id);
    if (period) items.push({ id: period.id, title: period.title, leftAt: period.left_at, from: period.history_from, through: period.history_through });
  }
  return { items, hasMore: rows.length > limit, nextCursor: rows.length > limit ? rows[limit - 1]!.id : null };
}

/** Search only retained content. Ordinary pages replace changed and deleted rows with inert placeholders. */
export function listMessagingHistoryMessages({ database }: DatabaseReadQueryContext, input: unknown): MessagingPage<MessagingHistoryMessage> {
  const r = messagingRecord(input, ['actor', 'periodId', 'query']), actor = captureMessagingActor(r.actor);
  const period = readPeriod(database, actor, messagingId(r.periodId));
  const q = messagingRecord(r.query ?? {}, ['before', 'limit', 'search']), limit = messagingInteger(q.limit ?? 25, 1, 50);
  const through = q.before === undefined ? period.history_through : Math.min(period.history_through, messagingInteger(q.before) - 1);
  const values: (string | number)[] = [period.conversation_id, actor.scopeId, period.history_from, through];
  let join = ' INDEXED BY messaging_public_sequence', search = '';
  if (q.search !== undefined) {
    const expression = messagingSearch(q.search);
    if (!expression) return { items: [], hasMore: false, nextCursor: null };
    join = ' JOIN messaging_public_search ON messaging_public_search.rowid=m.rowid';
    search = ' AND m.deleted=0 AND m.edit_conversation_revision<=? AND messaging_public_search MATCH ?';
    values.push(period.leave_revision, expression);
  }
  const rows = database.query<MessageRow>(`SELECT m.* FROM messaging_messages m${join}
    WHERE m.conversation_id=? AND m.scope_id=? AND m.visibility='conversation' AND m.public_sequence BETWEEN ? AND ?${search}
    ORDER BY m.public_sequence DESC LIMIT ?`).all(...values, limit + 1);
  const items: MessagingHistoryMessage[] = [];
  let bytes = 0;
  for (const row of rows.slice(0, limit)) {
    // Closed visits retain the readable @name without recipient data or interactive metadata.
    const { reactions: _, mentions: _mentions, ...item } = projectMessage(retainedContent(period, row) ? row : { ...row, deleted: 1, edited_at: null, revision: 1 }, false);
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (bytes > 384 * 1024) break;
    items.push(item);
  }
  const hasMore = rows.length > items.length;
  return { items, hasMore, nextCursor: hasMore && items.length ? String(items.at(-1)!.sequence) : null };
}
