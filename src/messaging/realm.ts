/** Fixed private messaging realm. Importing it starts no server, workers, providers or app code. */
import { AuthError } from '../auth/types';
import { defineDatabaseRealm, type DatabaseReadQueryHandler } from '../databases/database-realm';
import { quoteSqlIdentifier } from '../sync/identity';
import { MESSAGING_TABLES } from './realm-schema';
import { messagingCommand } from './realm-errors';
import { messagingFail, messagingHash, messagingId, messagingRecord } from './validation';
import { createMessagingConversation, changeMessagingConversation, markMessagingRead, ownMessagingConversation } from './conversation-commands';
import { changeMessagingContact } from './contact-commands';
import { changeMessagingMessage, reactMessagingMessage, sendMessagingMessage } from './message-commands';
import { listMessagingContacts, listMessagingConversations, listMessagingMessages, listMessagingSupportQueue, readMessagingConversation, readMessagingMessage, readMessagingReceipt, readMessagingTypingMembership, readMessagingAssistantRoute } from './realm-queries';
import { openMessagingSupport, claimMessagingSupport, requestMessagingHuman } from './support-commands';
import { MESSAGING_ATTACHMENT_TABLES } from './attachment-model';
import { allocateMessagingAttachment, acceptMessagingAttachment, retireMessagingAttachment } from './attachment-commands';
import { readMessagingAttachment, pendingMessagingAttachments } from './attachment-queries';
import { withMessagingCommitHints } from './commit-hints';
import { MESSAGING_NOTIFICATION_READ_TABLES, MESSAGING_NOTIFICATION_READ_MIGRATION,
  eligibleMessagingNoticeReads, finishMessagingNoticeReads, pendingMessagingNoticeReads } from './notification-reads';
import { MESSAGING_JOB_TABLES } from './job-model';
import { claimMessagingJob, beginMessagingJobCall, receiveMessagingJobResult, publishMessagingJobResult, reviewMessagingJob, bindMessagingJobDispatch, handoffMessagingJob } from './job-commands';
import { pendingMessagingJobs, readMessagingJobContext } from './job-queries';
import { MESSAGING_REVIEW_TABLES } from './review-model';
import { listMessagingReviews, readMessagingReview } from './review-queries';
import { resolveMessagingReview } from './review-commands';
import { MESSAGING_NOTIFICATION_TABLES } from './notification-model';
import { readMessagingNotification } from './notification-queries';
import { completeMessagingNotification, recoverMessagingNoticeRead, redispatchMessagingNotification } from './notification-commands';
import { openMessagingAssistant } from './assistant-commands';
import { reconcileMessagingGroup } from './group-commands';
import { MESSAGING_READ_SHARING_TABLES, MESSAGING_READ_SHARING_MIGRATION } from './read-sharing-model';
import { setMessagingReadSharing, readMessagingReadSharing, readMessagingReadTime } from './read-sharing';
import { readMatchingGroup } from './matching-group';
import { readMatchingDirect } from './matching-direct';
import { readMessagingRoster } from './mention-roster';
import { listMessagingHistoryMessages, listMessagingHistoryPeriods } from './membership-history';
import { createMessagingVisitor, guardMessagingVisitorRead, readMessagingVisitor, revokeMessagingVisitor, withMessagingVisitorGuards } from './visitor-session';

function query(handler: (context: Parameters<DatabaseReadQueryHandler>[0], input: unknown) => unknown): DatabaseReadQueryHandler {
  return (context, input) => {
    try { guardMessagingVisitorRead(context, input); return { ok: true, value: handler(context, input) } as never; }
    catch (error) { if (error instanceof AuthError && error.code.startsWith('MESSAGING_')) return { ok: false, code: error.code, status: error.status }; throw error; }
  };
}
export const messagingRealm = defineDatabaseRealm({
  name: 'zero-messaging', version: '18', tables: { ...MESSAGING_TABLES, ...MESSAGING_NOTIFICATION_READ_TABLES, ...MESSAGING_READ_SHARING_TABLES, ...MESSAGING_ATTACHMENT_TABLES, ...MESSAGING_JOB_TABLES, ...MESSAGING_REVIEW_TABLES, ...MESSAGING_NOTIFICATION_TABLES,
    messaging_members: { ...MESSAGING_TABLES.messaging_members!, relationship_epoch: 'TEXT', history_generation: 'INTEGER NOT NULL DEFAULT 0', has_voluntary_history: 'INTEGER NOT NULL DEFAULT 0' },
    messaging_messages: { ...MESSAGING_TABLES.messaging_messages!, edit_conversation_revision: 'INTEGER NOT NULL DEFAULT 0', mentions_json: 'TEXT' },
    messaging_history_periods: { id: 'TEXT PRIMARY KEY', scope_id: 'TEXT NOT NULL', participant_id: 'TEXT NOT NULL', member_id: 'TEXT NOT NULL', conversation_id: 'TEXT NOT NULL',
      history_generation: 'INTEGER NOT NULL', history_from: 'INTEGER NOT NULL', history_through: 'INTEGER NOT NULL', title: 'TEXT NOT NULL', left_at: 'INTEGER NOT NULL', leave_revision: 'INTEGER NOT NULL' },
    messaging_visitor_budgets: { id: 'TEXT PRIMARY KEY', scope_id: 'TEXT NOT NULL', entry_id: 'TEXT NOT NULL', visitor_count: 'INTEGER NOT NULL' },
    messaging_sessions: { ...MESSAGING_TABLES.messaging_sessions!, entry_id: 'TEXT', policy_hash: 'TEXT', write_window: 'INTEGER NOT NULL DEFAULT 0', write_count: 'INTEGER NOT NULL DEFAULT 0', message_count: 'INTEGER NOT NULL DEFAULT 0' },
    messaging_attachments: { ...MESSAGING_TABLES.messaging_attachments!, owner_kind: "TEXT NOT NULL DEFAULT 'user'" },
    messaging_conversations: { ...MESSAGING_TABLES.messaging_conversations!, customer_turn_id: 'TEXT', context_revision: 'INTEGER NOT NULL DEFAULT 0', assistant_id: 'TEXT', managed_group_id: 'TEXT', group_policy_hash: 'TEXT', support_entry_id: 'TEXT', visitor_session_id: 'TEXT', relationship_epoch: 'TEXT' },
    messaging_jobs: { ...MESSAGING_TABLES.messaging_jobs!, context_revision: 'INTEGER NOT NULL DEFAULT 0', policy_hash: 'TEXT', dispatch_generation: 'INTEGER NOT NULL DEFAULT 0', assistant_id: 'TEXT' } },
  migrations: [{ version: '001', description: 'Canonical scoped conversations, messages, contacts, private attachments and durable delivery', safety: 'safe', up(database) {
    for (const [table, columns] of Object.entries(MESSAGING_TABLES)) database.run('CREATE TABLE IF NOT EXISTS ' + quoteSqlIdentifier(table) + ' (' + Object.entries(columns).map(([name, definition]) => quoteSqlIdentifier(name) + ' ' + definition).join(',') + ')');
    for (const sql of [
      'CREATE INDEX messaging_conversation_page ON messaging_conversations(scope_id,archived,public_updated_at DESC,id)',
      'CREATE INDEX messaging_member_directory ON messaging_members(scope_id,participant_id,active,conversation_id)',
      'CREATE INDEX messaging_member_conversation ON messaging_members(conversation_id,scope_id,active,joined_at,participant_id)',
      'CREATE UNIQUE INDEX messaging_internal_sequence ON messaging_messages(conversation_id,sequence)',
      'CREATE UNIQUE INDEX messaging_public_sequence ON messaging_messages(conversation_id,public_sequence)',
      'CREATE INDEX messaging_unread_public ON messaging_messages(conversation_id,visibility,public_sequence,deleted,author_id)',
      'CREATE INDEX messaging_unread_staff ON messaging_messages(conversation_id,sequence,deleted,author_id)',
      'CREATE UNIQUE INDEX messaging_reaction_member ON messaging_reactions(message_id,participant_id,emoji)',
      'CREATE INDEX messaging_reaction_count ON messaging_reactions(message_id,emoji,participant_id)',
      'CREATE INDEX messaging_contact_requester ON messaging_contacts(scope_id,requester_id,recipient_id)',
      'CREATE INDEX messaging_contact_recipient ON messaging_contacts(scope_id,recipient_id,requester_id)',
      'CREATE INDEX messaging_block_directory ON messaging_blocks(scope_id,participant_id,target_id)',
      'CREATE INDEX messaging_attachment_expiry ON messaging_attachments(state,expires_at,id)',
      'CREATE INDEX messaging_job_queue ON messaging_jobs(state,created_at,id)',
      'CREATE INDEX messaging_job_conversation ON messaging_jobs(conversation_id,kind,state)',
      'CREATE UNIQUE INDEX messaging_external_customer ON messaging_customers(scope_id,connection_id,external_id)',
      'CREATE INDEX messaging_session_expiry ON messaging_sessions(expires_at,id)',
    ]) database.run(sql);
    for (const [index, clause] of [['messaging_public_search', " AND visibility='conversation'"], ['messaging_staff_search', '']]) {
      database.run(`CREATE VIRTUAL TABLE ${index} USING fts5(text,content='messaging_messages',content_rowid='rowid',tokenize='unicode61 remove_diacritics 2',prefix='2 3')`);
      const eligible = (prefix: string) => ` ${prefix}.deleted=0${clause.replace('visibility', prefix + '.visibility')}`;
      database.run(`CREATE TRIGGER ${index}_insert AFTER INSERT ON messaging_messages WHEN ${eligible('NEW')} BEGIN INSERT INTO ${index}(rowid,text) VALUES(NEW.rowid,NEW.text); END`);
      database.run(`CREATE TRIGGER ${index}_delete AFTER DELETE ON messaging_messages WHEN ${eligible('OLD')} BEGIN INSERT INTO ${index}(${index},rowid,text) VALUES('delete',OLD.rowid,OLD.text); END`);
      database.run(`CREATE TRIGGER ${index}_update_old AFTER UPDATE OF text,deleted,visibility ON messaging_messages WHEN ${eligible('OLD')} BEGIN INSERT INTO ${index}(${index},rowid,text) VALUES('delete',OLD.rowid,OLD.text); END`);
      database.run(`CREATE TRIGGER ${index}_update_new AFTER UPDATE OF text,deleted,visibility ON messaging_messages WHEN ${eligible('NEW')} BEGIN INSERT INTO ${index}(rowid,text) VALUES(NEW.rowid,NEW.text); END`);
    }
  } }, { version: '002', description: 'Bounded typed attachment reservations and expiry recovery', safety: 'safe', up(database) {
    database.run("ALTER TABLE messaging_attachments ADD COLUMN owner_kind TEXT NOT NULL DEFAULT 'user'");
    database.run('CREATE TABLE messaging_attachment_reservations (id TEXT PRIMARY KEY,ids_json TEXT NOT NULL)');
    database.run('CREATE INDEX messaging_attachment_scope_expiry ON messaging_attachments(scope_id,state,expires_at,id)');
  } }, { version: '003', description: 'Fenced assistant turns, private results and immutable invocation/dispatch evidence', safety: 'safe', up(database) {
    database.run('ALTER TABLE messaging_conversations ADD COLUMN customer_turn_id TEXT');
    database.run('ALTER TABLE messaging_conversations ADD COLUMN context_revision INTEGER NOT NULL DEFAULT 0');
    database.run('ALTER TABLE messaging_jobs ADD COLUMN context_revision INTEGER NOT NULL DEFAULT 0');
    database.run('ALTER TABLE messaging_jobs ADD COLUMN policy_hash TEXT');
    database.run('ALTER TABLE messaging_jobs ADD COLUMN dispatch_generation INTEGER NOT NULL DEFAULT 0');
    for (const [table, columns] of Object.entries(MESSAGING_JOB_TABLES)) database.run('CREATE TABLE ' + quoteSqlIdentifier(table) + ' (' + Object.entries(columns).map(([name, definition]) => quoteSqlIdentifier(name) + ' ' + definition).join(',') + ')');
    database.run('CREATE INDEX messaging_pending_job_scope ON messaging_jobs(scope_id,state,id)');
    database.run('CREATE INDEX messaging_attempt_history ON messaging_job_attempts(scope_id,job_id,started_at,id)');
    // No legacy queued model call acquires a new policy silently. Such rows
    // retain null policy_hash and are reconciled to review before invocation.
    database.run('UPDATE messaging_conversations SET context_revision=public_sequence');
    database.run("UPDATE messaging_conversations SET customer_turn_id=(SELECT m.id FROM messaging_messages m JOIN messaging_members p ON p.conversation_id=m.conversation_id AND p.participant_id=m.author_id WHERE m.conversation_id=messaging_conversations.id AND m.public_sequence=messaging_conversations.public_sequence AND m.deleted=0 AND p.role='customer') WHERE kind='support'");
  } }, { version: '004', description: 'Immutable operator resolutions with indexed scoped job-review discovery', safety: 'safe', up(database) {
    for (const [table, columns] of Object.entries(MESSAGING_REVIEW_TABLES)) database.run('CREATE TABLE ' + quoteSqlIdentifier(table) + ' (' + Object.entries(columns).map(([name, definition]) => quoteSqlIdentifier(name) + ' ' + definition).join(',') + ')');
    database.run('CREATE UNIQUE INDEX messaging_job_resolution ON messaging_job_resolutions(job_id)');
    database.run('CREATE INDEX messaging_review_page ON messaging_jobs(scope_id,conversation_id,state,id)');
  } }, { version: '005', description: 'Fixed private notification audiences bound to accepted public messages', safety: 'safe', up(database) {
    database.run('CREATE TABLE messaging_notification_audiences (id TEXT PRIMARY KEY,scope_id TEXT NOT NULL,path TEXT NOT NULL,recipients_json TEXT NOT NULL,created_at INTEGER NOT NULL)');
    // Old experimental jobs without a source audience are not backfilled from
    // current membership and must be reconciled explicitly instead of resent.
  } }, { version: '006', description: 'Named internal assistant identities independent of support conversations', safety: 'safe', up(database) {
    database.run('ALTER TABLE messaging_conversations ADD COLUMN assistant_id TEXT');
    database.run('ALTER TABLE messaging_jobs ADD COLUMN assistant_id TEXT');
    // Existing support jobs retain their exact policy fingerprints and default
    // identity; no unknown historical invocation is given retry permission.
    database.run("UPDATE messaging_conversations SET assistant_id='default' WHERE kind='support'");
    database.run("UPDATE messaging_jobs SET assistant_id='default' WHERE kind='assistant'");
  } }, { version: '007', description: 'Canonical configured groups with current Guardian policy admission', safety: 'safe', up(database) {
    database.run('ALTER TABLE messaging_conversations ADD COLUMN managed_group_id TEXT');
    database.run('ALTER TABLE messaging_conversations ADD COLUMN group_policy_hash TEXT');
    database.run('CREATE UNIQUE INDEX messaging_configured_group ON messaging_conversations(scope_id,managed_group_id)');
  } }, { version: '008', description: 'Indexed oldest-first support discovery with stable timestamp and identity cursors', safety: 'safe', up(database) {
    database.run('CREATE INDEX messaging_support_queue ON messaging_conversations(scope_id,kind,archived,created_at,id)');
    database.run('CREATE INDEX messaging_support_owner_queue ON messaging_conversations(scope_id,kind,archived,owner,created_at,id)');
  } }, { version: '009', description: 'Native public support entries and bounded expiring single-conversation visitor capabilities', safety: 'safe', up(database) {
    database.run('ALTER TABLE messaging_conversations ADD COLUMN support_entry_id TEXT');
    database.run('ALTER TABLE messaging_conversations ADD COLUMN visitor_session_id TEXT');
    database.run('ALTER TABLE messaging_sessions ADD COLUMN entry_id TEXT');
    database.run('ALTER TABLE messaging_sessions ADD COLUMN policy_hash TEXT');
    database.run('ALTER TABLE messaging_sessions ADD COLUMN write_window INTEGER NOT NULL DEFAULT 0');
    database.run('ALTER TABLE messaging_sessions ADD COLUMN write_count INTEGER NOT NULL DEFAULT 0');
    database.run('ALTER TABLE messaging_sessions ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0');
    database.run('CREATE TABLE messaging_visitor_budgets (id TEXT PRIMARY KEY,scope_id TEXT NOT NULL,entry_id TEXT NOT NULL,visitor_count INTEGER NOT NULL)');
    database.run('CREATE INDEX messaging_visitor_conversation ON messaging_sessions(scope_id,conversation_id,customer_id,expires_at)');
    // Earlier experimental session rows are retained but have no entry policy
    // hash. They cannot silently acquire the new public admission capability.
  } }, { version: '010', description: 'Indexed authenticated inbox routing without changing retained messages, identities or receipts', safety: 'safe', up(database) {
    database.run("CREATE INDEX messaging_support_inbox_queue ON messaging_conversations(scope_id,support_entry_id,created_at,id) WHERE kind='support' AND archived=0 AND visitor_session_id IS NULL");
    database.run("CREATE INDEX messaging_support_inbox_owner_queue ON messaging_conversations(scope_id,support_entry_id,owner,created_at,id) WHERE kind='support' AND archived=0 AND visitor_session_id IS NULL");
  } }, { version: '011', description: 'Per-admission history boundaries for application-managed memberships', safety: 'safe', up(database) {
    database.run('ALTER TABLE messaging_members ADD COLUMN relationship_epoch TEXT');
    database.run('ALTER TABLE messaging_conversations ADD COLUMN relationship_epoch TEXT');
  } }, { version: '012', description: 'Canonical ordinary group rosters and indexed exact group reuse', safety: 'safe', up(database) {
    // Retained groups used join order. Preserve their identities, grants, titles, revisions and history.
    database.run(`UPDATE messaging_conversations SET members_json=(
      SELECT json_group_array(value ORDER BY value COLLATE BINARY) FROM json_each(messaging_conversations.members_json)
    ) WHERE kind='group' AND managed_group_id IS NULL`);
    database.run(`CREATE INDEX messaging_group_roster ON messaging_conversations(scope_id,members_json,created_at,id)
      WHERE kind='group' AND archived=0 AND managed_group_id IS NULL`);
  } }, { version: '013', description: 'Retain bounded ordinary group membership periods after voluntary departures', safety: 'safe', up(database) {
    // Previously inactive rows have no reliable exit reason or upper bound. Never infer a grant.
    database.run('ALTER TABLE messaging_members ADD COLUMN history_generation INTEGER NOT NULL DEFAULT 0');
    database.run('ALTER TABLE messaging_members ADD COLUMN has_voluntary_history INTEGER NOT NULL DEFAULT 0');
    database.run('ALTER TABLE messaging_messages ADD COLUMN edit_conversation_revision INTEGER NOT NULL DEFAULT 0');
    database.run(`CREATE TABLE messaging_history_periods (
      id TEXT PRIMARY KEY, scope_id TEXT NOT NULL, participant_id TEXT NOT NULL, member_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      history_generation INTEGER NOT NULL, history_from INTEGER NOT NULL, history_through INTEGER NOT NULL, title TEXT NOT NULL,
      left_at INTEGER NOT NULL, leave_revision INTEGER NOT NULL)`);
    database.run('CREATE INDEX messaging_history_page ON messaging_history_periods(scope_id,participant_id,left_at DESC,id DESC)');
  } }, MESSAGING_READ_SHARING_MIGRATION, { version: '015', description: 'Explicit participant mentions on new messages only', safety: 'safe', up(database) {
    // Existing @text is never a selection or permission to deliver a mention.
    database.run('ALTER TABLE messaging_messages ADD COLUMN mentions_json TEXT');
  } }, { version: '016', description: 'Index current direct conversations by pair, admission and activity', safety: 'safe', up(database) {
    // Both original participant orders remain valid. No change to history, ownership or receipts.
    database.run(`CREATE INDEX messaging_direct_pair ON messaging_conversations(scope_id,members_json,relationship_epoch,public_updated_at DESC,id)
      WHERE kind='direct' AND archived=0 AND managed_group_id IS NULL`);
  } }, { version: '017', description: 'Index public attachment, link and email candidates in each visible timeline', safety: 'safe', up(database) {
    // Freeze the predicates in the migration. Staff cursors count notes but the indexes never include them.
    for (const sequence of ['public_sequence', 'sequence']) {
      for (const [kind, filter] of Object.entries({
        attachments: "attachment_ids!='[]'",
        links: "(instr(lower(text),'http://')>0 OR instr(lower(text),'https://')>0 OR instr(lower(text),'www.')>0)",
        emails: "instr(text,'@')>0",
      })) {
        database.run(`CREATE INDEX messaging_shared_${kind}_${sequence} ON messaging_messages(conversation_id,scope_id,${sequence})
          WHERE visibility='conversation' AND deleted=0 AND ${filter}`);
      }
    }
  } }, MESSAGING_NOTIFICATION_READ_MIGRATION],
  commands: withMessagingCommitHints(withMessagingVisitorGuards({
    'messaging.visitor.create': createMessagingVisitor, 'messaging.visitor.revoke': revokeMessagingVisitor,
    'messaging.owner.bind': (context, input) => messagingCommand(context, () => {
      const ownerId = messagingId(messagingRecord(input, ['ownerId']).ownerId), prior = context.db.get('_messaging_owner', 'application');
      if (prior && prior.owner_id !== ownerId) messagingFail('MESSAGING_OWNER_INVALID');
      if (!prior) context.db.createStrict('_messaging_owner', { id: 'application', owner_id: ownerId }); return { bound: true };
    }),
    'messaging.conversation.create': createMessagingConversation, 'messaging.conversation.change': changeMessagingConversation,
    'messaging.assistant.open': openMessagingAssistant,
    'messaging.group.reconcile': reconcileMessagingGroup,
    'messaging.conversation.set-read-sharing': setMessagingReadSharing,
    'messaging.conversation.read': markMessagingRead, 'messaging.conversation.owner': ownMessagingConversation,
    'messaging.contact': changeMessagingContact, 'messaging.message.send': sendMessagingMessage,
    'messaging.support.open': openMessagingSupport, 'messaging.support.claim': claimMessagingSupport,
    'messaging.support.request-human': requestMessagingHuman,
    'messaging.message.change': changeMessagingMessage, 'messaging.message.react': reactMessagingMessage,
    'messaging.attachment.allocate': allocateMessagingAttachment, 'messaging.attachment.accept': acceptMessagingAttachment, 'messaging.attachment.retire': retireMessagingAttachment,
    'messaging.job.claim': claimMessagingJob, 'messaging.job.call': beginMessagingJobCall, 'messaging.job.receive': receiveMessagingJobResult,
    'messaging.job.publish': publishMessagingJobResult, 'messaging.job.review': reviewMessagingJob, 'messaging.job.dispatch': bindMessagingJobDispatch,
    'messaging.job.handoff': handoffMessagingJob,
    'messaging.review.resolve': resolveMessagingReview,
    'messaging.notification.read-complete': finishMessagingNoticeReads, 'messaging.notification.read-recover': recoverMessagingNoticeRead,
    'messaging.notification.complete': completeMessagingNotification, 'messaging.notification.redispatch': redispatchMessagingNotification,
  })),
  // Session resolution is a closed server transport query, never general Sync.
  queries: { 'messaging.notification.read-pending': query(pendingMessagingNoticeReads),
    'messaging.notification.read-eligible': query(eligibleMessagingNoticeReads),
    'messaging.visitor.session': query(readMessagingVisitor), 'messaging.assistant.route': query(readMessagingAssistantRoute),
    'messaging.group.match': query(readMatchingGroup),
    'messaging.direct.match': query(readMatchingDirect),
    'messaging.history.periods': query(listMessagingHistoryPeriods), 'messaging.history.messages': query(listMessagingHistoryMessages),
    'messaging.conversation.read-sharing': query(readMessagingReadSharing),
    'messaging.conversation.read-time': query(readMessagingReadTime),
    'messaging.conversation.roster': query(readMessagingRoster),
    'messaging.conversation': query(readMessagingConversation), 'messaging.conversations': query(listMessagingConversations), 'messaging.message': query(readMessagingMessage), 'messaging.messages': query(listMessagingMessages), 'messaging.contacts': query(listMessagingContacts), 'messaging.support.queue': query(listMessagingSupportQueue), 'messaging.receipt': query(readMessagingReceipt), 'messaging.typing': query(readMessagingTypingMembership),
    'messaging.attachment': query(readMessagingAttachment), 'messaging.attachments.pending': query(pendingMessagingAttachments),
    'messaging.jobs.pending': query(pendingMessagingJobs), 'messaging.job.context': query(readMessagingJobContext),
    'messaging.reviews': query(listMessagingReviews), 'messaging.review': query(readMessagingReview), 'messaging.notification.context': query(readMessagingNotification) },
});

/**
 * Only for user operations with their own durable messagingIntent receipt.
 * Fabric rejects a transport key from another realm fingerprint. After an
 * upgrade, let the current actor reauthorize and reconcile the same intent.
 */
export function messagingIntentTransportKey(kind: 'messaging' | 'visitor', identity: readonly unknown[]): string {
  return kind + ':' + messagingHash([messagingRealm.fingerprint, ...identity]);
}
