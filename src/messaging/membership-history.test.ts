/** Synthetic native realm tests for the boundary between active groups and retained voluntary periods. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlatformSQLiteService } from '../persistence';
import { DatabaseRuntime } from '../databases/database-runtime';
import { runDatabaseRealmCommand, runDatabaseRealmQuery } from '../databases/database-realm';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession } from '../databases/database-read-query-capability';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { MessagingHistoryMessage, MessagingHistoryPeriod, MessagingPage } from './contracts';
import { messagingRealm } from './realm';
import { prePortalMessagingRealm } from './test-support/pre-portal-realm';
import { readMessagingActorRejection } from './realm-errors';
import { messagingHintMatches, readMessagingCommitHint } from './commit-hints';

const owner = { scopeId: 'application', id: 'owner', kind: 'user', staff: false };
const peer = { ...owner, id: 'peer' }, other = { ...owner, id: 'other' };
const conversationId = 'ordinary';
const create = { actor: owner, id: conversationId, kind: 'group', title: 'At departure', userIds: [peer.id, other.id], contactsOnly: false, maxParticipants: 100 };
const denied = { ok: false, code: 'MESSAGING_NOT_FOUND', status: 404 };

/** Keep native data in a private temp directory and explicitly reopen for upgrade coverage. */
function open(path: string, realm = messagingRealm) {
  const runtime = DatabaseRuntime.open({ id: 'history-test', role: 'named', sqlite: createPlatformSQLiteService({ mode: 'file', path }),
    ownsSQLite: true, migrations: realm.migrations, tables: realm.tables, migrate: true, migrationLog() {} });
  const command = (name: string, input: object) => {
    try { return runDatabaseRealmCommand(realm, runtime.db, 'messaging.' + name, { requestId: crypto.randomUUID(), ...input } as DatabaseSerializableValue); }
    catch (error) { throw readMessagingActorRejection(error) ?? error; }
  };
  const query = (name: string, input: object) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(runtime.db.getRawDatabase()), context =>
    runDatabaseRealmQuery(realm, context, 'messaging.' + name, input as DatabaseSerializableValue));
  const page = <T>(name: string, input: object) => {
    const result = query(name, input) as unknown as { ok: boolean; value: MessagingPage<T> };
    expect(result.ok).toBe(true);
    return result.value;
  };
  return {
    command, query, raw: runtime.db.getRawDatabase(), close: () => runtime.close(),
    periods: (query = {}) => page<MessagingHistoryPeriod>('history.periods', { actor: peer, query }),
    history: (periodId: string, query = {}) => page<MessagingHistoryMessage>('history.messages', { actor: peer, periodId, query }),
    live: () => page<MessagingHistoryMessage>('messages', { actor: peer, conversationId }),
    send: (id: string) => command('message.send', { actor: owner, id, conversationId, text: id, maxMessageLength: 20000 }),
    edit: (id: string, text: string) => command('message.change', { actor: owner, conversationId, id, expectedRevision: 1,
      action: text ? 'edit' : 'remove', text, maxMessageLength: 20000 }),
    remove: (expectedRevision: number, actor = peer) => command('conversation.change', { actor, id: conversationId, expectedRevision, action: 'remove', value: peer.id }),
    add: (expectedRevision: number, history = 'all') => command('conversation.change', { actor: owner, id: conversationId, expectedRevision,
      action: 'add', value: peer.id, contactsOnly: false, maxParticipants: 100, history }),
  };
}

/** An actual legacy inactive member has no recorded reason for exit and must never gain a period on upgrade. */
function fixture(run: (f: ReturnType<typeof open>) => void, upgrade = false) {
  const root = mkdtempSync(join(tmpdir(), 'zero-history-')), path = join(root, 'history.sqlite');
  try {
    if (upgrade) {
      const old = open(path, prePortalMessagingRealm);
      try {
        old.command('conversation.create', create);
        old.send('retained');
        old.raw.run("UPDATE messaging_members SET active=0 WHERE participant_id='other'");
        old.raw.run(`UPDATE messaging_conversations SET members_json='["owner","peer"]'`);
      } finally { old.close(); }
    }
    const f = open(path);
    try { if (!upgrade) f.command('conversation.create', create); run(f); }
    finally { f.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('Past groups keep the sent words and drop mention recipients on leave, search and rejoin', () => fixture(f => {
  const mentions = [{ userId: other.id, start: 0, length: 6 }], text = '@Other come along';
  f.command('message.send', { actor: owner, id: 'ping', conversationId, text, mentions, peerRevision: 1, maxMessageLength: 20000 });
  expect(f.live().items[0]).toMatchObject({ text, mentions });
  f.remove(1);
  expect(f.query('conversation.roster', { actor: peer, id: conversationId })).toEqual(denied);
  const period = f.periods().items[0]!;
  const closed = f.history(period.id);
  expect(closed.items[0]?.text).toBe(text);
  expect(closed.items[0]).not.toHaveProperty('mentions');
  expect(f.history(period.id, { search: 'Other' })).toEqual(closed);
  f.send('away'); f.add(2); f.send('after');
  expect(f.live().items.map(item => item.id)).toEqual(['after']);
  expect(f.history(period.id)).toEqual(closed);
}));

test('leaving freezes the public interval and title without live membership, post-exit edits or reaction state', () => fixture(f => {
  f.send('first'); f.edit('first', 'published');
  f.send('second'); f.send('third');
  f.remove(1);
  f.edit('second', 'confidential'); f.edit('third', '');
  f.command('message.react', { actor: other, conversationId, id: 'first', emoji: '👍', selected: true });
  f.command('conversation.change', { actor: owner, id: conversationId, expectedRevision: 2, action: 'rename', value: 'New title' });
  f.send('confidential');
  const period = f.periods().items[0]!;
  expect(period).toEqual({ id: expect.any(String), title: create.title, leftAt: expect.any(Number), from: 1, through: 3 });
  const head = f.history(period.id, { limit: 2, before: 100 });
  expect(head).toMatchObject({ hasMore: true, nextCursor: '2' });
  expect(head.items.map(row => row.sequence)).toEqual([3, 2]);
  for (const row of head.items) expect(row).toMatchObject({ text: '', attachmentIds: [], deleted: true, editedAt: null, revision: 1 });
  const tail = f.history(period.id, { before: Number(head.nextCursor) });
  expect(tail.items).toHaveLength(1);
  expect(tail.items[0]).toMatchObject({ text: 'published', revision: 2, deleted: false });
  expect(tail.items[0]).not.toHaveProperty('reactions');
  expect(f.history(period.id, { search: 'published' })).toEqual(tail);
  expect(f.history(period.id, { search: 'confidential' }).items).toEqual([]);
  for (const actor of [owner, other, { ...peer, scopeId: 'tenant:second' }, { ...peer, portal: true }, { ...peer, kind: 'external' },
    { ...peer, directEpochs: {}, relationshipEpochs: {} }]) {
    expect(f.query('history.messages', { actor, periodId: period.id })).toEqual(denied);
  }
  expect(f.query('history.periods', { actor: owner, query: { after: period.id } })).toEqual(denied);
  expect(f.query('history.messages', { actor: peer, periodId: period.id, query: { after: 0 } })).toMatchObject({ status: 422 });
  expect(f.query('history.periods', { actor: peer, query: { limit: 51 } })).toMatchObject({ status: 422 });
  expect(f.query('messages', { actor: peer, conversationId })).toEqual(denied);
  expect(f.query('typing', { actor: peer, id: conversationId })).toEqual(denied);
  expect(() => f.command('conversation.read', { actor: peer, id: conversationId, throughSequence: 1 })).toThrow();
  expect(() => f.command('message.send', { actor: peer, id: 'new', conversationId, text: 'new', maxMessageLength: 20000 })).toThrow();
}));

test('a former member receives edit invalidation only for messages on the retained page', () => fixture(f => {
  f.send('retained'); f.remove(1);
  const retained = { actorId: peer.id, retainedMessages: new Set(['retained']) };
  const notice = (result: unknown) => readMessagingCommitHint((result as { hint: unknown }).hint);
  expect(messagingHintMatches(notice(f.send('gap')), retained)).toBe(false);
  expect(messagingHintMatches(notice(f.edit('gap', 'later')), retained)).toBe(false);
  expect(messagingHintMatches(notice(f.command('message.react', {
    actor: other, conversationId, id: 'retained', emoji: '👍', selected: true,
  })), retained)).toBe(false);
  const edit = notice(f.edit('retained', 'changed'));
  expect(edit.recipientIds).not.toContain(peer.id);
  expect(messagingHintMatches(edit, retained)).toBe(true);
  expect(messagingHintMatches(edit, { actorId: peer.id })).toBe(false);
  expect(messagingHintMatches(edit, { actorId: peer.id, retainedMessages: new Set(['other']) })).toBe(false);
  expect(messagingHintMatches(edit, { actorId: owner.id, conversationId })).toBe(true);
}));

test('re-entry never exposes intervening messages, even with all-history admission, and removal revokes all periods', () => fixture(f => {
  f.send('before'); f.remove(1, owner); f.add(2, 'since-join');
  f.send('visible'); f.remove(3);
  const first = f.periods().items[0]!;
  expect(first).toMatchObject({ from: 2, through: 2 });
  f.send('gap'); f.add(4);
  expect(f.live().items).toEqual([]);
  expect(f.query('conversation', { actor: peer, id: conversationId })).toMatchObject({ value: { lastMessage: null, unreadCount: 0 } });
  expect(f.query('messages', { actor: peer, conversationId, query: { search: 'gap' } })).toMatchObject({ value: { items: [] } });
  expect(() => f.command('message.react', { actor: peer, id: 'gap', conversationId, emoji: '👍', selected: true })).toThrow();
  expect(f.history(first.id).items.map(row => row.text)).toEqual(['visible']);
  f.send('current');
  expect(f.live().items.map(row => row.text)).toEqual(['current']);
  expect(f.query('message', { actor: peer, conversationId, id: 'gap' })).toEqual(denied);
  f.remove(5);
  const head = f.periods({ limit: 1 }), tail = f.periods({ after: head.nextCursor, limit: 1 });
  expect(head.hasMore).toBe(true);
  expect(tail.hasMore).toBe(false);
  const both = [...head.items, ...tail.items];
  expect(both.map(row => row.from).sort()).toEqual([2, 4]);
  for (const row of both) expect(f.history(row.id).items.map(item => item.sequence)).toEqual([row.from]);
  f.add(6); f.remove(7, owner);
  const revoked = f.periods({ limit: 1 });
  expect(revoked).toEqual({ items: [], hasMore: true, nextCursor: head.nextCursor });
  expect(f.periods({ after: revoked.nextCursor })).toEqual({ items: [], hasMore: false, nextCursor: null });
  f.add(8);
  expect(f.live().items).toEqual([]);
  for (const row of both) expect(f.query('history.messages', { actor: peer, periodId: row.id })).toEqual(denied);
  f.remove(9);
  const empty = f.periods().items;
  expect(empty).toHaveLength(1);
  expect(empty[0]).toMatchObject({ from: 5, through: 4 });
  expect(f.history(empty[0]!.id).items).toEqual([]);
}));

test('historical files require the matching period, intact parent and current generation even after re-entry', () => fixture(f => {
  const metadata = { checksum: 'a'.repeat(64), sizeBytes: 128, mimeType: 'image/png' };
  const sendFile = (actor: typeof owner, id: string) => {
    f.command('attachment.allocate', { actor, conversationId, id, maxUploadBytes: 4096, input: { ...metadata, fileName: id + '.png' } });
    f.command('attachment.accept', { actor, conversationId, id, ...metadata });
    f.command('message.send', { actor, conversationId, id: 'parent-' + id, attachmentIds: [id], text: id, maxMessageLength: 20000 });
  };
  sendFile(peer, 'mine'); sendFile(owner, 'theirs');
  f.remove(1);
  const historyPeriodId = f.periods().items[0]!.id;
  const file = { actor: peer, conversationId, id: 'mine' };
  expect(f.query('attachment', file)).toEqual(denied);
  expect(f.query('attachment', { ...file, historyPeriodId })).toMatchObject({ ok: true, value: { id: file.id } });
  expect(f.query('attachment', { ...file, historyPeriodId, actor: other })).toEqual(denied);
  expect(f.query('attachment', { ...file, historyPeriodId, upload: true })).toEqual(denied);
  sendFile(owner, 'gap');
  expect(f.query('attachment', { ...file, historyPeriodId, id: 'gap' })).toEqual(denied);
  f.edit('parent-theirs', 'changed');
  expect(f.history(historyPeriodId).items[0]).toMatchObject({ deleted: true, attachmentIds: [] });
  expect(f.query('attachment', { ...file, historyPeriodId, id: 'theirs' })).toEqual(denied);
  f.add(2);
  expect(f.query('attachment', file)).toEqual(denied);
  expect(f.query('attachment', { ...file, upload: true })).toEqual(denied);
  expect(f.query('attachment', { ...file, historyPeriodId })).toMatchObject({ ok: true, value: { id: file.id } });
  f.remove(3, owner);
  expect(f.query('attachment', { ...file, historyPeriodId })).toEqual(denied);
}));

test('populated upgrade preserves existing grants but infers no voluntary reason for inactive rows', () => fixture(f => {
  expect(f.query('history.periods', { actor: other })).toEqual({ ok: true, value: { items: [], hasMore: false, nextCursor: null } });
  expect(f.live().items.map(row => row.text)).toEqual(['retained']);
  expect(() => f.remove(2)).toThrow();
  expect(f.periods().items).toEqual([]);
  f.remove(1);
  const period = f.periods().items[0]!;
  expect(f.history(period.id).items.map(row => row.text)).toEqual(['retained']);
  const plan = f.raw.query(`EXPLAIN QUERY PLAN SELECT id FROM messaging_history_periods INDEXED BY messaging_history_page
    WHERE scope_id=? AND participant_id=? AND (left_at,id)<(?,?) ORDER BY left_at DESC,id DESC LIMIT 51`)
    .all(peer.scopeId, peer.id, period.leftAt, period.id);
  expect(JSON.stringify(plan)).toContain('INDEX messaging_history_page');
  expect(JSON.stringify(plan)).not.toMatch(/SCAN|TEMP B-TREE/);
}, true));
