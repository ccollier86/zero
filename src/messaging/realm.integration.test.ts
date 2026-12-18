/** Synthetic file/WAL actors, not HTTP or Guardian qualification. Real current-authority transport is a separate gate. */
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseCoordinator } from '../databases/database-coordinator';
import { createAsyncDatabaseClient } from '../databases/database-client';
import { createSubprocessDatabaseExecutorFactory } from '../databases/subprocess-database-executor-factory';
import type { AsyncDatabaseOperationExecutor, DatabaseSerializableValue } from '../databases/database-operations';
import { messagingIntentTransportKey, messagingRealm } from './realm';
import { messagingHash } from './validation';
import { MESSAGING_ACTOR_FLAG } from './actor-bootstrap';
import { readMessagingActorRejection } from './realm-errors';
import { Database } from 'bun:sqlite';
import { resolveDatabaseFile } from '../databases/database-file';
import { legacyMessagingRealm } from './test-support/legacy-realm';
import { prePortalMessagingRealm } from './test-support/pre-portal-realm';
import { preInboxMessagingRealm } from './test-support/pre-inbox-realm';
import { ACTIVE_GROUP_MEMBERS_SQL, MATCHING_GROUP_SQL } from './matching-group';
import { MATCHING_DIRECT_SQL } from './matching-direct';
import { inboxSummaryFrom } from './inbox-queries';
import { SHARED_MESSAGE_FILTERS } from './realm-queries';

async function fixture(legacy: boolean | '9' | '15' = false) {
  const root = await mkdtemp(join(tmpdir(), 'zero-messaging-realm-'));
  let owner!: DatabaseCoordinator, lease!: Awaited<ReturnType<DatabaseCoordinator['acquire']>>;
  const open = async () => {
    const [realm, entry] = legacy === '15' ? [preInboxMessagingRealm, './test-support/pre-inbox-actor-entry.ts'] as const
      : legacy === '9' ? [prePortalMessagingRealm, './test-support/pre-portal-actor-entry.ts'] as const
      : legacy ? [legacyMessagingRealm, './test-support/legacy-actor-entry.ts'] as const : [messagingRealm, './actor-entry.ts'] as const;
    owner = new DatabaseCoordinator({ rootDirectory: root, realm, sqlite: { synchronous: 'FULL' }, maxDatabases: 1, readers: true, sweepIntervalMs: false,
      createExecutor: createSubprocessDatabaseExecutorFactory({ launch: { kind: 'source', entrypoint: new URL(entry, import.meta.url) }, actorFlag: MESSAGING_ACTOR_FLAG, env: {} }) });
    owner.start(); lease = await owner.acquire('messaging:content'); return createAsyncDatabaseClient({ executor: lease as AsyncDatabaseOperationExecutor });
  };
  let data = await open();
  return {
    async command(name: string, input: unknown, transportId: string = crypto.randomUUID()): Promise<any> {
      try { const result = await data.command(name, input as DatabaseSerializableValue, { idempotencyKey: transportId }); return (result.value as any).output; }
      catch (error) { const domain = readMessagingActorRejection(error); if (!domain) throw error; return { ok: false, code: domain.code, status: domain.status }; }
    },
    async query(name: string, input: unknown): Promise<any> { return (await data.query(name, input as DatabaseSerializableValue, { consistency: { mode: 'strong' } })).value; },
    async restart() { lease.release(); await owner.close(); legacy = false; data = await open(); },
    /** Synthetic offline clock/quota fault injection only, never an application migration or a public escape hatch. */
    async fault(run: (db: Database) => void) { lease.release(); await owner.close(); const database = new Database(resolveDatabaseFile(root, 'messaging:content').path); try { run(database); } finally { database.close(); } data = await open(); },
    async close() { lease.release(); await owner.close(); await rm(root, { recursive: true, force: true }); },
  };
}
const alice = { scopeId: 'application', id: 'user-alice', kind: 'user', staff: false };
const bob = { ...alice, id: 'user-bob' }, carol = { ...alice, id: 'user-carol' };
const staff = { ...alice, id: 'staff-one', staff: true }, customer = { ...alice, id: 'external-one', kind: 'external' };
const create = (actor = alice, contactsOnly = false) => ({ actor, id: 'conversation-one', requestId: 'create-one', kind: 'group', title: 'Synthetic discussion', userIds: [bob.id], contactsOnly, maxParticipants: 100 });
const send = (n: number, actor = alice) => ({ actor, conversationId: 'conversation-one', id: 'message-' + n, requestId: 'send-' + n, text: 'Synthetic message ' + n, maxMessageLength: 20000 });

test('inbox filters precede keyset pagination and compact unread counts saturate on indexed file-backed reads', async () => {
  const f = await fixture(), ids = Array.from({ length: 132 }, (_, i) => 'room-' + i);
  const inbox = (query: object) => f.query('messaging.conversations', { actor: bob, query });
  const summary = (actor = bob, summaryIds: string[] = []) => f.query('messaging.conversations', { actor, summaryIds });
  try {
    // All groups are older than a full page of direct chats. All unread chats precede 30 newer, empty chats.
    for (const [i, id] of ids.entries()) {
      const kind = i < 2 ? 'group' : 'direct';
      expect((await f.command('messaging.conversation.create', { ...create(), id, requestId: id, kind })).ok).toBe(true);
      if (i < 102) expect((await f.command('messaging.message.send', { ...send(i), conversationId: id })).ok).toBe(true);
    }
    await f.fault(db => {
      // Make timestamp ties deterministic for both keyset pages, independent of wall-clock granularity.
      db.run("UPDATE messaging_conversations SET public_updated_at=CAST(substr(id,6) AS INTEGER)/2");
      const { count, values } = inboxSummaryFrom({ ...bob, kind: 'user' });
      const plan = db.query<{ detail: string }, (string | number)[]>('EXPLAIN QUERY PLAN ' + count).all(...values)
        .map(row => row.detail).join(' ');
      expect(plan).toContain('INDEX messaging_member_directory');
      expect(plan).toContain('COVERING INDEX messaging_unread_public');
      expect(plan).toContain('COVERING INDEX messaging_unread_staff');
      expect(plan).not.toMatch(/SCAN (?:m|c|msg)\b|TEMP B-TREE/);
    });
    expect((await inbox({ limit: 25 })).value.items.every((row: any) => row.unreadCount === 0)).toBe(true);
    const groups = (await inbox({ filter: 'groups', limit: 1 })).value;
    expect(groups.items.map((row: any) => row.id)).toEqual(['room-0']);
    const after = groups.nextCursor;
    expect((await inbox({ filter: 'groups', after })).value.items.map((row: any) => row.id)).toEqual(['room-1']);
    for (const query of [{ after }, { after, filter: 'unread' }, { after, filter: 'groups', archived: true }]) {
      expect((await inbox(query)).code).toBe('MESSAGING_INPUT_INVALID');
    }
    expect((await inbox({ filter: 'unread', limit: 1 })).value.items[0].id).toBe('room-100');
    const requested = ['room-0', 'room-131', 'absent', 'room-100'];
    const page = (await summary(bob, requested)).value;
    expect(page.unreadCount).toBe(100);
    expect(page.heads.map((row: any) => [row.id, row.unread])).toEqual([['room-0', true], ['room-131', false], ['room-100', true]]);
    expect((await summary(alice)).value.unreadCount).toBe(0);
    expect((await summary(carol, requested)).value).toEqual({ unreadCount: 0, heads: [] });
    expect((await summary({ ...bob, scopeId: 'tenant:other' }, requested)).value).toEqual({ unreadCount: 0, heads: [] });
    expect((await summary(customer, requested)).code).toBe('MESSAGING_FORBIDDEN');
    for (const invalid of [ids.slice(0, 9), ['a', 'a'], ['invalid id']]) {
      expect((await summary(bob, invalid)).code).toBe('MESSAGING_INPUT_INVALID');
    }
    for (const id of ids.slice(0, 3)) {
      expect((await f.command('messaging.conversation.read', { actor: bob, id, throughSequence: 1, requestId: 'read-' + id })).ok).toBe(true);
    }
    expect((await summary()).value.unreadCount).toBe(99);
  } finally { await f.close(); }
}, 60000);

test('private staff notes never affect signed-in customer shortcuts or unread filtering', async () => {
  const f = await fixture(), id = 'conversation-one';
  const summary = (actor: typeof alice) => f.query('messaging.conversations', { actor, summaryIds: [id] });
  try {
    expect((await f.command('messaging.support.open', { actor: alice, id, requestId: 'open', title: 'Question', owner: 'triage', channelId: null })).ok).toBe(true);
    expect((await f.command('messaging.support.claim', { actor: staff, id, requestId: 'claim', expectedEpoch: 1, maxParticipants: 100 })).ok).toBe(true);
    const before = (await summary(alice)).value;
    expect(before).toEqual({ unreadCount: 0, heads: [{ id, kind: 'support', title: 'Question', unread: false }] });
    expect((await f.command('messaging.message.send', { ...send(1, staff), visibility: 'staff', text: 'Private note' })).ok).toBe(true);
    expect((await summary(alice)).value).toEqual(before);
    expect((await f.query('messaging.conversations', { actor: alice, query: { filter: 'unread' } })).value.items).toEqual([]);
    expect((await f.command('messaging.message.send', send(2))).ok).toBe(true);
    expect((await summary(staff)).value.unreadCount).toBe(1);
    expect((await summary({ ...staff, staff: false })).value).toEqual({ unreadCount: 0, heads: [] });
    expect((await summary(alice)).value).toEqual(before);
  } finally { await f.close(); }
}, 30000);

test('populated v15 preserves ordinary direct receipts, indexes both creation orders and finds retained shared messages', async () => {
  const f = await fixture('15'), command = 'messaging.conversation.create';
  const original = { ...create(), kind: 'direct' };
  const identity = [alice.scopeId, alice.kind, alice.id, original.requestId, command, original];
  const oldKey = 'messaging:' + messagingHash([preInboxMessagingRealm.fingerprint, ...identity]);
  const shortcut = { ...original, id: 'new-direct', requestId: 'open-direct', reuseMatchingDirect: true };
  try {
    expect((await f.command(command, original, oldKey)).value.id).toBe(original.id);
    const receipt = (await f.query('messaging.receipt', { actor: alice, requestId: original.requestId })).value;
    for (const id of ['earlier', 'alternate']) {
      expect((await f.command(command, { ...original, actor: bob, userIds: [alice.id], id, requestId: id })).value.id).toBe(id);
    }
    const message = { ...send(1), text: 'See HTTPS://example.test or contact team@example.test' };
    expect((await f.command('messaging.message.send', message)).ok).toBe(true);
    await f.fault(db => {
      expect(db.query("SELECT name FROM sqlite_schema WHERE name='messaging_direct_pair'").get()).toBeNull();
      db.run("UPDATE messaging_conversations SET public_updated_at=CASE id WHEN 'earlier' THEN 1 ELSE 2 END");
    });
    await f.restart();
    expect((await f.command(command, original, messagingIntentTransportKey('messaging', identity))).value.id).toBe(original.id);
    expect((await f.query('messaging.receipt', { actor: alice, requestId: original.requestId })).value).toEqual(receipt);
    expect((await f.command(command, { ...original, reuseMatchingDirect: true })).code).toBe('MESSAGING_INTENT_CONFLICT');
    expect((await f.command(command, shortcut)).value.id).toBe('alternate');
    await f.fault(db => {
      expect(db.query('SELECT count(*) AS n FROM messaging_conversations').get()).toEqual({ n: 3 });
      expect(db.query('SELECT members_json FROM messaging_conversations WHERE id=?').get('alternate'))
        .toEqual({ members_json: JSON.stringify([bob.id, alice.id]) });
      const plan = db.query<{ detail: string }, [string, string, null]>('EXPLAIN QUERY PLAN ' + MATCHING_DIRECT_SQL)
        .all(alice.scopeId, JSON.stringify([alice.id, bob.id]), null).map(row => row.detail).join(' ');
      expect(plan).toContain('INDEX messaging_direct_pair');
      expect(plan).toContain('relationship_epoch=?');
      expect(plan).not.toMatch(/SCAN|TEMP B-TREE/);
      for (const [kind, filter] of Object.entries(SHARED_MESSAGE_FILTERS)) for (const sequence of ['public_sequence', 'sequence']) {
        const index = `messaging_shared_${kind}_${sequence}`;
        const query = `SELECT m.* FROM messaging_messages m INDEXED BY ${index}
          WHERE m.conversation_id=? AND m.scope_id=? AND m.${sequence}>=? AND m.${sequence}<?
          AND m.visibility='conversation' AND m.deleted=0 AND ${filter} ORDER BY m.${sequence} DESC LIMIT 26`;
        const pagePlan = db.query<{ detail: string }, [string, string, number, number]>('EXPLAIN QUERY PLAN ' + query)
          .all(original.id, alice.scopeId, 1, 51).map(row => row.detail).join(' ');
        expect(pagePlan).toContain('INDEX ' + index);
        expect(pagePlan).toContain(sequence + '>?');
        expect(pagePlan).not.toMatch(/SCAN|TEMP B-TREE/);
      }
      db.run("UPDATE messaging_conversations SET public_updated_at=3 WHERE id='conversation-one'");
    });
    // New requests follow current activity. A retry remains bound to the original thread.
    expect((await f.command(command, { ...shortcut, requestId: 'latest' })).value.id).toBe(original.id);
    expect((await f.command(command, shortcut)).value.id).toBe('alternate');
    for (const shared of ['emails', 'links', 'attachments']) {
      const page = await f.query('messaging.messages', { actor: bob, conversationId: original.id, query: { shared } });
      expect(page.value.items.map((row: any) => row.id)).toEqual(shared === 'attachments' ? [] : [message.id]);
    }
    expect((await f.command(command, { ...shortcut, actor: { ...alice, scopeId: 'tenant:other' } })).value.id).toBe(shortcut.id);
    expect((await f.command(command, { ...shortcut, contactsOnly: true })).code).toBe('MESSAGING_CONTACT_REQUIRED');
    await f.fault(db => db.query('UPDATE messaging_members SET active=0 WHERE conversation_id=? AND participant_id=?').run(original.id, bob.id));
    expect((await f.command(command, { ...shortcut, requestId: 'no-active-peer' })).code).toBe('MESSAGING_FORBIDDEN');
  } finally { await f.close(); }
}, 30000);

test('retained unordered ordinary groups become indexed by exact scope and roster without rewriting receipts or member grants', async () => {
  const f = await fixture('9');
  const members = [carol.id, alice.id, bob.id], sorted = JSON.stringify([...members].sort());
  const shortcut = { ...create(), id: 'new-group', requestId: 'shortcut', userIds: [carol.id, bob.id], reuseMatchingGroup: true };
  try {
    for (const id of ['retained-z', 'retained-b', 'retained-a']) {
      const result = await f.command('messaging.conversation.create', { ...create(carol), id, title: id, requestId: id, userIds: [alice.id, bob.id] });
      expect(result.value.id).toBe(id);
    }
    const receipt = (await f.query('messaging.receipt', { actor: carol, requestId: 'retained-b' })).value;
    let grants = '';
    await f.fault(database => {
      // Reproduce pre-upgrade insertion order and a timestamp tie in retained synthetic data.
      database.query("UPDATE messaging_conversations SET members_json=?, created_at=CASE id WHEN 'retained-a' THEN 20 ELSE 10 END").run(JSON.stringify(members));
      grants = JSON.stringify(database.query('SELECT id,role,active,history_from,read_sequence FROM messaging_members ORDER BY id').all());
    });
    await f.restart();
    expect((await f.command('messaging.conversation.create', shortcut)).value).toEqual({ id: 'retained-b', revision: 1 });
    expect((await f.query('messaging.receipt', { actor: carol, requestId: 'retained-b' })).value).toEqual(receipt);
    await f.fault(database => {
      expect(JSON.stringify(database.query('SELECT id,role,active,history_from,read_sequence FROM messaging_members ORDER BY id').all())).toBe(grants);
      expect(database.query('SELECT members_json FROM messaging_conversations WHERE id=?').get('retained-b')).toEqual({ members_json: sorted });
      const plan = database.query<{ detail: string }, [string, string]>('EXPLAIN QUERY PLAN ' + MATCHING_GROUP_SQL)
        .all(alice.scopeId, sorted).map(row => row.detail).join(' ');
      expect(plan).toContain('INDEX messaging_group_roster');
      expect(plan).toContain('members_json=?');
      expect(plan).not.toMatch(/SCAN|TEMP B-TREE/);
      const membership = database.query<{ detail: string }, [string, string, number]>('EXPLAIN QUERY PLAN ' + ACTIVE_GROUP_MEMBERS_SQL)
        .all('retained-b', alice.scopeId, 4).map(row => row.detail).join(' ');
      expect(membership).toContain('INDEX messaging_member_conversation');
      expect(membership).toContain('active=?');
      expect(membership).not.toMatch(/SCAN|TEMP B-TREE/);
    });
    expect((await f.command('messaging.conversation.create', { ...shortcut, actor: { ...alice, scopeId: 'tenant:second' } })).value.id).toBe('new-group');
    expect((await f.command('messaging.conversation.create', { ...shortcut, requestId: 'portal', actor: { ...alice, portal: true } })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.command('messaging.conversation.create', { ...shortcut, requestId: 'contact', contactsOnly: true })).code).toBe('MESSAGING_CONTACT_REQUIRED');
  } finally { await f.close(); }
}, 30000);

test('an indexed roster cannot admit an inactive user, an extra active member or a blocked contact', async () => {
  const f = await fixture();
  const shortcut = { ...create(), id: 'replacement', requestId: 'match-two', reuseMatchingGroup: true };
  try {
    await f.command('messaging.conversation.create', create());
    await f.fault(database => {
      database.query('UPDATE messaging_members SET active=0 WHERE participant_id=?').run(bob.id);
    });
    expect((await f.command('messaging.conversation.create', shortcut)).value.id).toBe('replacement');
    await f.fault(database => {
      database.query("UPDATE messaging_conversations SET archived=1 WHERE id='conversation-one'").run();
      database.query("INSERT INTO messaging_members(id,scope_id,conversation_id,participant_id,kind,role,active,joined_at,history_from,read_sequence) VALUES('extra','application','replacement',?,'user','member',1,1,1,0)").run(carol.id);
    });
    expect((await f.command('messaging.conversation.create', { ...shortcut, id: 'fresh', requestId: 'match-extra' })).value.id).toBe('fresh');
    await f.command('messaging.contact', { actor: bob, action: 'block', userId: alice.id, requestId: 'block' });
    expect((await f.command('messaging.conversation.create', { ...shortcut, id: 'blocked', requestId: 'match-blocked' })).code).toBe('MESSAGING_BLOCKED');
  } finally { await f.close(); }
}, 30000);

test('notification contexts preserve canonical public versus inbox origin before receiver admission', async () => {
  const f = await fixture(), hash = 'a'.repeat(64), actor = { ...alice, inboxPolicies: { team: hash } }, operator = { ...staff, supportPolicies: { team: hash }, inboxStaffPolicies: { team: hash } };
  try {
    await f.command('messaging.support.open', { actor, id: 'private-notice', requestId: 'private-notice-open', title: '', owner: 'triage', channelId: null, entryId: 'team', assistantId: null });
    await f.command('messaging.support.claim', { actor: operator, id: 'private-notice', requestId: 'private-notice-claim', expectedEpoch: 1, maxParticipants: 100 });
    await f.command('messaging.message.send', { ...send(1, actor), conversationId: 'private-notice', notificationsEnabled: true });
    await f.command('messaging.visitor.create', { scopeId: 'application', entryId: 'team', policyHash: hash, id: 'public-session', customerId: 'public-customer',
      conversationId: 'public-notice', tokenHash: 'b'.repeat(64), ttlSeconds: 60, maxVisitors: 1, title: '', owner: 'triage', assistantId: null });
    const visitor = (await f.query('messaging.visitor.session', { scopeId: 'application', entryId: 'team', policyHash: hash, id: 'public-session', tokenHash: 'b'.repeat(64) })).value.actor;
    await f.command('messaging.support.claim', { actor: operator, id: 'public-notice', requestId: 'public-notice-claim', expectedEpoch: 1, maxParticipants: 100 });
    await f.command('messaging.message.send', { ...send(2, visitor), conversationId: 'public-notice', notificationsEnabled: true });
    const jobs = (await f.query('messaging.jobs.pending', { scopeId: 'application' })).value as { id: string; message_id: string }[];
    expect(jobs).toHaveLength(2);
    const privateJob = jobs.find(job => job.message_id === 'message-1')!, publicJob = jobs.find(job => job.message_id === 'message-2')!;
    expect((await f.query('messaging.notification.context', { scopeId: 'application', id: privateJob.id })).value).toMatchObject({ inboxId: 'team', supportEntryId: null, currentRecipientIds: [staff.id] });
    expect((await f.query('messaging.notification.context', { scopeId: 'application', id: publicJob.id })).value).toMatchObject({ inboxId: null, supportEntryId: 'team', currentRecipientIds: [staff.id] });
  } finally { await f.close(); }
}, 30000);

test.each(['triage', 'assistant'] as const)('pre-v2 named-inbox open receipts replay exactly through a label change and human claim without digest rewrites (%s)', async owner => {
  const f = await fixture(), hash = 'f'.repeat(64), actor = { ...alice, inboxPolicies: { team: hash, other: hash } }, operator = { ...staff, inboxStaffPolicies: { team: hash } };
  const open = { actor, id: 'legacy-inbox-open', requestId: 'legacy-inbox-request', title: 'Original label', owner, channelId: null, entryId: 'team', assistantId: owner === 'assistant' ? 'help' : null };
  let retained = '';
  try {
    expect((await f.command('messaging.support.open', open)).ok).toBe(true);
    await f.fault(db => { retained = JSON.stringify(db.query('SELECT digest,result_json,receipt_json FROM messaging_intents').all()); });
    const originalReceipt = (await f.query('messaging.receipt', { actor, requestId: open.requestId })).value;
    await f.command('messaging.support.claim', { actor: operator, id: open.id, requestId: 'legacy-inbox-claim', expectedEpoch: 1, maxParticipants: 100 });
    const retry = { ...open, title: 'Renamed label', openIntent: { title: null, mode: owner === 'triage' ? 'human' : null } };
    expect((await f.command('messaging.support.open', retry)).value.id).toBe(open.id);
    expect((await f.query('messaging.receipt', { actor, requestId: open.requestId })).value).toEqual(originalReceipt);
    await f.fault(db => { expect(JSON.stringify(db.query("SELECT digest,result_json,receipt_json FROM messaging_intents WHERE participant_id='user-alice'").all())).toBe(retained); });
    expect((await f.command('messaging.support.open', { ...retry, title: 'Different requested title', openIntent: { title: 'Different requested title', mode: retry.openIntent.mode } })).code).toBe('MESSAGING_INTENT_CONFLICT');
    expect((await f.command('messaging.support.open', { ...retry, entryId: 'other' })).code).toBe('MESSAGING_INTENT_CONFLICT');
    const mode = owner === 'triage' ? 'assistant' : 'human', changedOwner = owner === 'triage' ? 'assistant' : 'triage';
    expect((await f.command('messaging.support.open', { ...retry, owner: changedOwner, openIntent: { title: null, mode } })).code).toBe('MESSAGING_INTENT_CONFLICT');
    expect((await f.command('messaging.support.open', { ...retry, actor: { ...actor, inboxPolicies: {} } })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.conversation', { actor, id: open.id })).value).toMatchObject({ title: 'Original label', owner: 'human', ownerEpoch: 2 });
  } finally { await f.close(); }
}, 30000);

test('a checked peer-recipient snapshot cannot admit a send after canonical membership changed', async () => {
  const f = await fixture();
  try {
    await f.command('messaging.conversation.create', create());
    expect((await f.command('messaging.conversation.change', { actor: alice, id: 'conversation-one', requestId: 'peer-add', expectedRevision: 1,
      action: 'add', value: carol.id, contactsOnly: false, history: 'all', maxParticipants: 100 })).ok).toBe(true);
    expect((await f.command('messaging.message.send', { ...send(1), peerRevision: 1 })).code).toBe('MESSAGING_REVISION_CONFLICT');
    expect((await f.query('messaging.messages', { actor: alice, conversationId: 'conversation-one' })).value.items).toEqual([]);
    expect((await f.query('messaging.receipt', { actor: alice, requestId: 'send-1' })).value).toBeNull();
    expect((await f.command('messaging.message.send', { ...send(1), peerRevision: 2 })).ok).toBe(true);
  } finally { await f.close(); }
}, 30000);

test('mentions preserve pre-upgrade text receipts and fix selected recipients at the accepted group send', async () => {
  const f = await fixture('9'), conversationId = 'conversation-one';
  const text = '@Bob', mentions = [{ userId: bob.id, start: 0, length: text.length }];
  try {
    const old = { ...send(1), text };
    const identity = [alice.scopeId, alice.kind, alice.id, old.requestId, 'messaging.message.send', old];
    const oldKey = 'messaging:' + messagingHash(identity);
    await f.command('messaging.conversation.create', { ...create(), userIds: [bob.id, carol.id] });
    expect((await f.command('messaging.message.send', old, oldKey)).ok).toBe(true);
    await f.fault(db => expect(db.query("SELECT name FROM pragma_table_info('messaging_messages') WHERE name='mentions_json'").all()).toEqual([]));
    await f.restart();
    // The same old Fabric key is bound to the previous realm. A random test key would hide this collision.
    await expect(f.command('messaging.message.send', old, oldKey)).rejects.toMatchObject({ code: 'DATABASE_CONFLICT' });
    const currentKey = messagingIntentTransportKey('messaging', identity);
    const replay = (await f.command('messaging.message.send', old, currentKey)).value;
    expect((await f.command('messaging.message.send', old, currentKey)).value).toEqual(replay);
    expect((await f.command('messaging.message.send', { ...old, mentions: [] })).value).toEqual(replay);
    expect(replay.id).toBe(old.id); expect(replay.mentions).toBeUndefined();
    expect((await f.command('messaging.message.send', { ...old, mentions, peerRevision: 1 })).code).toBe('MESSAGING_INTENT_CONFLICT');
    const selected = { ...send(2), text, mentions, peerRevision: 1, notificationsEnabled: true };
    expect((await f.command('messaging.message.send', { ...selected, peerRevision: 2 })).code).toBe('MESSAGING_REVISION_CONFLICT');
    expect((await f.command('messaging.message.send', { ...selected, mentions: [{ ...mentions[0], userId: staff.id }] })).code).toBe('MESSAGING_INPUT_INVALID');
    expect((await f.command('messaging.message.send', selected)).value.mentions).toEqual(mentions);
    await f.restart();
    expect((await f.command('messaging.message.send', selected)).value.id).toBe(selected.id);
    const messages = (await f.query('messaging.messages', { actor: bob, conversationId })).value.items;
    expect(messages).toHaveLength(2);
    expect(messages.find((row: any) => row.id === old.id).mentions).toBeUndefined();
    expect(messages.find((row: any) => row.id === selected.id).mentions).toEqual(mentions);
    const jobs = (await f.query('messaging.jobs.pending', { scopeId: 'application' })).value;
    expect(jobs).toHaveLength(1);
    const audience = async () => (await f.query('messaging.notification.context', { scopeId: 'application', id: jobs[0].id })).value;
    const snapshot = await audience();
    expect(snapshot.noticeSenderId).toBe(alice.id);
    expect(snapshot.recipients).toHaveLength(2);
    expect(snapshot.recipients.find((row: any) => row.id === bob.id).mentionMembership).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshot.recipients.find((row: any) => row.id === carol.id)).toEqual({ id: carol.id, staff: false });
    expect(snapshot.currentRecipientIds).toContain(bob.id);
    const edit = { actor: alice, conversationId, id: selected.id, requestId: 'edited', expectedRevision: 1, text: '@Bob again', maxMessageLength: 20000, action: 'edit' };
    const edited = (await f.command('messaging.message.change', edit)).value;
    expect(edited.revision).toBe(2); expect(edited.mentions).toBeUndefined();
    expect((await audience()).currentRecipientIds).toEqual([carol.id]);
    await f.fault(db => expect(db.query('SELECT mentions_json FROM messaging_messages WHERE id=?').get(selected.id)).toEqual({ mentions_json: null }));
  } finally { await f.close(); }
}, 30000);

test('a populated retained v9 realm upgrades inbox indexes and preserves identities, history and accepted request receipts', async () => {
  const f = await fixture('9');
  try {
    await f.command('messaging.conversation.create', create()); await f.command('messaging.message.send', send(1));
    const support = { actor: alice, id: 'retained-support', requestId: 'retained-support-open', title: '', owner: 'triage', channelId: null };
    await f.command('messaging.support.open', support);
    await f.fault(db => expect(db.query("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'messaging_support_inbox_%'").all()).toEqual([]));
    await f.restart();
    expect((await f.query('messaging.messages', { actor: alice, conversationId: 'conversation-one' })).value.items.map((row: any) => row.id)).toEqual(['message-1']);
    expect((await f.command('messaging.conversation.create', create())).ok).toBe(true);
    expect((await f.command('messaging.message.send', send(1))).value.id).toBe('message-1');
    expect((await f.command('messaging.support.open', support)).ok).toBe(true);
    expect((await f.query('messaging.receipt', { actor: alice, requestId: 'retained-support-open' })).value.resourceId).toBe('retained-support');
    await f.fault(db => {
      for (const [owner, index] of [[false, 'messaging_support_inbox_queue'], [true, 'messaging_support_inbox_owner_queue']] as const) {
        const plan = db.query("EXPLAIN QUERY PLAN SELECT id FROM messaging_conversations INDEXED BY " + index + " WHERE scope_id=? AND kind='support' AND archived=0 AND support_entry_id=? AND visitor_session_id IS NULL" + (owner ? ' AND owner=?' : '') + ' ORDER BY created_at,id LIMIT 26')
          .all(...(owner ? ['application', 'frontdesk', 'triage'] : ['application', 'frontdesk']));
        expect(JSON.stringify(plan)).toContain(index);
        expect(JSON.stringify(plan)).not.toContain('TEMP B-TREE');
      }
      expect(db.query('SELECT count(*) AS n FROM messaging_messages').get()).toEqual({ n: 1 });
    });
  } finally { await f.close(); }
}, 30000);

test('a portal actor cannot replay/create peer grants and retained routed support requires current customer and staff inbox admission', async () => {
  const f = await fixture(), hash = 'd'.repeat(64), portal = { ...alice, portal: true, inboxPolicies: { frontdesk: hash } };
  const routed = { ...staff, inboxStaffPolicies: { frontdesk: hash, billing: hash } };
  try {
    await f.command('messaging.conversation.create', create()); await f.command('messaging.message.send', send(1));
    expect((await f.command('messaging.conversation.create', create(portal))).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.command('messaging.contact', { actor: portal, userId: bob.id, action: 'request', requestId: 'portal-contact' })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.query('messaging.conversation', { actor: portal, id: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.messages', { actor: portal, conversationId: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.typing', { actor: portal, id: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.conversations', { actor: portal })).value.items).toEqual([]);
    const open = { actor: portal, id: 'portal-one', requestId: 'portal-open', title: 'Front desk', owner: 'triage', channelId: null, entryId: 'frontdesk', assistantId: null };
    expect((await f.command('messaging.support.open', open)).ok).toBe(true);
    expect((await f.query('messaging.assistant.route', { actor: bob, id: 'portal-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.assistant.route', { actor: portal, id: 'portal-one' })).value).toEqual({ kind: 'support', assistantId: null, entryId: 'frontdesk', visitor: false });
    expect((await f.command('messaging.support.open', { ...open, entryId: 'billing' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.conversation', { actor: portal, id: 'portal-one' })).value.inboxId).toBe('frontdesk');
    expect((await f.query('messaging.support.queue', { actor: routed, query: { inboxId: 'frontdesk' } })).value.items.map((row: any) => row.id)).toEqual(['portal-one']);
    expect((await f.command('messaging.support.claim', { actor: staff, id: 'portal-one', requestId: 'unrouted-claim', expectedEpoch: 1, maxParticipants: 100 })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.support.claim', { actor: routed, id: 'portal-one', requestId: 'routed-claim', expectedEpoch: 1, maxParticipants: 100 })).ok).toBe(true);
    expect((await f.query('messaging.messages', { actor: staff, conversationId: 'portal-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.messages', { actor: { ...portal, inboxPolicies: {} }, conversationId: 'portal-one' })).code).toBe('MESSAGING_NOT_FOUND');
    await f.restart();
    expect((await f.query('messaging.conversation', { actor: portal, id: 'portal-one' })).value.inboxId).toBe('frontdesk');
    expect((await f.command('messaging.support.open', open)).ok).toBe(true);
    expect((await f.command('messaging.support.open', { ...open, actor: { ...portal, inboxPolicies: {} } })).code).toBe('MESSAGING_NOT_FOUND');
  } finally { await f.close(); }
}, 30000);

test('support queue cursors are pinned to their named inbox as well as owner filter', async () => {
  const f = await fixture(), hash = 'e'.repeat(64), actor = { ...alice, inboxPolicies: { frontdesk: hash, billing: hash } }, routed = { ...staff, inboxStaffPolicies: actor.inboxPolicies };
  try {
    for (const [index, entryId] of ['frontdesk', 'frontdesk', 'billing'].entries()) await f.command('messaging.support.open', {
      actor, id: 'inbox-' + index, requestId: 'open-inbox-' + index, title: entryId, owner: 'triage', channelId: null, entryId, assistantId: null });
    const page = (await f.query('messaging.support.queue', { actor: routed, query: { inboxId: 'frontdesk', limit: 1 } })).value;
    expect(page.items).toHaveLength(1); expect(page.items[0].inboxId).toBe('frontdesk'); expect(page.nextCursor).not.toBeNull();
    expect((await f.query('messaging.support.queue', { actor: routed, query: { inboxId: 'billing', after: page.nextCursor } })).code).toBe('MESSAGING_INPUT_INVALID');
    expect((await f.query('messaging.support.queue', { actor: routed, query: { after: page.nextCursor } })).code).toBe('MESSAGING_INPUT_INVALID');
    const last = (await f.query('messaging.support.queue', { actor: routed, query: { inboxId: 'frontdesk', after: page.nextCursor, limit: 1 } })).value;
    expect(last.items).toHaveLength(1); expect(last.items[0].id).not.toBe(page.items[0].id); expect(last.hasMore).toBe(false);
  } finally { await f.close(); }
}, 30000);

test('peer notification reviews are sender-only, history-bound and dismissible without granting group-owner operator powers', async () => {
  const f = await fixture();
  const query = (name: string, actor: typeof alice, extra: object = {}) => f.query(name, { actor, conversationId: 'conversation-one', ...extra });
  try {
    await f.command('messaging.conversation.create', create());
    await f.command('messaging.message.send', { ...send(1), notificationsEnabled: true });
    await f.command('messaging.message.send', { ...send(2, bob), notificationsEnabled: true });
    const jobs = (await f.query('messaging.jobs.pending', { scopeId: 'application' })).value as { id: string; message_id: string }[];
    const first = jobs.find(job => job.message_id === 'message-1')!, second = jobs.find(job => job.message_id === 'message-2')!;
    for (const [index, job] of [first, second].entries()) {
      const ref = { scopeId: 'application', id: job.id, nonce: 'review-' + index };
      await f.command('messaging.job.claim', { ...ref, policyHash: null, leaseMs: 30000 });
      await f.command('messaging.job.review', { ...ref, code: 'NOTIFICATIONS_DISABLED' });
    }
    expect((await query('messaging.reviews', alice)).value.items.map((job: any) => job.id)).toEqual([first.id]);
    expect((await query('messaging.reviews', bob)).value.items.map((job: any) => job.id)).toEqual([second.id]);
    expect((await query('messaging.review', alice, { id: second.id })).code).toBe('MESSAGING_NOT_FOUND'); // Even the group owner cannot inspect another sender.
    expect((await query('messaging.review', bob, { id: first.id })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.query('messaging.conversation', { actor: alice, id: 'conversation-one' })).value.reviewCount).toBe(1);
    expect((await query('messaging.review', alice, { id: first.id })).value.draftText).toBeNull();
    const dismiss = { actor: alice, conversationId: 'conversation-one', id: first.id, expectedOwnerEpoch: 1, action: 'dismiss', requestId: 'dismiss-own-notice' };
    expect((await f.command('messaging.review.resolve', { ...dismiss, action: 'retry', acknowledgePossibleDuplicate: true })).code).toBe('MESSAGING_STAGE_CONFLICT');
    expect((await f.command('messaging.review.resolve', { ...dismiss, actor: bob })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.review.resolve', dismiss)).ok).toBe(true);
    expect((await query('messaging.reviews', alice)).value.items).toHaveLength(0);
    expect((await query('messaging.reviews', bob)).value.items).toHaveLength(1);
    await f.restart();
    expect((await f.command('messaging.review.resolve', dismiss)).ok).toBe(true);
    const detail = (await query('messaging.review', alice, { id: first.id })).value;
    expect(detail.reason).toBe('NOTIFICATIONS_DISABLED'); expect(detail.resolution.action).toBe('dismiss');
    expect((await f.command('messaging.conversation.change', { actor: alice, id: 'conversation-one', requestId: 'remove-notice-author', expectedRevision: 1, action: 'remove', value: bob.id })).ok).toBe(true);
    expect((await query('messaging.reviews', bob)).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.conversation.change', { actor: alice, id: 'conversation-one', requestId: 'rejoin-notice-author', expectedRevision: 2, action: 'add', value: bob.id, contactsOnly: false, history: 'since-join', maxParticipants: 100 })).ok).toBe(true);
    expect((await query('messaging.reviews', bob)).value.items).toHaveLength(0);
    expect((await query('messaging.review', bob, { id: second.id })).code).toBe('MESSAGING_NOT_FOUND');
  } finally { await f.close(); }
}, 30000);

test('retained v7 messages, identities, reactions and exact receipts survive additive queue/visitor migrations without reinitializing their database', async () => {
  const f = await fixture(true);
  try {
    expect(legacyMessagingRealm.migrationChecksums).toEqual(messagingRealm.migrationChecksums.slice(0, 7));
    await f.command('messaging.conversation.create', create()); await f.command('messaging.message.send', send(1));
    await f.command('messaging.message.react', { actor: bob, conversationId: 'conversation-one', id: 'message-1', requestId: 'legacy-reaction', emoji: '👍', selected: true });
    const receipt = (await f.query('messaging.receipt', { actor: alice, requestId: 'send-1' })).value;
    await f.restart();
    const message = (await f.query('messaging.messages', { actor: bob, conversationId: 'conversation-one' })).value.items[0];
    expect(message).toMatchObject({ id: 'message-1', authorId: alice.id, sequence: 1, text: 'Synthetic message 1', reactions: [{ emoji: '👍', count: 1, selected: true }] });
    expect((await f.query('messaging.receipt', { actor: alice, requestId: 'send-1' })).value).toEqual(receipt);
    expect((await f.command('messaging.message.send', send(1))).value.id).toBe('message-1');
    expect((await f.query('messaging.messages', { actor: alice, conversationId: 'conversation-one' })).value.items).toHaveLength(1);
    await f.fault(db => {
      expect(db.query("SELECT name FROM sqlite_schema WHERE name='messaging_support_queue'").get()).toBeTruthy();
      expect(db.query("SELECT name FROM sqlite_schema WHERE name='messaging_visitor_budgets'").get()).toBeTruthy();
    });
    expect((await f.command('messaging.message.send', send(2))).value.sequence).toBe(2);
  } finally { await f.close(); }
}, 30000);

test('canonical visitor capabilities enforce entry routing, current expiry/revocation, rollback and duplicate-safe durable quotas', async () => {
  const f = await fixture(), hash = 'a'.repeat(64), token = 'b'.repeat(64);
  const input = { scopeId: 'application', entryId: 'website', policyHash: hash, id: 'session-one', customerId: 'visitor-one', conversationId: 'conversation-one', tokenHash: token, ttlSeconds: 60, maxVisitors: 1, title: 'Website', owner: 'triage', assistantId: null };
  try {
    expect((await f.command('messaging.visitor.create', input)).ok).toBe(true);
    const session = (await f.query('messaging.visitor.session', { scopeId: 'application', entryId: 'website', policyHash: hash, id: 'session-one', tokenHash: token })).value;
    const guest = session.actor;
    expect((await f.command('messaging.visitor.create', { ...input, id: 'another-session', customerId: 'another-visitor', conversationId: 'another-chat' })).code).toBe('MESSAGING_CAPACITY');
    expect((await f.query('messaging.support.queue', { actor: staff })).value.items).toHaveLength(0);
    expect((await f.command('messaging.support.claim', { actor: staff, id: 'conversation-one', requestId: 'unrouted', expectedEpoch: 1, maxParticipants: 100 })).code).toBe('MESSAGING_NOT_FOUND');
    const routed = { ...staff, supportPolicies: { website: hash } };
    expect((await f.query('messaging.support.queue', { actor: routed })).value.items).toHaveLength(1);
    await f.command('messaging.support.claim', { actor: routed, id: 'conversation-one', requestId: 'routed', expectedEpoch: 1, maxParticipants: 100 });
    expect((await f.query('messaging.messages', { actor: staff, conversationId: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.conversation.create', create(guest))).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.command('messaging.message.send', { ...send(1, guest), text: '' })).code).toBe('MESSAGING_INPUT_INVALID');
    await f.fault(db => db.query('UPDATE messaging_sessions SET write_window=?,write_count=119 WHERE id=?').run(Math.floor(Date.now() / 60000), 'session-one'));
    expect((await f.command('messaging.message.send', send(1, guest))).ok).toBe(true);
    expect((await f.command('messaging.message.send', send(1, guest))).ok).toBe(true); // A known accepted intent does not consume quota twice.
    expect((await f.command('messaging.message.send', send(2, guest))).code).toBe('MESSAGING_CAPACITY');
    expect((await f.query('messaging.messages', { actor: guest, conversationId: 'conversation-one' })).value.items).toHaveLength(1);
    await f.fault(db => db.query('UPDATE messaging_sessions SET expires_at=? WHERE id=?').run(Date.now() - 1, 'session-one'));
    expect((await f.query('messaging.messages', { actor: guest, conversationId: 'conversation-one' })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.command('messaging.message.send', send(1, guest))).code).toBe('MESSAGING_FORBIDDEN'); // Receipts are not an expiry bypass.
    await f.fault(db => db.query('UPDATE messaging_sessions SET expires_at=?,revoked=1 WHERE id=?').run(Date.now() + 60000, 'session-one'));
    expect((await f.query('messaging.receipt', { actor: guest, requestId: 'send-1' })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.query('messaging.messages', { actor: routed, conversationId: 'conversation-one' })).value.items).toHaveLength(1); // Retained staff history is not deleted.
  } finally { await f.close(); }
}, 30000);

test('only the current human support owner can resolve/reopen; stale staff cannot hand the conversation back', async () => {
  const f = await fixture(), second = { ...staff, id: 'staff-two' };
  const change = (actor: typeof staff, requestId: string, revision: number, archived: boolean) => f.command('messaging.conversation.change', { actor, id: 'conversation-one', requestId, expectedRevision: revision, action: 'archive', value: archived });
  try {
    await f.command('messaging.support.open', { actor: customer, id: 'conversation-one', requestId: 'support-one', title: '', owner: 'triage', channelId: null });
    await f.command('messaging.support.claim', { actor: staff, id: 'conversation-one', requestId: 'first-claim', expectedEpoch: 1, maxParticipants: 100 });
    await f.command('messaging.support.claim', { actor: second, id: 'conversation-one', requestId: 'take-over', expectedEpoch: 2, maxParticipants: 100 });
    expect((await change(staff, 'old-owner-close', 3, true)).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.command('messaging.conversation.owner', { actor: staff, id: 'conversation-one', requestId: 'old-owner-handback', expectedEpoch: 3, owner: 'triage' })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await change(second, 'resolve', 3, true)).value).toMatchObject({ revision: 4 });
    expect((await f.query('messaging.conversation', { actor: customer, id: 'conversation-one' })).value).toMatchObject({ archived: true, ownerEpoch: 4 });
    expect((await f.query('messaging.support.queue', { actor: staff })).value.items).toHaveLength(0);
    expect((await f.command('messaging.message.send', send(1, customer))).code).toBe('MESSAGING_ARCHIVED');
    expect((await f.command('messaging.conversation.owner', { actor: second, id: 'conversation-one', requestId: 'closed-handback', expectedEpoch: 4, owner: 'assistant' })).code).toBe('MESSAGING_ARCHIVED');
    expect((await change(second, 'stale-reopen', 3, false)).code).toBe('MESSAGING_REVISION_CONFLICT');
    expect((await change(second, 'reopen', 4, false)).value).toMatchObject({ revision: 5 });
    expect((await f.query('messaging.conversation', { actor: customer, id: 'conversation-one' })).value).toMatchObject({ archived: false, ownerEpoch: 5, ownerId: second.id });
    await f.restart();
    expect((await f.query('messaging.receipt', { actor: second, requestId: 'resolve' })).value).toMatchObject({ operation: 'archive', resourceId: 'conversation-one' });
    expect((await change(second, 'resolve', 3, true)).ok).toBe(true); // Receipt replay does not resolve the reopened conversation again.
    expect((await f.query('messaging.conversation', { actor: customer, id: 'conversation-one' })).value.archived).toBe(false);
  } finally { await f.close(); }
}, 30000);

test('support queue is oldest-first with bounded filter-bound keyset cursors rather than random identity order', async () => {
  const f = await fixture();
  try {
    for (const id of ['z-oldest', 'm-middle', 'a-newest']) await f.command('messaging.support.open', { actor: customer, id, requestId: 'open-' + id, title: '', owner: 'triage', channelId: null });
    const first = (await f.query('messaging.support.queue', { actor: staff, query: { owner: 'triage', limit: 1 } })).value;
    expect(first.items.map((row: any) => row.id)).toEqual(['z-oldest']); expect(first.hasMore).toBe(true);
    const second = (await f.query('messaging.support.queue', { actor: staff, query: { owner: 'triage', limit: 1, after: first.nextCursor } })).value;
    expect(second.items.map((row: any) => row.id)).toEqual(['m-middle']);
    expect((await f.query('messaging.support.queue', { actor: staff, query: { owner: 'human', after: first.nextCursor } })).code).toBe('MESSAGING_INPUT_INVALID');
    expect((await f.query('messaging.support.queue', { actor: staff, query: { after: 'not-a-cursor' } })).code).toBe('MESSAGING_INPUT_INVALID');
    const third = (await f.query('messaging.support.queue', { actor: staff, query: { owner: 'triage', limit: 1, after: second.nextCursor } })).value;
    expect(third.items.map((row: any) => row.id)).toEqual(['a-newest']); expect(third.nextCursor).toBeNull();
  } finally { await f.close(); }
}, 30000);

test('customer escalation preserves the conversation, fences AI ownership and cannot assign or displace a human', async () => {
  const f = await fixture();
  const request = { actor: customer, id: 'conversation-one', requestId: 'ask-person', expectedEpoch: 1 };
  try {
    await f.command('messaging.support.open', { actor: customer, id: 'conversation-one', requestId: 'support-one', title: 'Synthetic question', owner: 'assistant', channelId: null });
    await f.command('messaging.message.send', send(1, customer));
    expect((await f.command('messaging.support.request-human', { ...request, actor: carol })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.support.request-human', { ...request, actor: { ...customer, scopeId: 'tenant:other' } })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.support.request-human', request)).value).toMatchObject({ id: 'conversation-one', ownerEpoch: 2 });
    const waiting = (await f.query('messaging.conversation', { actor: customer, id: 'conversation-one' })).value;
    expect(waiting).toMatchObject({ owner: 'triage', ownerId: null, ownerEpoch: 2, revision: 2 });
    expect(waiting.participants).toHaveLength(1);
    expect((await f.query('messaging.support.queue', { actor: staff, query: { owner: 'triage' } })).value.items).toHaveLength(1);
    expect((await f.query('messaging.support.queue', { actor: staff, query: { owner: 'assistant' } })).value.items).toEqual([]);
    expect((await f.query('messaging.support.queue', { actor: customer })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.query('messaging.messages', { actor: customer, conversationId: 'conversation-one' })).value.items.map((row: any) => row.id)).toEqual(['message-1']);
    await f.command('messaging.support.claim', { actor: staff, id: 'conversation-one', requestId: 'claim-waiting', expectedEpoch: 2, maxParticipants: 100 });
    expect((await f.command('messaging.support.request-human', request)).value.ownerEpoch).toBe(2); // Replay acknowledges the old intent, not another transition.
    expect((await f.command('messaging.support.request-human', { ...request, requestId: 'stale-human', expectedEpoch: 2 })).code).toBe('MESSAGING_OWNER_CONFLICT');
    expect((await f.command('messaging.support.request-human', { ...request, requestId: 'already-human', expectedEpoch: 3 })).value.ownerEpoch).toBe(3);
    expect((await f.query('messaging.conversation', { actor: customer, id: 'conversation-one' })).value).toMatchObject({ owner: 'human', ownerId: staff.id, ownerEpoch: 3 });
    await f.restart();
    expect((await f.query('messaging.receipt', { actor: customer, requestId: 'ask-person' })).value).toMatchObject({ operation: 'support.request-human', resourceId: 'conversation-one' });
    expect((await f.command('messaging.support.request-human', { ...request, requestId: 'forged-person', expectedEpoch: 3, userId: carol.id })).code).toBe('MESSAGING_INPUT_INVALID');
  } finally { await f.close(); }
}, 30000);

test('a private direct conversation cannot silently become a multi-person group', async () => {
  const f = await fixture();
  try {
    expect((await f.command('messaging.conversation.create', { ...create(), kind: 'direct' })).ok).toBe(true);
    expect((await f.command('messaging.conversation.change', { actor: alice, id: 'conversation-one', requestId: 'forbidden-direct-expansion', expectedRevision: 1, action: 'add', value: carol.id, contactsOnly: false, history: 'all', maxParticipants: 100 })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.query('messaging.conversation', { actor: alice, id: 'conversation-one' })).value.participants).toHaveLength(2);
  } finally { await f.close(); }
}, 30000);

test('concurrent accepted inserts have stable order, durable replay, scope isolation and monotonic read positions after restart', async () => {
  const f = await fixture();
  try {
    expect((await f.command('messaging.conversation.create', create())).ok).toBe(true);
    const sent = await Promise.all(Array.from({ length: 24 }, (_, i) => f.command('messaging.message.send', send(i + 1))));
    expect(sent.every(value => value.ok)).toBe(true);
    expect(sent.map(value => value.value.sequence).sort((a, b) => a - b)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect((await f.query('messaging.conversation', { actor: bob, id: 'conversation-one' })).value.unreadCount).toBe(24);
    const first = await f.query('messaging.messages', { actor: bob, conversationId: 'conversation-one', query: { limit: 10 } });
    expect(first.value.items.map((row: any) => row.sequence)).toEqual([24, 23, 22, 21, 20, 19, 18, 17, 16, 15]);
    expect(first.value.nextCursor).toBe('15');
    await f.restart();
    const exact = send(25);
    const accepted = await f.command('messaging.message.send', exact, 'fixed-transport-identity');
    expect(await f.command('messaging.message.send', exact, 'fixed-transport-identity')).toEqual(accepted);
    // A different Fabric transport key proves the canonical receipt, not just a short-lived actor receipt, is replay-safe.
    expect((await f.command('messaging.message.send', send(1), 'new-transport-key')).value.id).toBe('message-1');
    expect((await f.command('messaging.message.send', { ...send(1), text: 'Different intent' })).code).toBe('MESSAGING_INTENT_CONFLICT');
    expect((await f.query('messaging.messages', { actor: alice, conversationId: 'conversation-one' })).value.items).toHaveLength(25);
    expect((await f.query('messaging.messages', { actor: { ...bob, scopeId: 'tenant:foreign' }, conversationId: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.conversation.read', { actor: bob, id: 'conversation-one', throughSequence: 20, requestId: 'read-20' })).value.throughSequence).toBe(20);
    expect((await f.command('messaging.conversation.read', { actor: bob, id: 'conversation-one', throughSequence: 5, requestId: 'read-5' })).value.throughSequence).toBe(20);
    expect((await f.query('messaging.conversation', { actor: bob, id: 'conversation-one' })).value.unreadCount).toBe(5);
    expect((await f.query('messaging.conversation', { actor: alice, id: 'conversation-one' })).value.unreadCount).toBe(0);
  } finally { await f.close(); }
}, 30000);

test('contact acceptance, independent blocks and hidden cross-scope directories enforce new-chat and send admission', async () => {
  const f = await fixture();
  const contact = (actor: typeof alice, action: string, userId: string, requestId: string, expectedRevision?: number) => f.command('messaging.contact', { actor, action, userId, requestId, ...(expectedRevision === undefined ? {} : { expectedRevision }) });
  try {
    expect((await f.command('messaging.conversation.create', create(alice, true))).code).toBe('MESSAGING_CONTACT_REQUIRED');
    expect((await contact(alice, 'request', bob.id, 'request-contact')).value.state).toBe('pending');
    expect((await contact(alice, 'accept', bob.id, 'self-accept', 1)).code).toBe('MESSAGING_FORBIDDEN');
    expect((await contact(bob, 'accept', alice.id, 'accept-contact', 1)).value.state).toBe('accepted');
    expect((await f.command('messaging.conversation.create', create(alice, true))).ok).toBe(true);
    await contact(alice, 'block', bob.id, 'alice-block'); await contact(bob, 'block', alice.id, 'bob-block');
    await contact(alice, 'unblock', bob.id, 'alice-unblock');
    expect((await f.command('messaging.message.send', send(1))).code).toBe('MESSAGING_BLOCKED');
    await contact(bob, 'unblock', alice.id, 'bob-unblock');
    expect((await f.command('messaging.message.send', send(1))).ok).toBe(true);
    expect((await f.query('messaging.contacts', { actor: { ...alice, scopeId: 'tenant:foreign' } })).value.items).toEqual([]);
  } finally { await f.close(); }
}, 30000);

test('new-member history boundary, author-only edits, reaction identity and revocation hold in the canonical transaction', async () => {
  const f = await fixture();
  try {
    await f.command('messaging.conversation.create', create()); await f.command('messaging.message.send', send(1));
    await f.command('messaging.conversation.change', { actor: alice, id: 'conversation-one', requestId: 'add-carol', expectedRevision: 1, action: 'add', value: carol.id, contactsOnly: false, history: 'since-join', maxParticipants: 100 });
    expect((await f.query('messaging.messages', { actor: carol, conversationId: 'conversation-one' })).value.items).toEqual([]);
    await f.command('messaging.message.send', send(2));
    expect((await f.query('messaging.messages', { actor: carol, conversationId: 'conversation-one' })).value.items.map((row: any) => row.id)).toEqual(['message-2']);
    const change = { actor: alice, conversationId: 'conversation-one', id: 'message-2', requestId: 'edit-2', expectedRevision: 1, text: 'Synthetic edited message', maxMessageLength: 20000, action: 'edit' };
    expect((await f.command('messaging.message.change', { ...change, actor: bob })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.command('messaging.message.change', change)).value.revision).toBe(2);
    expect((await f.command('messaging.message.change', { ...change, requestId: 'stale-edit' })).code).toBe('MESSAGING_REVISION_CONFLICT');
    const reaction = { actor: bob, conversationId: 'conversation-one', id: 'message-2', requestId: 'react-2', emoji: '👍', selected: true };
    await f.command('messaging.message.react', reaction); await f.command('messaging.message.react', reaction);
    expect((await f.query('messaging.messages', { actor: bob, conversationId: 'conversation-one' })).value.items[0].reactions).toEqual([{ emoji: '👍', count: 1, selected: true }]);
    await f.command('messaging.conversation.change', { actor: alice, id: 'conversation-one', requestId: 'remove-carol', expectedRevision: 2, action: 'remove', value: carol.id });
    expect((await f.query('messaging.messages', { actor: carol, conversationId: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    expect((await f.command('messaging.message.send', send(3, carol))).code).toBe('MESSAGING_NOT_FOUND');
  } finally { await f.close(); }
}, 30000);

test('support claims fence ownership and private notes never alter customer history, search, counts or timeline', async () => {
  const f = await fixture();
  try {
    await f.command('messaging.support.open', { actor: customer, id: 'conversation-one', requestId: 'support-one', title: '', owner: 'assistant', channelId: null });
    expect((await f.query('messaging.conversation', { actor: staff, id: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    const queue = await f.query('messaging.support.queue', { actor: staff });
    expect(queue.value.items[0]).toMatchObject({ id: 'conversation-one', ownerEpoch: 1 });
    const competing = await Promise.all([f.command('messaging.support.claim', { actor: staff, id: 'conversation-one', requestId: 'claim-one', expectedEpoch: 1, maxParticipants: 100 }),
      f.command('messaging.support.claim', { actor: { ...staff, id: 'staff-two' }, id: 'conversation-one', requestId: 'claim-two', expectedEpoch: 1, maxParticipants: 100 })]);
    expect(competing.filter(row => row.ok)).toHaveLength(1);
    const winner = competing[0].ok ? staff : { ...staff, id: 'staff-two' };
    await f.command('messaging.message.send', { ...send(1, winner), text: 'A public response', expectedOwnerEpoch: 2 });
    const before = (await f.query('messaging.conversation', { actor: customer, id: 'conversation-one' })).value;
    await f.command('messaging.message.send', { ...send(2, winner), visibility: 'staff', text: 'Synthetic private note orchid https://private.example.test agent@example.test' });
    const after = (await f.query('messaging.conversation', { actor: customer, id: 'conversation-one' })).value;
    expect(after).toEqual(before);
    expect((await f.query('messaging.messages', { actor: customer, conversationId: 'conversation-one', query: { search: 'orchid' } })).value.items).toEqual([]);
    expect((await f.query('messaging.messages', { actor: winner, conversationId: 'conversation-one', query: { search: 'orchid' } })).value.items).toHaveLength(1);
    await f.command('messaging.message.send', { ...send(3, winner), text: 'Public https://public.example.test', expectedOwnerEpoch: 2 });
    const shared = (await f.query('messaging.messages', { actor: winner, conversationId: 'conversation-one', query: { shared: 'links', after: 2 } })).value;
    expect(shared.history.visibility).toBe('staff');
    expect(shared.items.map((row: any) => [row.visibility, row.sequence])).toEqual([['conversation', 3]]);
    expect((await f.query('messaging.messages', { actor: winner, conversationId: 'conversation-one', query: { shared: 'emails' } })).value.items).toEqual([]);
    expect((await f.query('messaging.messages', { actor: customer, conversationId: 'conversation-one', query: { shared: 'links' } })).code).toBe('MESSAGING_FORBIDDEN');
    expect((await f.query('messaging.messages', { actor: customer, conversationId: 'conversation-one' })).value.items.map((row: any) => row.sequence)).toEqual([2, 1]);
    expect((await f.command('messaging.message.send', { ...send(4, customer), visibility: 'staff' })).code).toBe('MESSAGING_INPUT_INVALID');
    expect((await f.query('messaging.messages', { actor: { ...winner, staff: false }, conversationId: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
  } finally { await f.close(); }
}, 30000);

test('a removed member can reconcile its own accepted operation without regaining text, attachments or another actor receipt', async () => {
  const f = await fixture();
  try {
    await f.command('messaging.conversation.create', create()); await f.command('messaging.message.send', send(1, bob));
    await f.command('messaging.conversation.change', { actor: alice, id: 'conversation-one', requestId: 'remove-bob', expectedRevision: 1, action: 'remove', value: bob.id });
    expect((await f.query('messaging.messages', { actor: bob, conversationId: 'conversation-one' })).code).toBe('MESSAGING_NOT_FOUND');
    const receipt = (await f.query('messaging.receipt', { actor: bob, requestId: 'send-1' })).value;
    expect(receipt).toEqual({ requestId: 'send-1', operation: 'message.send', resourceId: 'message-1', acceptedAt: expect.any(Number) });
    expect(JSON.stringify(receipt)).not.toContain('Synthetic');
    expect((await f.query('messaging.receipt', { actor: alice, requestId: 'send-1' })).value).toBeNull();
    expect((await f.query('messaging.receipt', { actor: { ...bob, scopeId: 'tenant:foreign' }, requestId: 'send-1' })).value).toBeNull();
  } finally { await f.close(); }
}, 30000);
