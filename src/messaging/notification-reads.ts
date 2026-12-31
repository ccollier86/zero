/** Private cursor outbox. Only acknowledged membership ranges enter this queue.
 * The cursor and enqueue share a private transaction. SYSTEM reads and writes
 * never run inside that transaction. */
import { AuthError } from '../auth/types';
import type { DatabaseReadQueryConnection, DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { Migration } from '../migrations/migrator';
import { quoteSqlIdentifier } from '../sync/identity';
import type { Row, TableSchema } from '../sync/types';
import { jobScope, type MessagingJobRow } from './job-model';
import { mentionMembership, type MessagingNotificationAudience } from './notification-model';
import { notificationAudience } from './notification-queries';
import { messagingNotificationPath } from './notification-link';
import { messagingCommand } from './realm-errors';
import { readMessagingMembership } from './realm-queries';
import { blockKey, captureMessagingActor, memberKey, staffTimeline, type ConversationRow, type MemberRow, type MessageRow } from './realm-model';
import { messagingArray, messagingHash, messagingId, messagingInteger, messagingRecord } from './validation';

const QUEUE = 'messaging_notification_reads';
export const MESSAGING_NOTIFICATION_READ_TABLES: Record<string, TableSchema> = {
  [QUEUE]: {
    id: 'TEXT PRIMARY KEY', scope_id: 'TEXT NOT NULL', conversation_id: 'TEXT NOT NULL', participant_id: 'TEXT NOT NULL',
    membership: 'TEXT NOT NULL', from_sequence: 'INTEGER NOT NULL', through_sequence: 'INTEGER NOT NULL', queued_at: 'INTEGER NOT NULL',
  },
};
export const MESSAGING_NOTIFICATION_READ_MIGRATION: Migration = {
  version: '018', description: 'Recoverable native notification acknowledgements for explicit chat reads', safety: 'safe',
  up(database) {
    const fields = Object.entries(MESSAGING_NOTIFICATION_READ_TABLES[QUEUE]!).map(([key, definition]) => quoteSqlIdentifier(key) + ' ' + definition);
    database.run('CREATE TABLE messaging_notification_reads (' + fields.join(',') + ')');
    database.run('CREATE INDEX messaging_notice_read_work ON messaging_notification_reads(scope_id,queued_at,id)');
  },
};

type Pending = Row & { id: string; scope_id: string; conversation_id: string; participant_id: string; membership: string;
  from_sequence: number; through_sequence: number; queued_at: number };
const grant = (member: MemberRow) => messagingHash([mentionMembership(member), member.role, member.history_from]);

function enqueue({ db }: DatabaseWriteCommandContext, member: MemberRow, from: number, through: number, late?: string) {
  if (member.kind !== 'user' || !member.active || from > through) return;
  const membership = grant(member);
  let id = messagingHash([member.scope_id, membership, late ?? null]);
  const pending = db.get(QUEUE, id) as Pending | null;
  if (pending) {
    if (through <= pending.through_sequence) return;
    if (from === pending.through_sequence + 1) {
      db.update(QUEUE, id, { through_sequence: through });
      return;
    }
    // A disabled interval must never be absorbed into a later covered range.
    id = messagingHash([member.scope_id, membership, from, through]);
  }
  db.createStrict(QUEUE, { id, scope_id: member.scope_id, conversation_id: member.conversation_id, participant_id: member.participant_id,
    membership, from_sequence: from, through_sequence: through, queued_at: Date.now() });
}

/** Called only inside a fresh mark-read intent. Old cursor values never generate synthetic catch-up work. */
export function queueMessagingNoticeRead(context: DatabaseWriteCommandContext, conversation: ConversationRow, member: MemberRow, through: number): void {
  if (conversation.scope_id !== member.scope_id || conversation.id !== member.conversation_id || through <= member.read_sequence) return;
  enqueue(context, member, Math.max(member.read_sequence + 1, member.history_from), through);
}

/** A cursor may commit after publication admission but before SYSTEM publication.
 * Completion serializes with that cursor. Revisit only this exact message for
 * already-covered candidates, including mentions inside the delivery grace. */
export function queueLateMessagingNoticeRead(context: DatabaseWriteCommandContext, job: MessagingJobRow, recovery = false): void {
  const { db } = context;
  const audience = db.get('messaging_notification_audiences', job.id) as MessagingNotificationAudience | null;
  const message = db.get('messaging_messages', job.message_id) as MessageRow | null;
  if (audience?.scope_id !== job.scope_id || !message || message.scope_id !== job.scope_id ||
    message.conversation_id !== job.conversation_id || message.visibility !== 'conversation' || message.deleted) return;
  for (const recipient of notificationAudience(audience).recipients) {
    const member = db.get('messaging_members', memberKey(job.conversation_id, recipient.id)) as MemberRow | null;
    const sequence = recipient.staff ? message.sequence : message.public_sequence;
    if (!member || member.scope_id !== job.scope_id || member.conversation_id !== job.conversation_id || member.participant_id !== recipient.id
      || recipient.staff !== (member.role === 'staff') || !sequence || sequence > member.read_sequence || sequence < member.history_from) continue;
    enqueue(context, member, sequence, sequence, recovery ? job.id + ':recovery:' + job.dispatch_generation : job.id);
  }
}

interface Target {
  readonly messageId: string;
  readonly audience: readonly string[];
  readonly mentioned: boolean;
  readonly individual: boolean;
  readonly path: string;
  readonly authorId: string;
  readonly senderId?: string;
}
export interface NoticeReadPage extends NoticeReadBatch {
  readonly queueId: string;
  readonly from: number;
  readonly through: number;
}
export interface NoticeReadBatch {
  readonly notificationId?: string;
  readonly userId: string;
  readonly conversationId: string;
  readonly targets: Target[];
  readonly access?: {
    readonly conversationKind: string;
    readonly staff: boolean;
    readonly managedGroupId: string | null;
    readonly relationshipEpoch: string | null;
    readonly relationshipEpochs: Readonly<Record<string, string>>;
    readonly supportEntryId: string | null;
    readonly inboxId: string | null;
    readonly internalAssistantId: string | null;
  };
}

// Bound the private response even for 100 recipients with maximum-length IDs.
export const NOTICE_READ_BATCH_SIZE = 12;
const PAGE = NOTICE_READ_BATCH_SIZE;
type SourceMessage = Pick<MessageRow, 'id' | 'author_id' | 'author_kind'>;

/** Select by queue head, then by indexed public/staff sequence and the exact
 * send-time job key. Never scan notification history or return message content. */
export function pendingMessagingNoticeReads({ database }: DatabaseReadQueryContext, input: unknown): NoticeReadPage | null {
  const scopeId = jobScope(messagingRecord(input, ['scopeId']).scopeId);
  const pending = database.query<Pending>('SELECT * FROM messaging_notification_reads WHERE scope_id=? ORDER BY queued_at,id LIMIT 1').get(scopeId);
  if (!pending) return null;
  const { conversation_id: conversationId, participant_id: userId, from_sequence: from } = pending;
  const base = { queueId: pending.id, from, through: pending.through_sequence, userId, conversationId, targets: [] };
  const member = database.query<MemberRow>('SELECT * FROM messaging_members WHERE scope_id=? AND id=?').get(scopeId, memberKey(conversationId, userId));
  const conversation = database.query<ConversationRow>('SELECT * FROM messaging_conversations WHERE scope_id=? AND id=?').get(scopeId, conversationId);
  if (!member || !conversation || member.active !== 1 || member.kind !== 'user' || member.conversation_id !== conversationId
    || member.participant_id !== userId || grant(member) !== pending.membership || member.read_sequence < pending.through_sequence
    || member.history_from > from || conversation.archived) return base;
  const staff = staffTimeline(conversation, member);
  const sequence = staff ? 'sequence' : 'public_sequence';
  const through = Math.min(pending.through_sequence, from + PAGE - 1);
  const rows = database.query<SourceMessage>(
    `SELECT id,author_id,author_kind FROM messaging_messages WHERE conversation_id=? AND scope_id=? AND ${sequence} BETWEEN ? AND ?
      AND visibility='conversation' AND deleted=0 ORDER BY ${sequence} LIMIT ${PAGE}`
  ).all(conversationId, scopeId, from, through);
  return { ...base, through, ...readTargets(database, conversation, member, rows) };
}

/** Launch reconciliation starts from exact, targeted notice IDs. The metadata
 * is only a bounded lookup hint. A current grant and covered sequence are
 * necessary before returning the expected native effect to the receiver. */
export function eligibleMessagingNoticeReads({ database }: DatabaseReadQueryContext, input: unknown): NoticeReadBatch[] {
  const r = messagingRecord(input, ['actor', 'candidates']), actor = captureMessagingActor(r.actor);
  if (actor.kind !== 'user') return [];
  const result: NoticeReadBatch[] = [];
  for (const candidate of messagingArray(r.candidates, PAGE)) {
    const data = messagingRecord(candidate, ['notificationId', 'conversationId', 'messageId']);
    const notificationId = messagingId(data.notificationId), id = messagingId(data.conversationId), messageId = messagingId(data.messageId);
    let admitted;
    try { admitted = readMessagingMembership(database, actor, id); }
    catch (error) {
      if (error instanceof AuthError && [403, 404].includes(error.status)) continue;
      throw error;
    }
    const { conversation, member } = admitted;
    if (conversation.archived || member.conversation_id !== id) continue;
    const sequence = staffTimeline(conversation, member) ? 'sequence' : 'public_sequence';
    const row = database.query<SourceMessage>(
      `SELECT id,author_id,author_kind FROM messaging_messages WHERE id=? AND conversation_id=? AND scope_id=? AND ${sequence} BETWEEN ? AND ?
        AND visibility='conversation' AND deleted=0`
    ).get(messageId, id, actor.scopeId, member.history_from, member.read_sequence);
    if (row) result.push({ ...readTargets(database, conversation, member, [row]), notificationId });
  }
  return result;
}

function readTargets(database: DatabaseReadQueryConnection, conversation: ConversationRow, member: MemberRow, rows: SourceMessage[]): NoticeReadBatch {
  const { id: conversationId, scope_id: scopeId } = conversation, userId = member.participant_id, staff = staffTimeline(conversation, member);
  const targets: Target[] = [];
  for (const row of rows) {
    if (row.author_kind === 'user' && (row.author_id === userId || database.query('SELECT id FROM messaging_blocks WHERE id IN (?,?) LIMIT 1')
      .get(blockKey(scopeId, row.author_id, userId), blockKey(scopeId, userId, row.author_id)))) continue;
    const jobId = messagingHash([row.id, 'notification']);
    const source = database.query<MessagingNotificationAudience>(
      `SELECT a.* FROM messaging_notification_audiences a JOIN messaging_jobs j ON j.id=a.id AND j.scope_id=a.scope_id
       WHERE a.id=? AND a.scope_id=? AND j.conversation_id=? AND j.message_id=? AND j.kind='notification'`
    ).get(jobId, scopeId, conversationId, row.id);
    if (!source || source.created_at < member.joined_at) continue;
    const { senderId, recipients } = notificationAudience(source);
    const self = recipients.find(item => item.id === userId);
    if (!self || self.staff !== staff || self.mentionMembership && self.mentionMembership !== mentionMembership(member)
      || senderId && (row.author_kind !== 'user' || row.author_id !== senderId)) continue;
    const individual = recipients.some(item => !!item.mentionMembership);
    targets.push({ messageId: row.id, audience: individual ? [userId] : recipients.map(item => item.id), mentioned: !!self.mentionMembership,
      individual, path: messagingNotificationPath(source.path), authorId: row.author_id, ...(senderId ? { senderId } : {}) });
  }
  return { conversationId, userId, targets, access: { conversationKind: conversation.kind, staff, managedGroupId: conversation.managed_group_id ?? null,
    relationshipEpoch: conversation.relationship_epoch ?? null, relationshipEpochs: member.relationship_epoch ? { [userId]: member.relationship_epoch } : {},
    inboxId: conversation.kind === 'support' && !conversation.visitor_session_id ? conversation.support_entry_id ?? null : null,
    supportEntryId: conversation.visitor_session_id ? conversation.support_entry_id ?? null : null,
    internalAssistantId: conversation.kind === 'assistant' ? conversation.assistant_id ?? null : null } };
}

/** A stale retry can only retire the exact prefix it processed. A newer
 * high-water mark on the same row survives concurrent completion. */
export function finishMessagingNoticeReads(context: DatabaseWriteCommandContext, input: unknown) {
  return messagingCommand(context, () => {
    const r = messagingRecord(input, ['scopeId', 'queueId', 'from', 'through']);
    const id = messagingId(r.queueId), scopeId = jobScope(r.scopeId), from = messagingInteger(r.from), through = messagingInteger(r.through, from);
    const pending = context.db.get(QUEUE, id) as Pending | null;
    if (pending?.scope_id === scopeId && pending.from_sequence === from && through <= pending.through_sequence) {
      if (through === pending.through_sequence) context.db.delete(QUEUE, id);
      else context.db.update(QUEUE, id, { from_sequence: through + 1, queued_at: Date.now() });
    }
    return { ok: true };
  });
}
