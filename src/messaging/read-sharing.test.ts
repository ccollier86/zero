/** Prove bounded direct read evidence and fail-closed SDK projections with isolated synthetic identities. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlatformSQLiteService } from '../persistence';
import { DatabaseRuntime } from '../databases/database-runtime';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession } from '../databases/database-read-query-capability';
import { runDatabaseRealmCommand, runDatabaseRealmQuery } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import { assertMessagingReadSharing, assertMessagingReadTime } from '../frontend/client/messaging-response';
import { messagingRealm } from './realm';
import { memberKey } from './realm-model';
import { READ_COVERAGE_SQL } from './read-sharing';

const alice = { scopeId: 'application', id: 'alice', kind: 'user', staff: false };
const bob = { ...alice, id: 'bob' }, id = 'direct';

/** Use an isolated file so SQLite runs the actual index migrations as well as declaring the tables. */
function fixture(path: string) {
  const runtime = DatabaseRuntime.open({ id: 'read-sharing', role: 'named', sqlite: createPlatformSQLiteService({ mode: 'file', path }),
    ownsSQLite: true, migrations: messagingRealm.migrations, tables: messagingRealm.tables, migrate: true, migrationLog() {} });
  const raw = runtime.db.getRawDatabase();
  /** Give every independent command a unique synthetic intent. */
  const write = (name: string, input: object) => runDatabaseRealmCommand(messagingRealm, runtime.db, 'messaging.' + name,
    { requestId: crypto.randomUUID(), ...input } as DatabaseSerializableValue);
  /** Request a sender's evidence through the real actor membership and visibility checks. */
  const read = (messageId: string, actor = alice) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(raw), context =>
    runDatabaseRealmQuery(messagingRealm, context, 'messaging.conversation.read-time', { actor, id, messageId }));
  return { runtime, raw, write, read };
}

/** Close the fixture before retiring its own temporary database, even if a check fails. */
function withFixture(check: (value: ReturnType<typeof fixture>) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'zero-messaging-read-sharing-'));
  try {
    const value = fixture(join(directory, 'private.db'));
    try { check(value); } finally { value.runtime.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('the first covering acknowledgment uses an index and a later slot cannot fill an evicted range', () => {
  withFixture(({ raw, write, read }) => {
    write('conversation.create', { actor: alice, id, kind: 'direct', title: '', userIds: [bob.id], contactsOnly: false, maxParticipants: 100 });
    for (const actor of [alice, bob]) write('conversation.set-read-sharing', { actor, id, enabled: true, expectedRevision: 0 });
    for (let throughSequence = 1; throughSequence <= 1025; throughSequence++) {
      write('message.send', { actor: alice, conversationId: id, id: 'sent-' + throughSequence, text: 'Synthetic', maxMessageLength: 20000 });
      write('conversation.read', { actor: bob, id, throughSequence });
      if (throughSequence === 1024) expect(read('sent-1')).toEqual({ ok: true, value: { peerId: bob.id, readAt: expect.any(Number) } });
    }
    expect(raw.query('SELECT count(*) AS n FROM messaging_read_events').get()).toEqual({ n: 1024 });
    expect(read('sent-1')).toEqual({ ok: true, value: { readAt: null } });
    expect(read('sent-2')).toEqual({ ok: true, value: { peerId: bob.id, readAt: expect.any(Number) } });
    expect(read('sent-1025')).toEqual({ ok: true, value: { peerId: bob.id, readAt: expect.any(Number) } });
    const plan = raw.query<{ detail: string }, [string, string, number]>('EXPLAIN QUERY PLAN ' + READ_COVERAGE_SQL)
      .all(alice.scopeId, memberKey(id, bob.id), 2).map(row => row.detail).join(' ');
    expect(plan).toContain('INDEX messaging_read_coverage');
    expect(plan).not.toMatch(/SCAN|TEMP B-TREE/);
  });
}, 15_000);

test('a blocked peer, a lost grant or a changed scope never exposes a retained timestamp', () => {
  withFixture(({ runtime, write, read }) => {
    write('conversation.create', { actor: alice, id, kind: 'direct', title: '', userIds: [bob.id], contactsOnly: false, maxParticipants: 2 });
    for (const actor of [alice, bob]) write('conversation.set-read-sharing', { actor, id, enabled: true, expectedRevision: 0 });
    write('message.send', { actor: alice, conversationId: id, id: 'sent', text: 'Synthetic', maxMessageLength: 20000 });
    write('conversation.read', { actor: bob, id, throughSequence: 1 });
    expect(read('sent')).toEqual({ ok: true, value: { peerId: bob.id, readAt: expect.any(Number) } });
    const denied = { ok: false, code: 'MESSAGING_NOT_FOUND', status: 404 };
    expect(read('sent', { ...alice, scopeId: 'tenant:other' })).toEqual(denied);
    expect(read('sent', { ...alice, id: 'staff', staff: true })).toEqual(denied);
    write('contact', { actor: bob, userId: alice.id, action: 'block' });
    expect(read('sent')).toEqual({ ok: true, value: { readAt: null } });
    runtime.db.update('messaging_members', memberKey(id, bob.id), { active: 0 });
    expect(read('sent')).toEqual(denied);
  });
});

test('SDK rejects malformed preferences, extra peer metadata and unusable read instants', () => {
  for (const value of [null, {}, { enabled: false, mutual: true, revision: 0 }, { enabled: 'yes', mutual: false, revision: 1 },
    { enabled: true, mutual: true, revision: -1 }, { enabled: false, mutual: false, revision: 0, peerEnabled: true }]) {
    expect(() => assertMessagingReadSharing(value)).toThrow('Invalid messaging response');
  }
  for (const value of [{}, { readAt: 'now' }, { readAt: NaN }, { readAt: -1 }, { readAt: Number.MAX_SAFE_INTEGER },
    { readAt: null, peerId: 'extra' }]) expect(() => assertMessagingReadTime(value)).toThrow('Invalid messaging response');
});
