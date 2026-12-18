/** End-to-end managed Guardian, native HTTP, SDK, private Fabric/logging actors and restart. Only disposable synthetic identities. */
import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../frontend/server/app-factory';
import { createClient } from '../frontend/client/sdk';
import type { Client, FetchInit } from '../frontend/client/sdk';
import { createMessagingClient } from '../frontend/client/messaging-client';
import { createLoggingClient } from '../frontend/client/logging-client';
import { MemoryEventStore } from '../observability/memory-event-store';
import type { AppConfig } from '../frontend/server/types';
import { defineEndpoint, defineZeroPlugin } from '../frontend/server/server-extensions';
import type { ServerRouteServices } from '../frontend/server/server-services';
import { messagingTypingSocket } from './test-support/typing-socket';
import { messagingTypingRoom } from './typing-topic';
import { applicationServiceDataScope } from '../auth/service-data-scope';
import { AuthError } from '../auth/types';
const PASSWORD = 'Synthetic-messaging-password-123';
type TestClient = Pick<Client, 'register' | 'login' | 'messaging' | 'logging' | 'fetch' | 'disconnect' | 'user'>;
/** Another actual native HTTP identity, not a second forbidden global browser Client singleton. */
function peer(origin: string): TestClient {
  let token: string | null = null, user: Client['user'] = null;
  const call = async <T>(path: string, init: FetchInit = {}): Promise<T> => {
    const headers = new Headers(init.headers as HeadersInit); if (token) headers.set('Authorization', 'Bearer ' + token);
    const body = init.body === undefined ? undefined : JSON.stringify(init.body); if (body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await fetch(origin + path, { method: init.method, body, signal: init.signal, headers });
    if (!response.ok) { const failure = await response.json() as { code?: string }; throw Object.assign(new Error('Synthetic peer HTTP request was rejected.'), { status: response.status, code: failure.code }); }
    return init.json === false ? response as T : await response.json() as T;
  };
  const messaging = createMessagingClient(call, async (path, init) => { const headers = new Headers(init.headers); if (token) headers.set('Authorization', 'Bearer ' + token); return fetch(origin + path, { ...init, headers }); }), logging = createLoggingClient(call);
  const authenticate = async (path: string, body: unknown) => { const result = await call<any>(path, { method: 'POST', body }); token = result.accessToken; user = result.user; return result; };
  return { messaging, logging, fetch: call, get user() { return user; }, register: input => authenticate('/auth/register', input), login: (username, password) => authenticate('/auth/login', { username, password }), disconnect() { messaging.clear(); logging.clear(); token = null; user = null; } };
}
async function fixture(compliance = false, history: 'all' | 'since-join' = 'all', providerBaseURL?: string, notifications = false, overrides: Pick<Partial<AppConfig>, 'messaging' | 'auth' | 'tables'> = {}, website = false, ownedRoot?: string) {
  const root = ownedRoot ?? await mkdtemp(join(tmpdir(), 'zero-messaging-managed-')); await mkdir(join(root, 'app'));
  let zero!: ServerRouteServices;
  const diagnostics = new MemoryEventStore();
  const reservation = website ? Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, { status: 503 }) }) : null, reservedPort = reservation?.port ?? 0;
  const configuration: AppConfig = { projectRoot: root, db: { mode: 'file', path: join(root, 'app.db'), synchronous: 'FULL' }, systemDb: { mode: 'file', path: join(root, 'system.db'), synchronous: 'FULL' }, tables: {},
    auth: { bootstrap: 'public' }, messaging: { support: {}, history, ...(notifications ? { notifications: { path: '/app/messages' } } : {}),
      ...(providerBaseURL ? { assistant: { model: 'synthetic/chat', timeoutMs: 30000 }, jobs: { concurrency: 2 } } : {}) }, logging: { preset: compliance ? 'compliance' : 'detailed', rootDirectory: join(root, 'logs') },
    appDir: join(root, 'app'), outDir: join(root, 'out'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
    themeFoundation: 'legacy', frontendBuild: { version: 1, frontend: { themeFoundation: 'legacy', plugins: {} }, pluginIdentities: {} },
    workflows: providerBaseURL || notifications ? {} : false, email: false,
    ai: providerBaseURL ? { autoDetect: false, providers: { synthetic: { type: 'openai-compatible', apiKey: 'synthetic-local-key', baseURL: providerBaseURL } } } : false,
    vector: false, pdf: false, kv: false, stateSync: false, observability: { console: false, endpoint: false, store: diagnostics },
    serverResourcesDir: false, serverPluginsDir: false, serverMiddlewareDir: false, serverEndpointsDir: false, serverRoutesDir: false,
    serverExtensions: [defineZeroPlugin({ name: 'messaging-fixture', setup(context) { zero = context.zero; } }), defineEndpoint({ method: 'GET', path: '/proof/messaging', auth: 'user', handler: ({ zero }) => zero.messaging!.capabilities() })],
    ...overrides,
  };
  if (website) configuration.messaging = { ...configuration.messaging as object, support: { entries: { website: { origin: 'http://127.0.0.1:' + reservedPort } } } };
  let app = await createApp(configuration); await reservation?.stop(true);
  const listen = () => { app.listen({ hostname: '127.0.0.1', port: reservedPort }); return 'http://127.0.0.1:' + app.server!.port; };
  let origin: string;
  try { origin = listen(); } catch (error) { await app.stop(true); throw error; }
  const client = () => createClient({ url: origin, auth: true, autoConnect: false });
  return { root, diagnostics, configuration, client, peer: () => peer(origin), get zero() { return zero; }, get origin() { return origin; }, async restart() { await app.stop(true); app = await createApp(configuration); origin = listen(); }, async close() { await app.stop(true); } };
}
async function enroll(client: TestClient, name: string) {
  await client.register({ username: name, email: name + '@example.test', password: PASSWORD });
  const policy = await client.logging.collectionPolicy(); if (policy.delivery) await client.logging.observe([], { policyVersion: policy.delivery.policyVersion });
}

test('selected mentions require exact current names and membership across HTTP, Guardian and the SDK', async () => {
  const f = await fixture(), alice = f.client(), bob = f.peer(), carol = f.peer();
  try {
    await enroll(alice, 'mention-alice'); await enroll(bob, 'mention-bob'); await enroll(carol, 'mention-carol');
    const { conversations, messages } = alice.messaging, userId = bob.user!.userId;
    const { id } = await conversations.create({ kind: 'direct', userIds: [userId] }, { requestId: 'direct' });
    const eligible = async () => (await conversations.people(id)).items.filter(row => row.mentionable).map(row => row.id);
    expect((await alice.messaging.capabilities()).mentions).toBe(true);
    expect(await eligible()).toEqual([userId]);
    await expect(carol.messaging.conversations.people(id)).rejects.toMatchObject({ status: 404 });
    const label = '@mention-bob', text = '🚲 ' + label + '!';
    const mention = { userId, start: text.indexOf('@'), length: label.length }, mentions = [mention];
    const plain = await messages.send(id, { text }, { requestId: 'text-only' });
    expect(plain.mentions).toBeUndefined();
    expect((await messages.send(id, { text, mentions: [] }, { requestId: 'text-only' })).id).toBe(plain.id);
    const selected = () => messages.send(id, { text, mentions }, { requestId: 'selected' });
    const sent = await selected();
    expect(sent.mentions).toEqual(mentions);
    expect((await selected()).id).toBe(sent.id);
    await expect(messages.send(id, { text }, { requestId: 'selected' })).rejects.toMatchObject({ status: 409 });
    expect((await bob.messaging.messages.get(id, sent.id)).mentions).toEqual(mentions);
    expect((await bob.messaging.messages.list(id)).items.find(row => row.id === sent.id)?.mentions).toEqual(mentions);
    expect((await bob.messaging.messages.list(id, { search: 'bob' })).items.find(row => row.id === sent.id)?.mentions).toEqual(mentions);
    expect((await conversations.get(id)).lastMessage?.mentions).toBeUndefined();
    for (const [index, input] of [
      { text: text.replace('bob', 'rob'), mentions }, { text, mentions: [{ ...mention, userId: alice.user!.userId }] },
      { text, mentions: [{ ...mention, userId: carol.user!.userId }] }, { text, mentions: [mention, mention] },
      { text, mentions: [{ ...mention, start: mention.start - 1 }] }, { text, mentions, visibility: 'staff' as const },
    ].entries()) await expect(messages.send(id, input, { requestId: 'invalid-' + index })).rejects.toMatchObject({ status: 422 });
    expect((await messages.edit(id, sent.id, sent.revision, text + ' edited', { requestId: 'edit' })).mentions).toBeUndefined();
    expect((await bob.messaging.messages.get(id, sent.id)).mentions).toBeUndefined();
    const second = await messages.send(id, { text, mentions }, { requestId: 'second' });
    expect((await messages.remove(id, second.id, second.revision, { requestId: 'remove' })).mentions).toBeUndefined();
    const help = await bob.messaging.support.open({}, { requestId: 'support' });
    expect((await bob.messaging.conversations.people(help.id)).items.some(row => row.mentionable)).toBe(false);
    await expect(bob.messaging.messages.send(help.id, { text: '@mention-alice',
      mentions: [{ userId: alice.user!.userId, start: 0, length: '@mention-alice'.length }] }, { requestId: 'unsupported' }))
      .rejects.toMatchObject({ status: 422 });
    await bob.messaging.contacts.block(alice.user!.userId, { requestId: 'block' });
    expect(await eligible()).toEqual([]);
    await expect(messages.send(id, { text, mentions }, { requestId: 'blocked' })).rejects.toMatchObject({ status: 422 });
    await bob.messaging.contacts.unblock(alice.user!.userId, { requestId: 'unblock' });
    expect(await eligible()).toEqual([userId]);
    f.zero.auth.store!.updateUser(userId, { status: 'suspended' });
    expect(await eligible()).toEqual([]);
    await expect(messages.send(id, { text, mentions }, { requestId: 'suspended' })).rejects.toMatchObject({ status: 404 });
  } finally {
    alice.disconnect(); bob.disconnect(); carol.disconnect();
    await f.close(); await rm(f.root, { recursive: true, force: true });
  }
}, 60000);

test('direct read sharing requires two current opt-ins and one actual, retained server acknowledgment', async () => {
  const f = await fixture();
  const alice = f.client(), bob = f.peer(), carol = f.peer();
  try {
    await enroll(alice, 'reads-alice'); await enroll(bob, 'reads-bob'); await enroll(carol, 'reads-carol');
    const a = alice.messaging.conversations, b = bob.messaging.conversations;
    expect((await alice.messaging.capabilities()).readSharing).toBe(true);
    const direct = await a.create({ kind: 'direct', userIds: [bob.user!.userId] }, { requestId: 'direct' });
    const id = direct.id;
    const group = await a.create({ kind: 'group', userIds: [bob.user!.userId] }, { requestId: 'group' });
    const off = { enabled: false, mutual: false, revision: 0 };
    const unavailable = { readAt: null };
    /** Send one real message on the native route with an independent intent identity. */
    const send = (text: string) => alice.messaging.messages.send(id, { text }, { requestId: text });
    expect(await a.readSharing(id)).toEqual(off);
    await expect(a.readSharing(group.id)).rejects.toMatchObject({ status: 404 });
    await expect(a.setReadSharing(group.id, true, 0, { requestId: 'group-choice' })).rejects.toMatchObject({ status: 404 });
    await expect(carol.messaging.conversations.readSharing(id)).rejects.toMatchObject({ status: 404 });
    await expect(a.setReadSharing(id, 'true' as never, 0, { requestId: 'bad-choice' })).rejects.toMatchObject({ status: 422 });
    await expect(bob.fetch('/api/messaging/conversations/' + id + '/read', { method: 'POST',
      headers: { 'Idempotency-Key': 'spoofed' }, body: { throughSequence: 0, readAt: Date.now() } })).rejects.toMatchObject({ status: 422 });
    const first = await send('before');
    await b.markRead(id, first.sequence, { requestId: 'old-mark' });
    expect(await a.readTime(id, first.id)).toEqual(unavailable);
    expect(await a.setReadSharing(id, true, 0, { requestId: 'alice-on' })).toEqual({ enabled: true, mutual: false, revision: 1 });
    expect(await alice.messaging.receipt('alice-on')).toMatchObject({ operation: 'read-sharing', resourceId: id });
    expect(await b.readSharing(id)).toEqual(off);
    expect((await b.get(id)).revision).toBe(direct.revision);
    const waiting = await send('while-waiting');
    expect(await b.setReadSharing(id, true, 0, { requestId: 'bob-on' })).toEqual({ enabled: true, mutual: true, revision: 1 });
    const one = await send('after'), two = await send('after-two'), three = await send('after-three');
    expect(await a.readTime(id, one.id)).toEqual(unavailable);
    const earliest = Date.now();
    await b.markRead(id, three.sequence, { requestId: 'mark' });
    const latest = Date.now();
    const proof = await a.readTime(id, one.id);
    expect(proof.readAt).toBeGreaterThanOrEqual(earliest);
    expect(proof.readAt).toBeLessThanOrEqual(latest);
    expect(await a.readTime(id, two.id)).toEqual(proof);
    expect(await a.readTime(id, first.id)).toEqual(unavailable);
    expect(await a.readTime(id, waiting.id)).toEqual(unavailable);
    expect(await b.readTime(id, one.id)).toEqual(unavailable);
    await expect(carol.messaging.conversations.readTime(id, one.id)).rejects.toMatchObject({ status: 404 });
    await b.markRead(id, three.sequence, { requestId: 'mark' });
    await b.markRead(id, two.sequence, { requestId: 'lower' });
    expect(await a.readTime(id, one.id)).toEqual(proof);
    await alice.messaging.messages.edit(id, two.id, two.revision, 'Edited synthetic text', { requestId: 'edit' });
    await alice.messaging.messages.remove(id, three.id, three.revision, { requestId: 'remove' });
    expect(await a.readTime(id, two.id)).toEqual(unavailable);
    expect(await a.readTime(id, three.id)).toEqual(unavailable);
    const revision = (await a.get(id)).revision;
    const revoked = await b.setReadSharing(id, false, 1, { requestId: 'bob-off' });
    expect(revoked).toEqual({ enabled: false, mutual: false, revision: 2 });
    expect((await a.get(id)).revision).toBeGreaterThan(revision);
    expect(await a.readTime(id, one.id)).toEqual(unavailable);
    expect(await b.setReadSharing(id, true, 0, { requestId: 'bob-on' })).toEqual(revoked);
    await expect(b.setReadSharing(id, true, 1, { requestId: 'stale' })).rejects.toMatchObject({ status: 409 });
    await expect(b.setReadSharing(id, true, 2, { requestId: 'bob-off' })).rejects.toMatchObject({ status: 409 });
    const during = await send('after-withdrawal');
    await b.setReadSharing(id, true, 2, { requestId: 'bob-resume' });
    const next = await send('new-consent');
    await b.markRead(id, next.sequence, { requestId: 'new-mark' });
    expect(await a.readTime(id, during.id)).toEqual(unavailable);
    expect(await a.readTime(id, one.id)).toEqual(unavailable);
    expect((await a.readTime(id, next.id)).readAt).toBeNumber();
    f.zero.auth.store!.updateUser(bob.user!.userId, { status: 'suspended' });
    expect(await a.readTime(id, next.id)).toEqual(unavailable);
    expect(await a.readSharing(id)).toEqual({ enabled: true, mutual: false, revision: 1 });
    await a.setReadSharing(id, false, 1, { requestId: 'alice-off' });
    expect(await a.readTime(id, next.id)).toEqual(unavailable);
    await expect(a.setReadSharing(id, true, 2, { requestId: 'suspended-peer' })).rejects.toMatchObject({ status: 404 });
    await f.zero.logging!.flush();
    const audit = await alice.logging.page('audit', { family: 'communications', action: 'messaging.read.time.prepared' });
    expect(audit.events.some(row => row.event.target?.id === id && row.event.outcome === 'succeeded')).toBe(true);
    expect(JSON.stringify(audit)).not.toContain('new-consent');
  } finally {
    alice.disconnect(); bob.disconnect(); carol.disconnect();
    await f.close(); await rm(f.root, { recursive: true, force: true });
  }
}, 90_000);

test('an open past group drops edits and deletions promptly while the reader is no longer a member', async () => {
  const f = await fixture(), owner = f.client(), reader = f.peer();
  let stop: (() => void) | undefined;
  try {
    await enroll(owner, 'history-owner'); await enroll(reader, 'history-reader');
    const id = reader.user!.userId;
    const group = await owner.messaging.conversations.create({ kind: 'group', userIds: [id] }, { requestId: 'history-create' });
    const messages = owner.messaging.messages;
    const first = await messages.send(group.id, { text: 'Retained first' }, { requestId: 'history-first' });
    const next = await messages.send(group.id, { text: 'Retained second' }, { requestId: 'history-second' });
    await reader.messaging.conversations.removeParticipant(group.id, group.revision, id, { requestId: 'history-leave' });
    const period = (await reader.messaging.historyPeriods.list()).items[0]!;
    await expect(reader.messaging.historyPeriods.messages(period.id, { shared: 'links' } as never)).rejects.toMatchObject({ status: 422 });
    const pages: string[][] = [], errors: unknown[] = [];
    let changed = Promise.withResolvers<void>();
    // Stay below the stream's periodic recheck to prove real commit invalidation.
    const wait = async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([changed.promise, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Past group did not refresh after a visible change.')), 3000);
        })]);
        changed = Promise.withResolvers<void>();
      } finally { clearTimeout(timeout); }
    };
    stop = reader.messaging.watchHistoryMessages!(period.id, page => {
      pages.push(page.items.map(item => item.text)); changed.resolve();
    }, { query: { search: 'retained', limit: 1 }, onError: error => errors.push(error) });
    await wait();
    await messages.send(group.id, { text: 'Retained in gap' }, { requestId: 'history-gap' });
    await messages.edit(group.id, next.id, next.revision, 'Retained edit outside period', { requestId: 'history-edit' });
    await wait();
    await messages.remove(group.id, first.id, first.revision, { requestId: 'history-remove' });
    await wait();
    expect(pages).toEqual([['Retained second'], ['Retained first'], []]);
    expect(errors).toEqual([]);
  } finally {
    stop?.(); owner.disconnect(); reader.disconnect();
    await f.close(); await rm(f.root, { recursive: true, force: true });
  }
}, 90000);

test('People shortcuts atomically reopen current directs and preserve legacy creation, blocks and archives', async () => {
  const f = await fixture(), alice = f.client(), bob = f.peer();
  try {
    await enroll(alice, 'people-alice'); await enroll(bob, 'people-bob');
    expect((await alice.messaging.capabilities()).reuseMatchingDirect).toBe(true);
    const a = alice.user!.userId, b = bob.user!.userId;
    const input = { userIds: [b], reuseMatchingDirect: true };
    const [first, reverse] = await Promise.all([
      alice.messaging.conversations.create(input, { requestId: 'open-bob' }),
      bob.messaging.conversations.create({ ...input, userIds: [a] }, { requestId: 'open-alice' }),
    ]);
    expect(first.id).toBe(reverse.id);
    expect((await alice.messaging.conversations.list()).items).toHaveLength(1);
    expect((await bob.messaging.receipt('open-alice'))?.resourceId).toBe(first.id);
    await expect(alice.messaging.conversations.create({ ...input, reuseMatchingDirect: false }, { requestId: 'open-bob' })).rejects.toMatchObject({ status: 409 });
    await expect(alice.messaging.conversations.create({ ...input, reuseMatchingDirect: 1 as never }, { requestId: 'bad-flag' })).rejects.toMatchObject({ status: 422 });
    await expect(alice.messaging.conversations.create({ ...input, kind: 'group' }, { requestId: 'wrong-kind' })).rejects.toMatchObject({ status: 422 });
    await bob.messaging.contacts.block(a, { requestId: 'block-alice' });
    await expect(alice.messaging.conversations.create(input, { requestId: 'blocked' })).rejects.toMatchObject({ status: 409 });
    await expect(alice.messaging.conversations.create(input, { requestId: 'open-bob' })).rejects.toThrow();
    await bob.messaging.contacts.unblock(a, { requestId: 'unblock-alice' });
    expect((await alice.messaging.conversations.create(input, { requestId: 'reopened' })).id).toBe(first.id);
    const owner = first.participants.find(person => person.role === 'owner')!.id === a ? alice : bob;
    await owner.messaging.conversations.archive(first.id, first.revision, true, { requestId: 'archive-original' });
    await expect(alice.messaging.conversations.create(input, { requestId: 'open-bob' })).rejects.toThrow();
    const fresh = await alice.messaging.conversations.create(input, { requestId: 'after-archive' });
    expect(fresh.id).not.toBe(first.id);
    const legacy = await alice.messaging.conversations.create({ userIds: [b] }, { requestId: 'legacy-open' });
    expect(legacy.id).not.toBe(fresh.id);
    expect((await alice.messaging.conversations.list({ archived: true })).items.map(row => row.id)).toEqual([first.id]);
  } finally { alice.disconnect(); bob.disconnect(); await f.close(); }
}, 90000);

test('shared candidates follow current visibility, message edits, deletion and live cursor direction', async () => {
  const f = await fixture(false, 'since-join'), alice = f.client(), bob = f.peer(), carol = f.peer();
  let stop: (() => void) | undefined;
  try {
    await enroll(alice, 'shared-alice'); await enroll(bob, 'shared-bob'); await enroll(carol, 'shared-carol');
    expect((await bob.messaging.capabilities()).sharedItems).toBe(true);
    const group = await alice.messaging.conversations.create({ kind: 'group', userIds: [bob.user!.userId] }, { requestId: 'shared-group' });
    const messages = alice.messaging.messages, id = group.id, read = bob.messaging.messages;
    const first = await messages.send(id, { text: 'One HTTP://one.example.test' }, { requestId: 'one' });
    await messages.send(id, { text: 'Ordinary text' }, { requestId: 'plain' });
    const email = await messages.send(id, { text: 'Email user@example.test' }, { requestId: 'email' });
    const recent = await messages.send(id, { text: 'www.example.test' }, { requestId: 'recent' });
    const head = await read.list(id, { shared: 'links', limit: 1 });
    expect(head.items.map(row => row.id)).toEqual([recent.id]);
    expect(head.nextCursor).toBe(String(recent.sequence));
    expect((await read.list(id, { shared: 'links', before: recent.sequence })).items.map(row => row.id)).toEqual([first.id]);
    expect((await read.list(id, { shared: 'links', after: 0 })).items.map(row => row.id)).toEqual([first.id, recent.id]);
    expect((await read.list(id, { shared: 'emails' })).items.map(row => row.id)).toEqual([email.id]);
    await expect(read.list(id, { shared: 'links', search: 'one' })).rejects.toMatchObject({ status: 422 });
    await expect(read.list(id, { shared: 'all' as never })).rejects.toMatchObject({ status: 422 });
    await expect(carol.messaging.messages.list(id, { shared: 'links' })).rejects.toMatchObject({ status: 404 });
    const updated = await alice.messaging.conversations.addParticipant(id, group.revision, carol.user!.userId, { requestId: 'since-join' });
    expect((await carol.messaging.messages.list(id, { shared: 'links', after: 0 })).items).toEqual([]);
    const pages: string[][] = [];
    stop = bob.messaging.watchMessages(id, page => pages.push(page.items.map(row => row.id)), { query: { shared: 'links' } });
    const wait = async (count: number) => {
      const deadline = Date.now() + 5000;
      while (pages.length < count && Date.now() < deadline) await Bun.sleep(20);
      expect(pages.length).toBe(count);
    };
    await wait(1);
    await messages.edit(id, first.id, first.revision, 'Plain edit', { requestId: 'edit' });
    await wait(2);
    await messages.remove(id, recent.id, recent.revision, { requestId: 'delete' });
    await wait(3);
    expect(pages).toEqual([[recent.id, first.id], [recent.id], []]);
    stop(); stop = undefined;
    await alice.messaging.conversations.removeParticipant(id, updated.revision, bob.user!.userId, { requestId: 'remove-reader' });
    await expect(read.list(id, { shared: 'emails' })).rejects.toMatchObject({ status: 404 });
  } finally { stop?.(); alice.disconnect(); bob.disconnect(); carol.disconnect(); await f.close(); }
}, 90000);

test('exact group reuse through the native SDK preserves the original roster, title, receipts and departure boundary', async () => {
  const f = await fixture(false, 'since-join', undefined, false, { messaging: { history: 'since-join', support: false } });
  const alice = f.client(), bob = f.peer(), carol = f.peer();
  try {
    await enroll(alice, 'match-alice'); await enroll(bob, 'match-bob'); await enroll(carol, 'match-carol');
    expect((await alice.messaging.capabilities()).reuseMatchingGroup).toBe(true);
    const a = alice.user!.userId, b = bob.user!.userId, c = carol.user!.userId;
    const create = { kind: 'group' as const, userIds: [b, c], title: 'Retained title', reuseMatchingGroup: true };
    const first = await alice.messaging.conversations.create(create, { requestId: 'open-trio' });
    const reordered = { ...create, userIds: [c, b] };
    expect((await alice.messaging.conversations.create(reordered, { requestId: 'open-trio' })).id).toBe(first.id);
    const existing = await bob.messaging.conversations.create({ ...create, title: 'Different title', userIds: [c, a] }, { requestId: 'reuse-trio' });
    expect(existing).toMatchObject({ id: first.id, title: first.title, revision: first.revision, updatedAt: first.updatedAt });
    expect((await bob.messaging.receipt('reuse-trio'))?.resourceId).toBe(first.id);
    await expect(alice.messaging.conversations.create({ ...create, reuseMatchingGroup: false }, { requestId: 'open-trio' })).rejects.toMatchObject({ status: 409 });
    await expect(alice.messaging.conversations.create({ ...create, kind: 'direct', userIds: [b] }, { requestId: 'direct-flag' })).rejects.toMatchObject({ status: 422 });
    await expect(alice.messaging.conversations.create({ ...create, reuseMatchingGroup: 'true' as never }, { requestId: 'malformed-flag' })).rejects.toMatchObject({ status: 422 });
    await alice.messaging.messages.send(first.id, { text: 'Retained synthetic message' }, { requestId: 'send-original' });
    const transfer = await alice.messaging.conversations.transferOwnership(first.id, first.revision, b, { requestId: 'transfer' });
    expect((await carol.messaging.conversations.create({ ...create, userIds: [b, a] }, { requestId: 'after-transfer' })).id).toBe(first.id);
    await alice.messaging.conversations.removeParticipant(first.id, transfer.revision, a, { requestId: 'leave' });
    await expect(alice.messaging.conversations.get(first.id)).rejects.toMatchObject({ status: 404 });
    await expect(bob.messaging.conversations.create({ ...create, title: 'Different title', userIds: [c, a] }, { requestId: 'reuse-trio' })).rejects.toThrow();
    expect((await bob.messaging.receipt('reuse-trio'))?.resourceId).toBe(first.id);
    expect((await bob.messaging.messages.list(first.id)).items).toHaveLength(1);
    const pair = await carol.messaging.conversations.create({ ...create, userIds: [b] }, { requestId: 'remaining-pair' });
    expect(pair.id).toBe(first.id);
    expect((await carol.messaging.messages.list(pair.id)).items).toHaveLength(1);
    const fresh = await alice.messaging.conversations.create(reordered, { requestId: 'new-trio' });
    expect(fresh.id).not.toBe(first.id);
    expect((await alice.messaging.messages.list(fresh.id)).items).toHaveLength(0);
    await expect(bob.messaging.conversations.archive(fresh.id, fresh.revision, true, { requestId: 'cannot-archive' })).rejects.toMatchObject({ status: 403 });
    await alice.messaging.conversations.archive(fresh.id, fresh.revision, true, { requestId: 'archive' });
    const [fromBob, fromCarol] = await Promise.all([
      bob.messaging.conversations.create({ ...create, userIds: [a, c] }, { requestId: 'concurrent-bob' }),
      carol.messaging.conversations.create({ ...create, userIds: [a, b] }, { requestId: 'concurrent-carol' }),
    ]);
    expect(fromBob.id).toBe(fromCarol.id);
    expect([first.id, fresh.id]).not.toContain(fromBob.id);
    const added = await bob.messaging.conversations.addParticipant(first.id, pair.revision, a, { requestId: 'rejoin' });
    expect((await alice.messaging.conversations.create(create, { requestId: 'after-add' })).id).toBe(added.id);
    expect((await alice.messaging.messages.list(first.id)).items).toHaveLength(0);
    const separate = await alice.messaging.conversations.create({ kind: 'group', userIds: [b, c] }, { requestId: 'separate' });
    expect(separate.id).not.toBe(added.id);
  } finally {
    alice.disconnect(); bob.disconnect(); carol.disconnect();
    await f.close(); await rm(f.root, { recursive: true, force: true });
  }
}, 90000);

test('application relationship policy enforces house moves, direct recipients, and fresh admission history across the native messaging workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'zero-messaging-house-'));
  const owner = { project: 'zero-platform', synthetic: true, runId: crypto.randomUUID(), pid: process.pid };
  const marker = join(root, '.fixture-owner.json');
  await writeFile(marker, JSON.stringify(owner));
  let f: Awaited<ReturnType<typeof fixture>> | undefined;
  const clients: TestClient[] = [];
  const acceptedAudiences: string[][] = [];
  let stop: (() => void) | undefined;
  let residentId = '', firstStaffId = '', secondStaffId = '';
  try {
    f = await fixture(false, 'all', undefined, true, {
      auth: { bootstrap: 'public', userProfile: { avatars: true } },
      tables: { fixture_house: { id: 'TEXT PRIMARY KEY', placement: 'TEXT NOT NULL' } },
      messaging: { notifications: { path: '/messages', onAccepted(notice, delivery) {
        acceptedAudiences.push(notice.userIds.filter(delivery.isCurrentRecipient));
      } }, relationships: ({ db }) => {
        const placement = db.get('fixture_house', 'resident')?.placement;
        if (!placement || !residentId || !firstStaffId || !secondStaffId) return { direct: [], groups: [] };
        const atSecond = placement === 'second-admission';
        const epoch = String(placement);
        return { direct: [{ users: [residentId, atSecond ? secondStaffId : firstStaffId], epoch }],
          groups: [
            { id: 'house-one', name: 'First house', members: [{ id: firstStaffId, epoch: 'first-assignment' }, ...(atSecond ? [] : [{ id: residentId, epoch }])] },
            { id: 'house-two', name: 'Second house', members: [{ id: secondStaffId, epoch: 'second-assignment' }, ...(atSecond ? [{ id: residentId, epoch }] : [])] },
          ] };
      } },
    }, false, root);
    const firstStaff = f.client(), resident = f.peer(), secondStaff = f.peer();
    clients.push(firstStaff, resident, secondStaff);
    await enroll(firstStaff, 'house-first-staff');
    await enroll(resident, 'house-resident');
    await enroll(secondStaff, 'house-second-staff');
    firstStaffId = firstStaff.user!.userId;
    residentId = resident.user!.userId;
    secondStaffId = secondStaff.user!.userId;
    f.zero.db.createStrict('fixture_house', { id: 'resident', placement: 'first-admission' });
    expect((await resident.messaging.capabilities()).reuseMatchingGroup).toBeUndefined();
    expect((await resident.messaging.capabilities()).reuseMatchingDirect).toBe(true);

    const directory = (await resident.messaging.directory()).items;
    expect(directory.map(item => item.id)).toEqual([firstStaffId]);
    expect(directory[0]?.avatarUrl).toBeNull();
    await expect(resident.messaging.conversations.create({ userIds: [secondStaffId] }, { requestId: 'outside-dm' })).rejects.toMatchObject({ status: 404 });
    await expect(resident.messaging.conversations.create({ kind: 'group', userIds: [firstStaffId] }, { requestId: 'ordinary-group' })).rejects.toMatchObject({ status: 403 });
    const firstHouse = (await resident.messaging.conversations.list()).items.find(item => item.title === 'First house')!;
    expect(firstHouse.participants.map(member => member.id).sort()).toEqual([firstStaffId, residentId].sort());
    expect((await firstStaff.messaging.conversations.people(firstHouse.id)).items.filter(item => item.mentionable).map(item => item.id)).toEqual([residentId]);
    const direct = await resident.messaging.conversations.create({ userIds: [firstStaffId] }, { requestId: 'first-direct' });
    expect((await firstStaff.messaging.conversations.create({ userIds: [residentId], reuseMatchingDirect: true }, { requestId: 'same-placement' })).id).toBe(direct.id);
    await resident.messaging.messages.send(direct.id, { text: 'Synthetic private conversation' }, { requestId: 'direct-message' });
    expect((await firstStaff.messaging.messages.list(direct.id)).items).toHaveLength(1);
    expect(await firstStaff.messaging.inboxSummary!([direct.id])).toMatchObject({ unreadCount: 1,
      heads: [{ id: direct.id, unread: true, peer: { id: residentId } }] });
    const noticeDeadline = Date.now() + 8000;
    while (!acceptedAudiences.length && Date.now() < noticeDeadline) await Bun.sleep(25);
    expect(acceptedAudiences).toEqual([[firstStaffId]]);

    const bytes = new TextEncoder().encode('Synthetic house attachment');
    const file = await firstStaff.messaging.attachments.allocate(firstHouse.id, {
      fileName: 'house.txt', mimeType: 'text/plain', sizeBytes: bytes.byteLength, checksum: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    }, { requestId: 'house-allocation' });
    await firstStaff.messaging.attachments.upload(firstHouse.id, file.id, bytes, { requestId: 'house-upload' });
    const mention = { userId: residentId, start: 0, length: '@house-resident'.length };
    const first = await firstStaff.messaging.messages.send(firstHouse.id, { text: '@house-resident First admission',
      mentions: [mention], attachmentIds: [file.id] }, { requestId: 'house-first' });
    expect(first.mentions).toEqual([mention]);
    expect(await (await resident.messaging.attachments.download(firstHouse.id, file.id)).text()).toBe('Synthetic house attachment');

    // The actor sees a new admission even when it never observed the member
    // being absent. The old group record and download remain fenced.
    f.zero.db.update('fixture_house', 'resident', { placement: 'return-admission' });
    expect((await resident.messaging.messages.list(firstHouse.id)).items).toEqual([]);
    await expect(resident.messaging.attachments.download(firstHouse.id, file.id)).rejects.toMatchObject({ status: 404 });
    await expect(resident.messaging.messages.list(direct.id)).rejects.toMatchObject({ status: 404 });
    expect((await resident.messaging.conversations.list()).items.some(item => item.id === direct.id)).toBe(false);
    expect(await resident.messaging.inboxSummary!([direct.id, firstHouse.id])).toMatchObject({ unreadCount: 0,
      heads: [{ id: firstHouse.id, unread: false }] });
    expect((await resident.messaging.conversations.list({ filter: 'unread' })).items).toEqual([]);
    const replacement = await resident.messaging.conversations.create({ userIds: [firstStaffId], reuseMatchingDirect: true }, { requestId: 'return-direct' });
    expect(replacement.id).not.toBe(direct.id);
    expect((await resident.messaging.messages.list(replacement.id)).items).toEqual([]);

    let invalidated = false;
    const opened = Promise.withResolvers<void>();
    stop = resident.messaging.watchMessages(firstHouse.id, () => opened.resolve(), { onError: () => { invalidated = true; } });
    await Promise.race([opened.promise, Bun.sleep(5000).then(() => { throw new Error('The synthetic live house view did not open.'); })]);
    f.zero.db.update('fixture_house', 'resident', { placement: 'second-admission' });
    const deadline = Date.now() + 3000;
    while (!invalidated && Date.now() < deadline) await Bun.sleep(25);
    expect(invalidated).toBe(true);
    expect((await resident.messaging.directory()).items.map(item => item.id)).toEqual([secondStaffId]);
    expect((await resident.messaging.conversations.list()).items.map(item => item.title)).toEqual(['Second house']);
    await expect(resident.messaging.messages.send(firstHouse.id, { text: 'Denied after transfer' }, { requestId: 'old-house-send' })).rejects.toMatchObject({ status: 404 });
    await expect(firstStaff.messaging.messages.send(firstHouse.id, { text: '@house-resident', mentions: [mention] }, { requestId: 'former-member' }))
      .rejects.toMatchObject({ status: 422 });
    await expect(firstStaff.messaging.messages.list(replacement.id)).rejects.toMatchObject({ status: 404 });
  } finally {
    stop?.();
    for (const client of clients) client.disconnect();
    await f?.close();
    const proof = JSON.parse(await readFile(marker, 'utf8')) as typeof owner;
    if (proof.runId === owner.runId && proof.project === owner.project && proof.synthetic) await rm(root, { recursive: true, force: true });
  }
}, 90000);

test('public native support binds a private expiring cookie to one entry and conversation; files, live human replies and restart use the same native services', async () => {
  const f = await fixture(true, 'all', undefined, false, {}, true), admin = f.client();
  const base = '/api/messaging/public/website'; let cookie = '', csrf = '', sessionId = '';
  const call = (path: string, method = 'GET', body?: unknown, extra: HeadersInit = {}) => {
    const headers = new Headers({ Origin: f.origin, 'X-Zero-Support-Client': '1', ...extra });
    if (cookie) headers.set('Cookie', cookie); if (csrf) headers.set('X-Zero-Support-CSRF', csrf);
    if (sessionId) headers.set('X-Zero-Support-Session', sessionId);
    if (method !== 'GET') headers.set('Idempotency-Key', 'guest-' + crypto.randomUUID());
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(f.origin + base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };
  try {
    await enroll(admin, 'website-support-admin');
    expect((await call('/session')).status).toBe(403);
    const started = await call('/session', 'POST', { mode: 'human' }); expect(started.status).toBe(200);
    const setCookie = started.headers.get('Set-Cookie')!; cookie = setCookie.split(';')[0]!;
    expect(setCookie).toContain('HttpOnly'); expect(setCookie).toContain('SameSite=Strict'); expect(setCookie).toContain('Path=' + base);
    const session = await started.json() as { sessionId: string; userId: string; conversationId: string; csrf: string; expiresAt: number }; csrf = session.csrf; sessionId = session.sessionId;
    expect(JSON.stringify(session)).not.toContain(cookie.split('=')[1]!);
    const id = session.conversationId, thread = '/conversations/' + id;
    const send = await call(thread + '/messages', 'POST', { text: 'SYNTHETIC_PUBLIC_QUESTION' }); expect(send.status).toBe(200);
    const sent = await send.json() as { id: string };
    expect((await call('/directory')).status).toBe(404);
    expect((await call('/conversations/foreign/messages')).status).toBe(404);
    expect((await call(thread + '/messages', 'POST', { text: 'PRIVATE_NOTE_ATTEMPT', visibility: 'staff' })).status).toBe(403);
    expect((await fetch(f.origin + base + thread + '/messages', { method: 'POST', headers: { Cookie: cookie, Origin: f.origin, 'X-Zero-Support-Client': '1', 'Content-Type': 'application/json', 'Idempotency-Key': 'no-csrf' }, body: JSON.stringify({ text: 'MISSING_CSRF' }) })).status).toBe(403);
    expect((await fetch(f.origin + base + '/session', { headers: { Cookie: cookie, Origin: 'https://hostile.example', 'X-Zero-Support-Client': '1' } })).status).toBe(403);
    expect((await fetch(f.origin + base + '/session', { headers: { Cookie: cookie } })).status).toBe(403);
    const other = await fetch(f.origin + base + '/session', { method: 'POST', headers: { Origin: f.origin, 'X-Zero-Support-Client': '1', 'Content-Type': 'application/json' }, body: '{}' });
    const otherCookie = other.headers.get('Set-Cookie')!.split(';')[0]!;
    const otherSession = await other.json() as { sessionId: string };
    expect((await fetch(f.origin + base + thread, { headers: { Cookie: otherCookie, Origin: f.origin, 'X-Zero-Support-Client': '1', 'X-Zero-Support-Session': otherSession.sessionId } })).status).toBe(404);
    expect((await fetch(f.origin + base + thread, { headers: { Cookie: otherCookie, Origin: f.origin, 'X-Zero-Support-Client': '1', 'X-Zero-Support-Session': sessionId } })).status).toBe(403);
    const queue = await admin.messaging.support.queue(); expect(queue.items.some(row => row.id === id)).toBe(true);
    await expect(admin.messaging.messages.list(id)).rejects.toMatchObject({ status: 404 });
    const claim = await admin.messaging.support.claim(id, 1, { requestId: 'website-claim' });
    expect(claim.reviewCount).toBe(0);
    await admin.messaging.messages.send(id, { text: 'SYNTHETIC_PRIVATE_WEBSITE_NOTE', visibility: 'staff' }, { requestId: 'website-note' });
    await admin.messaging.messages.send(id, { text: 'SYNTHETIC_HUMAN_WEBSITE_REPLY', expectedOwnerEpoch: claim.ownerEpoch }, { requestId: 'website-reply' });
    const history = await (await call(thread + '/messages')).json() as any;
    expect(history.items.map((row: any) => row.sequence)).toEqual([2, 1]);
    expect((await call(thread + '/messages?shared=links')).status).toBe(422);
    expect((await call(thread + '/messages/live?shared=attachments')).status).toBe(422);
    expect(JSON.stringify(history)).not.toContain('SYNTHETIC_PRIVATE_WEBSITE_NOTE');
    const conversation = await (await call(thread)).json() as any; expect(conversation.reviewCount).toBeUndefined();
    const bytes = new TextEncoder().encode('Synthetic private website attachment'), checksum = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    const allocated = await call(thread + '/attachments', 'POST', { fileName: 'website.txt', mimeType: 'text/plain', sizeBytes: bytes.byteLength, checksum }); expect(allocated.status).toBe(200);
    const asset = await allocated.json() as { id: string };
    const uploaded = await fetch(f.origin + base + thread + '/attachments/' + asset.id + '/content', { method: 'PUT', headers: { Cookie: cookie, Origin: f.origin, 'X-Zero-Support-Client': '1', 'X-Zero-Support-CSRF': csrf, 'X-Zero-Support-Session': sessionId, 'Content-Type': 'application/octet-stream', 'Idempotency-Key': 'website-upload' }, body: bytes });
    expect(uploaded.status).toBe(200);
    expect((await call(thread + '/messages', 'POST', { text: '', attachmentIds: [asset.id] })).status).toBe(200);
    expect(await (await call(thread + '/attachments/' + asset.id + '/content')).text()).toBe(new TextDecoder().decode(bytes));
    // External-provider delivery was not invented for this native website chat.
    expect((await f.zero.messaging!.runtime.read<any[]>(applicationServiceDataScope(), 'messaging.jobs.pending', { scopeId: 'application' }, () => {})).some(row => row.kind === 'delivery')).toBe(false);
    await f.restart();
    const restored = await (await call('/session')).json() as any; expect(restored.userId).toBe(session.userId); expect(restored.conversationId).toBe(id);
    expect((await call(thread + '/messages/' + sent.id)).status).toBe(200);
    const ended = await call('/session', 'DELETE'); expect(ended.status).toBe(200); expect(ended.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect((await call(thread + '/messages')).status).toBe(403);
    expect((await call(thread + '/attachments/' + asset.id + '/content')).status).toBe(403);
  } finally { admin.disconnect(); await f.close(); }
}, 90000);

test('native HTTPS website admission accepts a Host-preserving private TLS-terminator hop but rejects spoofed origins and hosts', async () => {
  const f = await fixture(false, 'all', undefined, false, {}, true), externalOrigin = 'https://support.example.test';
  f.configuration.messaging = { support: { entries: { website: { origin: externalOrigin, assistant: false } } } };
  try {
    await f.restart();
    const base = f.origin + '/api/messaging/public/website', headers = { Host: 'support.example.test', Origin: externalOrigin, 'X-Zero-Support-Client': '1', 'Content-Type': 'application/json' };
    const created = await fetch(base + '/session', { method: 'POST', headers, body: JSON.stringify({ mode: 'human' }) });
    expect(created.status).toBe(200); expect(created.headers.get('Set-Cookie')).toContain('; Secure');
    const cookie = created.headers.get('Set-Cookie')!.split(';')[0]!, session = await created.json() as { sessionId: string; conversationId: string; csrf: string };
    const active = { ...headers, Cookie: cookie, 'X-Zero-Support-CSRF': session.csrf, 'X-Zero-Support-Session': session.sessionId };
    expect((await fetch(base + '/session', { headers: active })).status).toBe(200);
    expect((await fetch(base + '/conversations/' + session.conversationId + '/messages', { method: 'POST', headers: { ...active, 'Idempotency-Key': 'proxy-native-send' }, body: JSON.stringify({ text: 'Synthetic private proxy question' }) })).status).toBe(200);
    expect((await fetch(base + '/session', { headers: { ...active, Origin: 'null' } })).status).toBe(403);
    expect((await fetch(base + '/session', { headers: { ...active, Origin: 'https://hostile.example' } })).status).toBe(403);
    expect((await fetch(base + '/session', { headers: { ...active, Host: 'foreign.example.test', 'X-Forwarded-Host': 'support.example.test', 'X-Forwarded-Proto': 'https' } })).status).toBe(403);
  } finally { await f.close(); }
}, 90000);

test('native support permits human-first requests and customer escalation fences a real held model call', async () => {
  let release!: () => void, entered = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch() {
    entered++; await held;
    return Response.json({ id: 'synthetic-support-answer', object: 'chat.completion', created: 1, model: 'chat',
      choices: [{ index: 0, message: { role: 'assistant', content: 'STALE_SUPPORT_ANSWER' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
  } });
  const f = await fixture(false, 'all', 'http://127.0.0.1:' + provider.port + '/v1'), admin = f.client(), customer = f.peer();
  let stop: (() => void) | undefined;
  const snapshots: Array<readonly { id: string; owner: string; ownerEpoch: number }[]> = [];
  const until = async (ready: () => boolean | Promise<boolean>, timeout = 5000) => {
    const deadline = Date.now() + timeout;
    while (!await ready()) { if (Date.now() >= deadline) throw new Error('Synthetic native support progress deadline.'); await Bun.sleep(20); }
  };
  try {
    await enroll(admin, 'support-admin'); await enroll(customer, 'support-customer');
    expect(await customer.messaging.capabilities()).toMatchObject({ support: true, supportAssistant: true, canSupport: false });
    await expect(customer.messaging.support.queue()).rejects.toMatchObject({ status: 403 });
    stop = admin.messaging.watchSupportQueue(page => { snapshots.push(page.items); }, { query: { owner: 'triage' } });
    await until(() => snapshots.length > 0);
    const chat = await customer.messaging.support.open({ mode: 'assistant' }, { requestId: 'support-ai-first' });
    await customer.messaging.messages.send(chat.id, { text: 'Synthetic question needing a person' }, { requestId: 'support-customer-turn' });
    await until(() => entered > 0, 12000);
    expect((await customer.messaging.conversations.get(chat.id)).assistantActivity).toMatchObject({ state: 'thinking' });
    await expect(admin.messaging.messages.list(chat.id)).rejects.toMatchObject({ status: 404 });
    const waiting = await customer.messaging.support.requestHuman(chat.id, chat.ownerEpoch, { requestId: 'support-human-request' });
    expect(waiting).toMatchObject({ id: chat.id, owner: 'triage', ownerEpoch: 2 });
    expect(waiting.assistantActivity).toBeNull(); expect(waiting.reviewCount).toBeUndefined();
    // The deadline is shorter than periodic stream rechecks: a committed native
    // hint, not polling or an app-invented row event, must wake this staff view.
    await until(() => snapshots.at(-1)?.some(row => row.id === chat.id && row.owner === 'triage') === true);
    expect(Object.keys(snapshots.at(-1)![0]!).sort()).toEqual(['createdAt', 'id', 'owner', 'ownerEpoch']);
    const claimed = await admin.messaging.support.claim(chat.id, waiting.ownerEpoch, { requestId: 'support-staff-claim' });
    expect(claimed).toMatchObject({ owner: 'human', ownerId: admin.user!.userId });
    await until(() => snapshots.at(-1)?.every(row => row.id !== chat.id) === true);
    release();
    await until(async () => (await f.zero.messaging!.runtime.read<any[]>(applicationServiceDataScope(), 'messaging.jobs.pending', { scopeId: 'application' }, () => {})).length === 0, 12000);
    expect((await customer.messaging.messages.list(chat.id)).items.every(row => row.authorKind !== 'assistant')).toBe(true);
    await admin.messaging.messages.send(chat.id, { text: 'Synthetic human reply', expectedOwnerEpoch: claimed.ownerEpoch }, { requestId: 'support-human-reply' });
    expect((await customer.messaging.messages.list(chat.id)).items[0]!.text).toBe('Synthetic human reply');
    const direct = await customer.messaging.support.open({ mode: 'human' }, { requestId: 'support-human-first' });
    expect(direct.owner).toBe('triage');
    await customer.messaging.messages.send(direct.id, { text: 'Direct human request' }, { requestId: 'support-direct-turn' });
    await until(() => snapshots.at(-1)?.some(row => row.id === direct.id) === true);
    expect(entered).toBe(1);
    await expect(customer.fetch('/api/messaging/support/' + direct.id + '/request-human', { method: 'POST', headers: { 'Idempotency-Key': 'forged-human-destination' }, body: { expectedEpoch: 1, userId: admin.user!.userId } })).rejects.toMatchObject({ status: 422 });
  } finally { release(); stop?.(); admin.disconnect(); customer.disconnect(); await f.close(); await provider.stop(true); }
}, 90000);

test('an explicitly enabled assistant can request human triage through a bounded tool; a held stale handoff cannot displace the human owner', async () => {
  let entered = false, release!: () => void, calls = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const body = await request.json() as any; calls++;
    expect(body.tools.map((value: any) => value.function.name)).toEqual(['requestHuman']);
    if (JSON.stringify(body.messages).includes('SYNTHETIC_HELD_HANDOFF')) { entered = true; await held; }
    return Response.json({ id: 'synthetic-tool-handoff', object: 'chat.completion', created: 1, model: 'chat', choices: [{ index: 0, message: { role: 'assistant', content: null,
      tool_calls: [{ id: 'handoff-tool-call', type: 'function', function: { name: 'requestHuman', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } });
  } });
  const f = await fixture(false, 'all', 'http://127.0.0.1:' + provider.port + '/v1', false, { messaging: { support: {}, assistant: { model: 'synthetic/chat', humanHandoff: true, timeoutMs: 30000 } } }), staff = f.client(), customer = f.peer();
  const until = async (ready: () => Promise<boolean> | boolean) => { const end = Date.now() + 12000; while (!await ready()) { if (Date.now() >= end) throw new Error('Synthetic handoff deadline.'); await Bun.sleep(30); } };
  try {
    await enroll(staff, 'tool-support-admin'); await enroll(customer, 'tool-support-customer');
    const first = await customer.messaging.support.open({}, { requestId: 'tool-open-one' });
    await customer.messaging.messages.send(first.id, { text: 'SYNTHETIC_REQUEST_A_PERSON' }, { requestId: 'tool-first-turn' });
    await until(async () => (await customer.messaging.conversations.get(first.id)).owner === 'triage');
    const waiting = await customer.messaging.conversations.get(first.id); expect(waiting).toMatchObject({ owner: 'triage', ownerId: null, ownerEpoch: 2 });
    expect((await customer.messaging.messages.list(first.id)).items).toHaveLength(1);
    const owned = await staff.messaging.support.claim(first.id, waiting.ownerEpoch, { requestId: 'tool-claim-one' }); expect(owned.reviewCount).toBe(0);
    const second = await customer.messaging.support.open({}, { requestId: 'tool-open-two' });
    await customer.messaging.messages.send(second.id, { text: 'SYNTHETIC_HELD_HANDOFF' }, { requestId: 'tool-held-turn' });
    await until(() => entered);
    const takeover = await staff.messaging.support.claim(second.id, second.ownerEpoch, { requestId: 'tool-held-takeover' });
    release();
    await until(async () => (await f.zero.messaging!.runtime.read<any[]>(applicationServiceDataScope(), 'messaging.jobs.pending', { scopeId: 'application' }, () => {})).length === 0);
    expect(await customer.messaging.conversations.get(second.id)).toMatchObject({ owner: 'human', ownerId: staff.user!.userId, ownerEpoch: takeover.ownerEpoch });
    expect((await customer.messaging.messages.list(second.id)).items).toHaveLength(1); expect(calls).toBe(2);
  } finally { release(); staff.disconnect(); customer.disconnect(); await f.close(); await provider.stop(true); }
}, 90000);

test('Guardian availability and messaging share native sockets without confusing presence, typing, membership or read receipts', async () => {
  const f = await fixture(false, 'all', undefined, false, { auth: { bootstrap: 'public', presence: { enabled: true } }, messaging: { support: false } });
  const alice = f.client(), bob = f.peer(), outsider = f.peer(), sockets: Awaited<ReturnType<typeof messagingTypingSocket>>[] = [];
  const own = (client: TestClient) => client.fetch<{ intent: { revision: number }; observation: { status: string; connected: boolean } }>('/auth/presence/me');
  const waitForStatus = async (status: string) => {
    const deadline = Date.now() + 5000;
    while ((await own(bob)).observation.status !== status) { if (Date.now() >= deadline) throw new Error('Native presence status deadline.'); await Bun.sleep(10); }
  };
  try {
    await enroll(alice, 'presence-alice'); await enroll(bob, 'presence-bob'); await enroll(outsider, 'presence-outsider');
    const login = await bob.login('presence-bob', PASSWORD);
    if (!('accessToken' in login)) throw new Error('Synthetic presence sign-in did not complete.');
    const first = await messagingTypingSocket(f.origin, login.accessToken), second = await messagingTypingSocket(f.origin, login.accessToken);
    sockets.push(first, second);
    const activity = (socket: typeof first, sequence: number) => socket.send({ type: 'ephemeral.set', topic: 'guardian:presence', key: 'self', value: { sequence, activity: true, visible: true } });
    activity(first, 1); activity(second, 1); await waitForStatus('available');
    const conversation = await alice.messaging.conversations.create({ kind: 'group', userIds: [bob.user!.userId] }, { requestId: 'presence-group' });
    await alice.messaging.messages.send(conversation.id, { text: 'Unread synthetic message' }, { requestId: 'presence-unread' });
    const topic = 'typing:' + messagingTypingRoom(conversation.id), key = 'user:' + bob.user!.userId + ':session:presence01';
    second.send({ type: 'ephemeral.subscribe', topic }); await second.wait(message => message.type === 'ephemeral.snapshot' && message.topic === topic);
    second.send({ type: 'ephemeral.set', topic, key, value: { userId: bob.user!.userId, label: 'Synthetic teammate', since: 1, updatedAt: 1 }, ttl: 5000 });
    expect(await second.wait(message => message.type === 'ephemeral.change' && message.key === key && message.op === 'set'
      || message.type === 'ephemeral.error' && message.key === key)).toMatchObject({ type: 'ephemeral.change', op: 'set' });
    const revision = (await own(bob)).intent.revision;
    expect(await bob.fetch('/auth/presence/me', { method: 'PATCH', body: { status: 'busy', expectedRevision: revision } })).toMatchObject({ observation: { status: 'busy' } });
    await bob.fetch('/auth/presence/config'); activity(first, 2); activity(second, 2); await waitForStatus('busy');
    expect(first.messages.some(message => message.type === 'ephemeral.error' && message.topic === 'guardian:presence')).toBe(false);
    await first.close(); expect((await own(bob)).observation).toMatchObject({ status: 'busy', connected: true });
    expect((await outsider.fetch<{ items: { userId: string; status: string }[] }>('/auth/presence')).items)
      .toContainEqual(expect.objectContaining({ userId: bob.user!.userId, status: 'busy' })); // Same-scope directory is the documented presence policy.
    await expect(outsider.messaging.conversations.get(conversation.id)).rejects.toMatchObject({ status: 404 });
    expect((await bob.messaging.conversations.get(conversation.id)).unreadCount).toBe(1);
    await second.close(); await waitForStatus('offline');
    expect((await bob.messaging.conversations.get(conversation.id)).unreadCount).toBe(1);
  } finally { await Promise.all(sockets.map(socket => socket.close())); alice.disconnect(); bob.disconnect(); outsider.disconnect(); await f.close(); }
}, 90000);

test('internal named assistants work without support, preserve distinct identities and fence a real held response after trusted-property revocation', async () => {
  let release!: () => void, entered = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const input = await request.json(), knowledge = JSON.stringify(input).includes('PRIVATE_KNOWLEDGE_POLICY');
    entered++; if (knowledge) await held;
    return Response.json({ id: knowledge ? 'synthetic-knowledge' : 'synthetic-writing', object: 'chat.completion', created: 1, model: 'chat',
      choices: [{ index: 0, message: { role: 'assistant', content: knowledge ? 'REVOKED_PRIVATE_ANSWER' : 'SYNTHETIC_WRITING_ANSWER' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
  } });
  const f = await fixture(false, 'all', 'http://127.0.0.1:' + provider.port + '/v1', false, {
    auth: { bootstrap: 'public', userProperties: { department: { editableBy: 'admin', useInPolicies: true } } },
    messaging: { support: false, assistants: {
      knowledge: { name: 'Knowledge', model: 'synthetic/chat', instructions: 'PRIVATE_KNOWLEDGE_POLICY', access: { properties: { department: 'clinical' } } },
      writing: { name: 'Writing', model: 'synthetic/chat', instructions: 'PRIVATE_WRITING_POLICY' },
    }, jobs: { concurrency: 2 } },
  }), admin = f.client(), user = f.peer();
  const until = async (ready: () => Promise<boolean>) => { const deadline = Date.now() + 12000; while (!await ready()) { if (Date.now() >= deadline) throw new Error('Synthetic assistant progress deadline.'); await Bun.sleep(40); } };
  const setDepartment = (value: string) => admin.fetch('/auth/admin/users/' + user.user!.userId + '/properties/department', { method: 'PUT', body: { value } });
  try {
    await enroll(admin, 'internal-admin'); await enroll(user, 'internal-user');
    expect((await user.messaging.assistants.list()).items.map(row => row.id)).toEqual(['writing']);
    await expect(user.messaging.assistants.open('knowledge', {}, { requestId: 'forbidden-bot' })).rejects.toMatchObject({ status: 404 });
    await expect(user.messaging.support.open({}, { requestId: 'support-disabled' })).rejects.toMatchObject({ status: 403 });
    await setDepartment('clinical'); await user.login('internal-user', PASSWORD);
    const directory = await user.messaging.assistants.list();
    expect(directory.items.map(row => row.id)).toEqual(['knowledge', 'writing']); expect(JSON.stringify(directory)).not.toContain('PRIVATE_');
    const knowledge = await user.messaging.assistants.open('knowledge', {}, { requestId: 'open-knowledge' });
    const writing = await user.messaging.assistants.open('writing', {}, { requestId: 'open-writing' });
    expect(knowledge).toMatchObject({ kind: 'assistant', assistantId: 'knowledge', owner: 'assistant' });
    expect(knowledge.participants).toContainEqual(expect.objectContaining({ id: 'assistant:knowledge', kind: 'assistant' }));
    expect(knowledge.participants.some(row => row.role === 'customer')).toBe(false);
    expect((await user.messaging.assistants.open('writing', {}, { requestId: 'open-writing' })).id).toBe(writing.id);
    await expect(admin.messaging.conversations.get(knowledge.id)).rejects.toMatchObject({ status: 404 });
    await user.messaging.messages.send(knowledge.id, { text: 'Synthetic knowledge request' }, { requestId: 'knowledge-turn' });
    await user.messaging.messages.send(writing.id, { text: 'Synthetic writing request' }, { requestId: 'writing-turn' });
    await until(async () => (await user.messaging.messages.list(writing.id)).items.some(row => row.authorId === 'assistant:writing'));
    expect(entered).toBe(2); // Writing completed while Knowledge's real provider call is still held.
    await setDepartment('other');
    release();
    // Internal queue inspection establishes settlement; it is not used as an
    // HTTP authorization proof or to grant an administrator transcript access.
    await until(async () => (await f.zero.messaging!.runtime.read<any[]>(applicationServiceDataScope(), 'messaging.jobs.pending', { scopeId: 'application' }, () => {})).length === 0);
    await user.login('internal-user', PASSWORD);
    expect((await user.messaging.assistants.list()).items.map(row => row.id)).toEqual(['writing']);
    expect((await user.messaging.conversations.list()).items.map(row => row.id)).toEqual([writing.id]);
    await expect(user.messaging.conversations.get(knowledge.id)).rejects.toMatchObject({ status: 404 });
    await expect(user.messaging.messages.list(knowledge.id)).rejects.toMatchObject({ status: 404 });
    await expect(user.messaging.assistants.open('knowledge', {}, { requestId: 'open-knowledge' })).rejects.toMatchObject({ status: 404 });
    await setDepartment('clinical'); await user.login('internal-user', PASSWORD);
    expect((await user.messaging.messages.list(knowledge.id)).items.every(row => row.authorKind !== 'assistant')).toBe(true);
    const review = await user.messaging.review.list(knowledge.id);
    expect(review.items).toHaveLength(1); // The bot's human owner needs no support role to inspect recovery.
    const failed = await user.messaging.review.get(knowledge.id, review.items[0]!.id), current = await user.messaging.conversations.get(knowledge.id);
    await expect(user.messaging.review.retry(knowledge.id, failed.id, current.ownerEpoch, false as true, { requestId: 'internal-no-duplicate-ack' })).rejects.toMatchObject({ status: 422 });
    const retryOptions = { requestId: 'internal-explicit-retry' };
    const retried = await user.messaging.review.retry(knowledge.id, failed.id, current.ownerEpoch, true, retryOptions);
    expect(await user.messaging.review.retry(knowledge.id, failed.id, current.ownerEpoch, true, retryOptions)).toEqual(retried);
    await until(async () => (await user.messaging.messages.list(knowledge.id)).items.some(row => row.authorId === 'assistant:knowledge'));
    expect(entered).toBe(3);
    const retained = await user.messaging.review.get(knowledge.id, failed.id);
    expect(retained.reason).toBe(failed.reason); expect(retained.history).toEqual(failed.history); expect(retained.resolution).toEqual(retried);
    await f.zero.logging!.flush();
    const evidence = await admin.logging.page('audit', { family: 'communications' });
    expect(JSON.stringify(evidence)).not.toContain('PRIVATE_KNOWLEDGE_POLICY');
    expect(JSON.stringify(evidence)).not.toContain('SYNTHETIC_WRITING_ANSWER');
  } finally { release(); admin.disconnect(); user.disconnect(); await f.close(); await provider.stop(true); }
}, 90000);

test('native messaging uses current identity, persists accepted messages/reactions/receipts and retains safe source evidence through restart', async () => {
  const f = await fixture(); let alice = f.client(), bob = f.peer();
  try {
    await enroll(alice, 'message-alice'); await enroll(bob, 'message-bob');
    const bobId = bob.user!.userId;
    expect(await alice.fetch('/proof/messaging')).toMatchObject({ enabled: true, canSupport: true });
    const directory = await alice.messaging.directory({ search: 'message-bob' });
    expect(directory.items.map(row => row.id)).toEqual([bobId]); expect(JSON.stringify(directory)).not.toContain('@example.test');
    const created = await alice.messaging.conversations.create({ userIds: [bobId] }, { requestId: 'create-one' }).catch(async error => {
      const receipt = await alice.messaging.receipt('create-one');
      if (receipt?.resourceId) await alice.messaging.conversations.get(receipt.resourceId).catch(failure => { console.info('Synthetic messaging projection failure', { status: failure.status, code: failure.body?.code }); throw failure; });
      throw error;
    });
    expect(created.kind).toBe('direct');
    expect(created.participants.find(row => row.id === bobId)?.name).toBe('message-bob');
    expect((await alice.messaging.conversations.people(created.id)).items.find(row => row.id === bobId)?.name).toBe('message-bob');
    const sent = await alice.messaging.messages.send(created.id, { text: 'Private synthetic orchid' }, { requestId: 'send-one' });
    expect((await bob.messaging.messages.get(created.id, sent.id)).id).toBe(sent.id);
    expect((await bob.messaging.messages.list(created.id, { search: 'orchid' })).items[0]?.id).toBe(sent.id);
    expect((await alice.messaging.messages.send(created.id, { text: 'Private synthetic orchid' }, { requestId: 'send-one' })).id).toBe(sent.id);
    expect((await bob.messaging.conversations.get(created.id)).unreadCount).toBe(1);
    expect((await bob.messaging.messages.react(created.id, sent.id, '👍', true, { requestId: 'react-one' })).reactions).toEqual([{ emoji: '👍', count: 1, selected: true }]);
    expect(await bob.messaging.conversations.markRead(created.id, sent.sequence, { requestId: 'read-one' })).toEqual({ throughSequence: 1, unreadCount: 0 });
    await expect(bob.messaging.messages.edit(created.id, sent.id, sent.revision, 'Forbidden edit', { requestId: 'edit-other' })).rejects.toBeDefined();
    await expect(alice.fetch('/api/messaging/conversations', { method: 'POST', headers: { 'Idempotency-Key': 'forged' }, body: { userIds: [bobId], actor: { staff: true } } })).rejects.toBeDefined();
    await expect(alice.fetch('/api/messaging/conversations', { method: 'POST', body: { userIds: [bobId] } })).rejects.toBeDefined();
    await f.zero.logging!.flush();
    const audit = await f.zero.logging!.page('audit', { kind: 'platform' }, { family: 'records', actorId: alice.user!.userId });
    expect(audit.events.length).toBeGreaterThan(0); expect(JSON.stringify(audit)).not.toContain('Private synthetic orchid');
    const reads = await alice.logging.page('audit', { family: 'communications', actorId: bobId, action: 'messaging.history.prepared' });
    expect(reads.events.some(row => row.event.target?.id === created.id && row.event.outcome === 'succeeded' && row.event.evidence === 'server-confirmed')).toBe(true);
    expect(JSON.stringify(reads)).not.toContain('orchid');
    alice.disconnect(); bob.disconnect(); await f.restart(); alice = f.client(); bob = f.peer();
    await alice.login('message-alice', PASSWORD); await bob.login('message-bob', PASSWORD);
    expect((await bob.messaging.messages.list(created.id)).items[0]!.id).toBe(sent.id);
    expect((await bob.messaging.conversations.get(created.id)).unreadCount).toBe(0);
    expect(await alice.messaging.receipt('send-one')).toMatchObject({ requestId: 'send-one', resourceId: sent.id });
  } finally { for (const event of f.diagnostics.query({ limit: 1000 }).events.filter(event => event.code === 'messaging.operation.rejected' || event.code.includes('executor.failed'))) console.info('Synthetic messaging storage outcome', event.metadata); alice.disconnect(); bob.disconnect(); await f.close(); }
}, 90000);

test('configured groups reconcile trusted properties without contact requests, revoke access, rejoin safely and preserve manual group ownership transfer', async () => {
  const f = await fixture(false, 'all', undefined, false, {
    auth: { bootstrap: 'public', userProperties: { department: { editableBy: 'admin', useInPolicies: true } } },
    messaging: { directory: 'contacts', support: false, groups: { team: { name: 'Team' }, clinical: { name: 'Clinical', members: { properties: { department: 'clinical' } }, history: 'since-join' } } },
  });
  const admin = f.client(), user = f.peer();
  const setDepartment = (id: string, value: string) => admin.fetch('/auth/admin/users/' + id + '/properties/department', { method: 'PUT', body: { value } });
  try {
    await enroll(admin, 'group-admin'); await enroll(user, 'group-user');
    const adminId = admin.user!.userId, userId = user.user!.userId;
    const team = (await user.messaging.conversations.list()).items.find(row => row.managedGroupId === 'team')!;
    expect(team.participants.map(row => row.id).sort()).toEqual([adminId, userId].sort());
    expect((await user.messaging.contacts.list()).items).toEqual([]);
    expect((await user.messaging.conversations.people(team.id)).items.filter(row => row.mentionable).map(row => row.id)).toEqual([adminId]);
    const mentions = [{ userId: adminId, start: 0, length: '@group-admin'.length }];
    const sent = await user.messaging.messages.send(team.id, { text: '@group-admin Synthetic team message without a contact request.', mentions }, { requestId: 'team-send' });
    expect(sent.mentions).toEqual(mentions);
    expect((await admin.messaging.messages.list(team.id)).items).toHaveLength(1);
    await expect(user.messaging.conversations.removeParticipant(team.id, team.revision, userId, { requestId: 'cannot-edit-policy' })).rejects.toMatchObject({ status: 403 });
    await setDepartment(userId, 'clinical'); await user.login('group-user', PASSWORD);
    const clinical = (await user.messaging.conversations.list()).items.find(row => row.managedGroupId === 'clinical')!;
    expect(clinical.participants.map(row => row.id)).toEqual([userId]);
    await expect(admin.messaging.conversations.get(clinical.id)).rejects.toMatchObject({ status: 404 });
    const bytes = new TextEncoder().encode('Synthetic group attachment'), checksum = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    const attachment = await user.messaging.attachments.allocate(clinical.id, { fileName: 'synthetic-group.txt', mimeType: 'text/plain', sizeBytes: bytes.byteLength, checksum }, { requestId: 'clinical-file' });
    await user.messaging.attachments.upload(clinical.id, attachment.id, bytes, { requestId: 'clinical-file-bytes' });
    await user.messaging.messages.send(clinical.id, { text: 'Synthetic earlier clinical message.', attachmentIds: [attachment.id] }, { requestId: 'clinical-before' });
    await setDepartment(adminId, 'clinical'); await admin.login('group-admin', PASSWORD);
    await admin.messaging.conversations.get(clinical.id);
    let invalidations = 0;
    const detach = f.zero.messaging!.runtime.subscribe(applicationServiceDataScope(), () => { invalidations++; }, { actorId: adminId, conversationId: clinical.id });
    try {
      await setDepartment(userId, 'other');
      const deadline = Date.now() + 5000;
      while (!invalidations && Date.now() < deadline) await Bun.sleep(25);
      expect(invalidations).toBeGreaterThan(0); // No list/get demand read triggered this canonical membership wake-up.
    } finally { detach(); }
    await user.login('group-user', PASSWORD);
    expect((await user.messaging.conversations.list()).items.some(row => row.id === clinical.id)).toBe(false);
    await expect(user.messaging.messages.list(clinical.id)).rejects.toMatchObject({ status: 404 });
    await expect(user.messaging.attachments.download(clinical.id, attachment.id)).rejects.toMatchObject({ status: 404 });
    await expect(user.messaging.messages.send(clinical.id, { text: 'Rejected after property removal.' }, { requestId: 'clinical-revoked' })).rejects.toMatchObject({ status: 404 });
    await admin.messaging.messages.send(clinical.id, { text: 'Synthetic message while the user was absent.' }, { requestId: 'clinical-absent' });
    // A -> B -> A must not replay an old transport acknowledgment and leave
    // canonical membership at B. Rejoining applies the configured history rule.
    await setDepartment(userId, 'clinical'); await user.login('group-user', PASSWORD);
    expect((await user.messaging.conversations.get(clinical.id)).participants.map(row => row.id).sort()).toEqual([adminId, userId].sort());
    const rejoinedHistory = await user.messaging.messages.list(clinical.id);
    expect(rejoinedHistory.items).toEqual([]); expect(rejoinedHistory.history).toMatchObject({ from: 3, visibility: 'conversation' });
    await expect(user.messaging.attachments.download(clinical.id, attachment.id)).rejects.toMatchObject({ status: 404 });
    await admin.messaging.messages.send(clinical.id, { text: 'Synthetic new message after rejoin.' }, { requestId: 'clinical-after' });
    expect((await user.messaging.messages.list(clinical.id)).items.map(row => row.text)).toEqual(['Synthetic new message after rejoin.']);
    const shortcut = { kind: 'group' as const, userIds: [userId], title: 'Manual', reuseMatchingGroup: true };
    await expect(admin.messaging.conversations.create(shortcut, { requestId: 'before-contact' })).rejects.toMatchObject({ status: 409 });
    const request = await admin.messaging.contacts.request(userId, { requestId: 'manual-contact' });
    await user.messaging.contacts.respond(adminId, request.revision, true, { requestId: 'manual-contact-accept' });
    const manual = await admin.messaging.conversations.create(shortcut, { requestId: 'manual-group' });
    expect([clinical.id, team.id]).not.toContain(manual.id);
    expect((await admin.messaging.conversations.create(shortcut, { requestId: 'manual-reuse' })).id).toBe(manual.id);
    const transferred = await admin.messaging.conversations.transferOwnership(manual.id, manual.revision, userId, { requestId: 'manual-transfer' });
    expect(transferred.participants.find(row => row.id === userId)?.role).toBe('owner');
    await admin.messaging.conversations.removeParticipant(manual.id, transferred.revision, adminId, { requestId: 'old-owner-leave' });
    expect((await user.messaging.conversations.get(manual.id)).participants.map(row => row.id)).toEqual([userId]);
  } finally { admin.disconnect(); user.disconnect(); await f.close(); }
}, 90000);

test('multi-tenant configured groups and internal assistants use independent native scopes without cross-tenant discovery or transcript access', async () => {
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch() {
    return Response.json({ id: 'synthetic-scoped-reply', object: 'chat.completion', created: 1, model: 'chat',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Synthetic scoped answer.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } });
  } });
  const f = await fixture(false, 'all', 'http://127.0.0.1:' + provider.port + '/v1', false, {
    auth: { tenancy: 'multi', bootstrap: 'public', registration: { mode: 'public' } },
    messaging: { support: false, groups: { team: { name: 'Team' } }, assistants: { helper: { name: 'Helper', model: 'synthetic/chat' } } },
  }), first = f.client(), second = f.peer();
  try {
    await first.register({ username: 'tenant-messages-one', email: 'tenant-one@example.test', password: PASSWORD, organizationName: 'Synthetic one' });
    await second.register({ username: 'tenant-messages-two', email: 'tenant-two@example.test', password: PASSWORD, organizationName: 'Synthetic two' });
    expect((await first.messaging.directory()).items).toEqual([]); expect((await second.messaging.directory()).items).toEqual([]);
    const groupA = (await first.messaging.conversations.list()).items.find(row => row.managedGroupId === 'team')!;
    const groupB = (await second.messaging.conversations.list()).items.find(row => row.managedGroupId === 'team')!;
    expect(groupA.id).not.toBe(groupB.id);
    expect(groupA.participants.map(row => row.id)).toEqual([first.user!.userId]);
    expect(groupB.participants.map(row => row.id)).toEqual([second.user!.userId]);
    await expect(second.messaging.conversations.get(groupA.id)).rejects.toMatchObject({ status: 404 });
    const botA = await first.messaging.assistants.open('helper', {}, { requestId: 'same-scoped-request' });
    const botB = await second.messaging.assistants.open('helper', {}, { requestId: 'same-scoped-request' });
    expect(botA.id).not.toBe(botB.id);
    await Promise.all([first.messaging.messages.send(botA.id, { text: 'Synthetic tenant one question.' }, { requestId: 'same-scoped-turn' }),
      second.messaging.messages.send(botB.id, { text: 'Synthetic tenant two question.' }, { requestId: 'same-scoped-turn' })]);
    const deadline = Date.now() + 12000;
    for (;;) {
      const pages = await Promise.all([first.messaging.messages.list(botA.id), second.messaging.messages.list(botB.id)]);
      if (pages.every(page => page.items.some(row => row.authorId === 'assistant:helper'))) break;
      if (Date.now() >= deadline) throw new Error('Synthetic scoped assistant deadline.'); await Bun.sleep(40);
    }
    await expect(second.messaging.messages.list(botA.id)).rejects.toMatchObject({ status: 404 });
    await expect(first.messaging.conversations.create({ userIds: [second.user!.userId] }, { requestId: 'cross-tenant-contact' })).rejects.toMatchObject({ status: 404 });
    await expect(first.fetch('/api/messaging/assistants/helper/conversations', { method: 'POST', headers: { 'Idempotency-Key': 'forged-scope' }, body: { tenantId: 'foreign' } })).rejects.toMatchObject({ status: 422 });
  } finally { first.disconnect(); second.disconnect(); await f.close(); await provider.stop(true); }
}, 90000);

test('native review HTTP and SDK retain the failed attempt, require an explicit current-owner retry, and never duplicate its replacement', async () => {
  let calls = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch() {
    if (++calls === 1) return Response.json({ error: { message: 'Synthetic local provider failure.' } }, { status: 503 });
    await held;
    return Response.json({ id: 'synthetic-review-reply', object: 'chat.completion', created: 1, model: 'chat', choices: [{ index: 0, message: { role: 'assistant', content: 'Synthetic reviewed replacement answer.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } });
  } });
  const f = await fixture(false, 'all', 'http://127.0.0.1:' + provider.port + '/v1'), staff = f.client(), customer = f.peer();
  let stopReview: (() => void) | undefined;
  const reviewSnapshots: string[][] = [];
  const waitReview = async (ready: () => boolean) => { const until = Date.now() + 5000; while (!ready()) { if (Date.now() >= until) throw new Error('Native review live deadline.'); await Bun.sleep(20); } };
  try {
    await enroll(staff, 'review-staff'); await enroll(customer, 'review-customer');
    const conversation = await customer.messaging.support.open({ title: '' }, { requestId: 'review-open' });
    await customer.messaging.messages.send(conversation.id, { text: 'Synthetic review request.' }, { requestId: 'review-customer-turn' });
    const until = Date.now() + 10000; let current = await customer.messaging.conversations.get(conversation.id);
    while (current.owner !== 'triage' && Date.now() < until) { await Bun.sleep(50); current = await customer.messaging.conversations.get(conversation.id); }
    expect(current.owner).toBe('triage'); expect(calls).toBe(1);
    const claimed = await staff.messaging.support.claim(conversation.id, current.ownerEpoch, { requestId: 'review-staff-claim' });
    expect(claimed.reviewCount).toBe(1); expect(current.reviewCount).toBeUndefined();
    stopReview = staff.messaging.watchReview(conversation.id, page => reviewSnapshots.push(page.items.map(value => value.id)));
    await waitReview(() => reviewSnapshots.at(-1)?.length === 1);
    await expect(customer.messaging.review.list(conversation.id)).rejects.toMatchObject({ status: 403 });
    const items = await staff.messaging.review.list(conversation.id); expect(items.items).toHaveLength(1);
    const old = items.items[0]!, detail = await staff.messaging.review.get(conversation.id, old.id);
    expect(detail).toMatchObject({ reason: 'PROVIDER_OUTCOME_UNKNOWN', draftText: null }); expect(detail.history).toHaveLength(1);
    await expect(staff.messaging.review.retry(conversation.id, old.id, claimed.ownerEpoch, false as true, { requestId: 'review-no-ack' })).rejects.toMatchObject({ status: 422 });
    const options = { requestId: 'review-explicit-retry' }, accepted = await staff.messaging.review.retry(conversation.id, old.id, claimed.ownerEpoch, true, options);
    expect(accepted.replacementJobId).not.toBe(old.id);
    expect(await staff.messaging.review.retry(conversation.id, old.id, claimed.ownerEpoch, true, options)).toEqual(accepted);
    await waitReview(() => reviewSnapshots.at(-1)?.length === 0);
    release();
    const deadline = Date.now() + 10000; let messages = await customer.messaging.messages.list(conversation.id);
    while (!messages.items.some(row => row.authorKind === 'assistant') && Date.now() < deadline) { await Bun.sleep(50); messages = await customer.messaging.messages.list(conversation.id); }
    expect(calls).toBe(2); expect(messages.items.filter(row => row.authorKind === 'assistant')).toHaveLength(1);
    const retained = await staff.messaging.review.get(conversation.id, old.id);
    expect(retained.reason).toBe(detail.reason); expect(retained.history).toEqual(detail.history); expect(retained.resolution).toEqual(accepted);
    expect((await staff.messaging.review.list(conversation.id)).items).toEqual([]);
    await f.zero.logging!.flush();
    const evidence = await staff.logging.page('audit', { family: 'communications' });
    expect(evidence.events.some(row => row.event.action === 'messaging.review.detail.prepared')).toBe(true);
    expect(JSON.stringify(evidence)).not.toContain('Synthetic review request.'); expect(JSON.stringify(evidence)).not.toContain('Synthetic reviewed replacement answer.');
  } finally { release(); stopReview?.(); staff.disconnect(); customer.disconnect(); await f.close(); await provider.stop(true); }
}, 90000);

/** Actual loopback provider transport; the real AI gateway, Torrent, Guardian and private actors remain in the path. */
test('independent assistant jobs run concurrently without holding message commits; takeover fences the old answer and provider evidence remains private', async () => {
  const entered: string[] = [], releases = new Map<string, () => void>(), faults: string[] = [];
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    if (new URL(request.url).pathname !== '/v1/chat/completions') return new Response(null, { status: 404 });
    const input = await request.json() as { messages?: unknown }, text = JSON.stringify(input.messages);
    const marker = ['CUSTOMER_FIRST_PRIVATE_MARKER', 'CUSTOMER_SECOND_PRIVATE_MARKER'].find(value => text.includes(value));
    if (!marker) { faults.push('Missing synthetic marker'); return new Response(null, { status: 400 }); }
    entered.push(marker);
    await new Promise<void>(resolve => { releases.set(marker, resolve); });
    return Response.json({ id: 'synthetic-' + marker, object: 'chat.completion', created: 1, model: 'chat',
      choices: [{ index: 0, message: { role: 'assistant', content: 'SYNTHETIC_PRIVATE_ANSWER_' + marker }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } });
  } });
  const f = await fixture(false, 'all', 'http://127.0.0.1:' + provider.port + '/v1').catch(async failure => { await provider.stop(true); throw failure; });
  const staff = f.client(), first = f.peer(), second = f.peer();
  const until = async (condition: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 10000;
    while (!await condition()) { if (Date.now() >= deadline) throw new Error('Synthetic messaging activity did not reach its expected boundary.'); await Bun.sleep(20); }
  };
  try {
    await enroll(staff, 'assistant-staff'); await enroll(first, 'assistant-first'); await enroll(second, 'assistant-second');
    const a = await first.messaging.support.open({}, { requestId: 'assistant-open-first' });
    const b = await second.messaging.support.open({}, { requestId: 'assistant-open-second' });
    await first.messaging.messages.send(a.id, { text: 'CUSTOMER_FIRST_PRIVATE_MARKER' }, { requestId: 'assistant-turn-first' });
    await second.messaging.messages.send(b.id, { text: 'CUSTOMER_SECOND_PRIVATE_MARKER' }, { requestId: 'assistant-turn-second' });
    await until(() => entered.length === 2);
    expect(new Set(entered).size).toBe(2);
    // Both provider requests are held. Foreground reads and accepted writes
    // above must already have finished instead of waiting behind either call.
    expect((await first.messaging.messages.list(a.id)).items.map(row => row.authorKind)).toEqual(['user']);
    releases.get('CUSTOMER_SECOND_PRIVATE_MARKER')!();
    await until(async () => (await second.messaging.messages.list(b.id)).items.some(row => row.authorKind === 'assistant'));
    expect((await first.messaging.messages.list(a.id)).items.map(row => row.authorKind)).toEqual(['user']);
    const taken = await staff.messaging.support.claim(a.id, a.ownerEpoch, { requestId: 'assistant-human-takeover' });
    expect(taken.owner).toBe('human');
    releases.get('CUSTOMER_FIRST_PRIVATE_MARKER')!();
    await until(() => f.zero.workflows!.list().every(row => ['completed', 'failed', 'cancelled'].includes(row.status)));
    expect((await first.messaging.messages.list(a.id)).items.map(row => row.authorKind)).toEqual(['user']);
    expect(entered).toHaveLength(2); expect(faults).toEqual([]);
    await f.zero.logging!.flush();
    const evidence = await f.zero.logging!.page('audit', { kind: 'platform' }, { family: 'ai', limit: 100 });
    expect(evidence.events.some(row => row.event.action === 'ai.provider.completed' && row.event.origin === 'provider' && row.event.evidence === 'provider-confirmed')).toBe(true);
    const retained = JSON.stringify({ evidence, diagnostics: f.diagnostics.query({ limit: 1000 }), workflows: f.zero.workflows!.list() });
    for (const secret of ['CUSTOMER_FIRST_PRIVATE_MARKER', 'CUSTOMER_SECOND_PRIVATE_MARKER', 'SYNTHETIC_PRIVATE_ANSWER_', 'synthetic-local-key']) expect(retained).not.toContain(secret);
  } finally {
    for (const release of releases.values()) release();
    staff.disconnect(); first.disconnect(); second.disconnect();
    try { await f.close(); } finally { await provider.stop(true); }
  }
}, 90000);

test('exact transport replay cannot disclose a retained message after removal, since-join readmission or deletion', async () => {
  const f = await fixture(false, 'since-join'), alice = f.client(), owner = f.peer();
  try {
    await enroll(alice, 'replay-alice'); await enroll(owner, 'replay-owner');
    const conversation = await owner.messaging.conversations.create({ kind: 'group', userIds: [alice.user!.userId] }, { requestId: 'private-replay-create' });
    const input = { text: 'Synthetic retained private message' }, options = { requestId: 'private-replay-send' };
    const sent = await alice.messaging.messages.send(conversation.id, input, options);
    await owner.messaging.conversations.removeParticipant(conversation.id, conversation.revision, alice.user!.userId, { requestId: 'private-replay-remove' });
    await expect(alice.messaging.messages.get(conversation.id, sent.id)).rejects.toMatchObject({ status: 404 });
    await expect(alice.messaging.conversations.people(conversation.id)).rejects.toMatchObject({ status: 404 });
    await expect(alice.messaging.messages.send(conversation.id, input, options)).rejects.toMatchObject({ status: 409 });
    const receipt = await alice.messaging.receipt(options.requestId);
    expect(receipt).toMatchObject({ requestId: options.requestId, resourceId: sent.id }); expect(JSON.stringify(receipt)).not.toContain(input.text);
    const updated = await owner.messaging.conversations.get(conversation.id);
    await owner.messaging.conversations.addParticipant(conversation.id, updated.revision, alice.user!.userId, { requestId: 'private-replay-readmit' });
    expect((await alice.messaging.messages.list(conversation.id)).items).toEqual([]);
    await expect(alice.messaging.messages.get(conversation.id, sent.id)).rejects.toMatchObject({ status: 404 });
    await expect(alice.messaging.messages.send(conversation.id, input, options)).rejects.toMatchObject({ status: 409 });
    const freshInput = { text: 'Synthetic current history' }, freshOptions = { requestId: 'private-replay-fresh' };
    const fresh = await alice.messaging.messages.send(conversation.id, freshInput, freshOptions);
    expect((await alice.messaging.messages.remove(conversation.id, fresh.id, fresh.revision, { requestId: 'private-replay-delete' })).deleted).toBe(true);
    const replayed = await alice.messaging.messages.send(conversation.id, freshInput, freshOptions);
    expect(replayed.deleted).toBe(true); expect(replayed.text).toBe('');
  } finally { alice.disconnect(); owner.disconnect(); await f.close(); }
}, 90000);

test('native private attachments qualify allocation, bytes, immutable association, delivery, membership revocation and retained restart', async () => {
  const f = await fixture(); let alice = f.client(), bob = f.peer(); const carol = f.peer();
  try {
    await enroll(alice, 'file-alice'); await enroll(bob, 'file-bob'); await enroll(carol, 'file-carol');
    const conversation = await alice.messaging.conversations.create({ kind: 'group', userIds: [bob.user!.userId] }, { requestId: 'files-conversation' });
    const bytes = new TextEncoder().encode('Synthetic confidential orchid attachment.'), checksum = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    const input = { fileName: 'confidential-synthetic-file.txt', mimeType: 'text/plain', sizeBytes: bytes.byteLength, checksum };
    const allocated = await alice.messaging.attachments.allocate(conversation.id, input, { requestId: 'file-allocate' });
    expect(allocated.state).toBe('allocated');
    await expect(bob.messaging.attachments.get(conversation.id, allocated.id)).rejects.toMatchObject({ status: 404 });
    await expect(carol.messaging.attachments.get(conversation.id, allocated.id)).rejects.toMatchObject({ status: 404 });
    const uploaded = await alice.messaging.attachments.upload(conversation.id, allocated.id, bytes, { requestId: 'file-upload' });
    expect(uploaded).toMatchObject({ state: 'ready', checksum, sizeBytes: bytes.byteLength });
    expect((await alice.messaging.attachments.upload(conversation.id, allocated.id, new Uint8Array([9]), { requestId: 'file-upload' })).checksum).toBe(checksum);
    const sent = await alice.messaging.messages.send(conversation.id, { text: '', attachmentIds: [allocated.id] }, { requestId: 'file-send' });
    expect(sent.attachmentIds).toEqual([allocated.id]);
    expect((await bob.messaging.messages.list(conversation.id, { shared: 'attachments' })).items.map(row => row.attachmentIds)).toEqual([[allocated.id]]);
    const download = await bob.messaging.attachments.download(conversation.id, allocated.id);
    expect(await download.text()).toBe(new TextDecoder().decode(bytes));
    expect((await bob.messaging.attachments.get(conversation.id, allocated.id)).messageId).toBe(sent.id);
    expect((await fetch(f.origin + '/api/messaging/conversations/' + conversation.id + '/attachments/' + allocated.id + '/content')).status).toBe(401);
    await expect(alice.messaging.attachments.remove(conversation.id, allocated.id, { requestId: 'file-remove-attached' })).rejects.toMatchObject({ status: 422 });
    await expect(alice.messaging.attachments.allocate(conversation.id, { ...input, fileName: 'changed.txt' }, { requestId: 'file-allocate' })).rejects.toMatchObject({ status: 409 });
    const bad = await alice.messaging.attachments.allocate(conversation.id, { ...input, checksum: '0'.repeat(64) }, { requestId: 'file-bad-allocate' });
    await expect(alice.messaging.attachments.upload(conversation.id, bad.id, bytes, { requestId: 'file-bad-upload' })).rejects.toMatchObject({ status: 400, code: 'STORAGE_INPUT_INVALID' });
    expect((await alice.messaging.attachments.get(conversation.id, bad.id)).state).toBe('allocated');
    expect(await alice.messaging.attachments.remove(conversation.id, bad.id, { requestId: 'file-bad-remove' })).toEqual({ removed: true });
    expect(await alice.messaging.receipt('file-bad-remove')).toMatchObject({ operation: 'attachment.remove', requestId: 'file-bad-remove' });
    await alice.messaging.conversations.removeParticipant(conversation.id, conversation.revision, bob.user!.userId, { requestId: 'file-remove-bob' });
    await expect(bob.messaging.attachments.download(conversation.id, allocated.id)).rejects.toMatchObject({ status: 404 });
    await f.zero.logging!.flush();
    const audit = await alice.logging.page('audit', { family: 'records' });
    expect(JSON.stringify(audit)).not.toContain(input.fileName); expect(JSON.stringify(audit)).not.toContain('confidential orchid');
    alice.disconnect(); bob.disconnect(); carol.disconnect(); await f.restart(); alice = f.client(); bob = f.peer();
    await alice.login('file-alice', PASSWORD); expect(await (await alice.messaging.attachments.download(conversation.id, allocated.id)).text()).toBe(new TextDecoder().decode(bytes));
  } finally { alice.disconnect(); bob.disconnect(); carol.disconnect(); await f.close(); }
}, 90000);

test('strict audit admission gates native messaging and a healthy live stream observes committed inserts without recreating identities', async () => {
  const f = await fixture(true), alice = f.client(), bob = f.peer(); let stop: (() => void) | undefined;
  try {
    await alice.register({ username: 'strict-alice', email: 'strict-alice@example.test', password: PASSWORD });
    await expect(alice.messaging.capabilities()).rejects.toMatchObject({ status: 428 });
    const policy = await alice.logging.collectionPolicy(); await alice.logging.observe([], { policyVersion: policy.delivery!.policyVersion });
    await enroll(bob, 'strict-bob');
    const conversation = await alice.messaging.conversations.create({ userIds: [bob.user!.userId] }, { requestId: 'strict-create' });
    let resolve!: () => void; const observed = new Promise<void>(done => { resolve = done; }), errors: unknown[] = [], seen: string[] = [];
    stop = bob.messaging.watchMessages(conversation.id, page => { for (const row of page.items) if (!seen.includes(row.id)) seen.push(row.id); if (page.items.length) resolve(); }, { onError: error => errors.push(error) });
    const sent = await alice.messaging.messages.send(conversation.id, { text: 'Synthetic live message' }, { requestId: 'live-message' });
    await Promise.race([observed, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('No native messaging projection.')), 5000))]);
    expect(seen).toContain(sent.id); expect(errors).toEqual([]);
    bob.messaging.clear(); const retired = seen.length; await Bun.sleep(100); expect(seen.length).toBe(retired);
  } finally { stop?.(); alice.disconnect(); bob.disconnect(); await f.close(); }
}, 90000);

test('native sockets bind typing to canonical conversation/staff membership, actor tabs, short expiry and prompt membership revocation', async () => {
  const f = await fixture(), alice = f.client(), bob = f.peer(), outsider = f.peer();
  const sockets: Awaited<ReturnType<typeof messagingTypingSocket>>[] = [];
  try {
    await enroll(alice, 'typing-staff'); await enroll(bob, 'typing-customer'); await enroll(outsider, 'typing-outsider');
    const token = async (client: TestClient, username: string) => {
      const result = await client.login(username, PASSWORD);
      if (!('accessToken' in result)) throw new Error('Synthetic single-tenant sign-in did not complete.');
      return result.accessToken;
    };
    const staffToken = await token(alice, 'typing-staff'), customerToken = await token(bob, 'typing-customer'), outsiderToken = await token(outsider, 'typing-outsider');
    const a = await messagingTypingSocket(f.origin, staffToken); sockets.push(a);
    const b = await messagingTypingSocket(f.origin, customerToken); sockets.push(b);
    const c = await messagingTypingSocket(f.origin, outsiderToken); sockets.push(c);
    const support = await bob.messaging.support.open({ title: '' }, { requestId: 'typing-support' });
    await alice.messaging.support.claim(support.id, support.ownerEpoch, { requestId: 'typing-claim' });
    const publicTopic = 'typing:' + messagingTypingRoom(support.id), privateTopic = 'typing:' + messagingTypingRoom(support.id, 'staff');
    for (const [peer, topic] of [[a, publicTopic], [b, publicTopic], [a, privateTopic]] as const) {
      peer.send({ type: 'ephemeral.subscribe', topic });
      await peer.wait(message => message.type === 'ephemeral.snapshot' && message.topic === topic);
    }
    b.send({ type: 'ephemeral.subscribe', topic: privateTopic });
    expect(await b.wait(message => message.type === 'ephemeral.error' && message.topic === privateTopic)).toMatchObject({ code: 'EPHEMERAL_FORBIDDEN' });
    c.send({ type: 'ephemeral.subscribe', topic: publicTopic });
    expect(await c.wait(message => message.type === 'ephemeral.error' && message.topic === publicTopic)).toMatchObject({ code: 'EPHEMERAL_FORBIDDEN' });
    const first = 'user:' + alice.user!.userId + ':session:tabone01', second = 'user:' + alice.user!.userId + ':session:tabtwo02';
    const value = { userId: alice.user!.userId, label: 'Synthetic staff', since: 1, updatedAt: 1, metadata: { activity: 'typing' } };
    a.send({ type: 'ephemeral.set', topic: publicTopic, key: first, value, ttl: 1000 });
    expect(await b.wait(message => message.type === 'ephemeral.change' && message.topic === publicTopic && message.key === first)).toMatchObject({ value, freshness: { ttlMs: 1000 } });
    a.send({ type: 'ephemeral.set', topic: publicTopic, key: second, value, ttl: 5000 });
    await b.wait(message => message.type === 'ephemeral.change' && message.key === second && message.op === 'set');
    a.send({ type: 'ephemeral.delete', topic: publicTopic, key: first });
    await b.wait(message => message.type === 'ephemeral.change' && message.key === first && message.op === 'delete');
    expect(b.messages.some(message => message.type === 'ephemeral.change' && message.key === second && message.op === 'delete')).toBe(false);
    a.send({ type: 'ephemeral.set', topic: publicTopic, key: 'user:' + bob.user!.userId + ':session:forged01', value, ttl: 5000 });
    expect(await a.wait(message => message.type === 'ephemeral.error' && message.key?.includes('forged01') === true)).toMatchObject({ code: 'EPHEMERAL_KEY_NOT_OWNED' });
    a.send({ type: 'ephemeral.set', topic: publicTopic, key: first, value, ttl: 999 });
    expect(await a.wait(message => message.type === 'ephemeral.error' && message.key === first)).toMatchObject({ code: 'EPHEMERAL_INVALID_TTL' });
    a.send({ type: 'ephemeral.set', topic: privateTopic, key: first, value: { ...value, metadata: { activity: 'recording' } }, ttl: 1000 });
    await a.wait(message => message.type === 'ephemeral.change' && message.topic === privateTopic && message.op === 'set');
    // Values become stale at TTL independently from the normal five-second
    // server cleanup sweep. Observe that sweep, not an assumed sub-4s phase.
    await a.wait(message => message.type === 'ephemeral.change' && message.topic === privateTopic && message.op === 'delete', 7000);
    expect(b.messages.some(message => message.type === 'ephemeral.change' && message.topic === privateTopic)).toBe(false);
    const group = await alice.messaging.conversations.create({ kind: 'group', userIds: [bob.user!.userId] }, { requestId: 'typing-group' });
    const groupTopic = 'typing:' + messagingTypingRoom(group.id);
    b.send({ type: 'ephemeral.subscribe', topic: groupTopic });
    await b.wait(message => message.type === 'ephemeral.snapshot' && message.topic === groupTopic);
    await alice.messaging.conversations.removeParticipant(group.id, group.revision, bob.user!.userId, { requestId: 'typing-remove' });
    expect(await b.wait(message => message.type === 'ephemeral.error' && message.topic === groupTopic && message.revoked === true)).toMatchObject({ code: 'EPHEMERAL_FORBIDDEN' });
  } finally { await Promise.all(sockets.map(socket => socket.close())); alice.disconnect(); bob.disconnect(); outsider.disconnect(); await f.close(); }
}, 90000);

test('accepted public sends create one generic native notification for eligible peers; deletion, replay and restart never recreate it or grant transcript access', async () => {
  const f = await fixture(false, 'all', undefined, true); let alice = f.client(), bob = f.peer(); const outsider = f.peer();
  const notices = async (client: TestClient) => (await client.fetch<{ notifications: { notification_id: string; title: string; body: string | null; metadata: string | null; target_value: string; action_url: string; receipt: unknown }[] }>('/notifications')).notifications;
  try {
    await enroll(alice, 'notice-alice'); await enroll(bob, 'notice-bob'); await enroll(outsider, 'notice-outsider');
    const conversation = await alice.messaging.conversations.create({ kind: 'group', userIds: [bob.user!.userId] }, { requestId: 'notice-group' });
    const options = { requestId: 'notice-send' }, message = { text: 'SYNTHETIC_PRIVATE_NOTICE_SOURCE_TEXT' };
    const sent = await alice.messaging.messages.send(conversation.id, message, options);
    let page = await notices(bob); const deadline = Date.now() + 10000;
    while (!page.length && Date.now() < deadline) { await Bun.sleep(50); page = await notices(bob); }
    expect(page).toHaveLength(1);
    const notice = page[0]!;
    expect(notice).toMatchObject({ title: 'New message', body: null, action_url: '/app/messages?conversation=' + conversation.id, receipt: null });
    expect(JSON.parse(notice.metadata!)).toEqual({ zero: { version: 1, kind: 'chat', conversationId: conversation.id, messageId: sent.id } });
    expect(JSON.parse(notice.target_value)).toEqual([bob.user!.userId]); expect(JSON.stringify(page)).not.toContain(message.text);
    expect(await notices(alice)).toEqual([]); expect(await notices(outsider)).toEqual([]);
    await bob.messaging.conversations.markRead(conversation.id, sent.sequence, { requestId: 'notice-chat-read' });
    expect((await notices(bob))[0]!.receipt).toBeNull();
    await alice.messaging.conversations.removeParticipant(conversation.id, conversation.revision, bob.user!.userId, { requestId: 'notice-remove-bob' });
    await expect(bob.messaging.messages.list(conversation.id)).rejects.toMatchObject({ status: 404 });
    await alice.fetch('/notifications/' + notice.notification_id, { method: 'DELETE' });
    await alice.messaging.messages.send(conversation.id, message, options); await Bun.sleep(100);
    expect(await notices(bob)).toEqual([]);
    alice.disconnect(); bob.disconnect(); outsider.disconnect(); await f.restart(); alice = f.client(); bob = f.peer();
    await alice.login('notice-alice', PASSWORD); await bob.login('notice-bob', PASSWORD);
    await alice.messaging.messages.send(conversation.id, message, options); await Bun.sleep(100);
    expect(await notices(bob)).toEqual([]);
  } finally { alice.disconnect(); bob.disconnect(); outsider.disconnect(); await f.close(); }
}, 90000);

test('a native notification error after its real receiver commit is reconciled once without another notice or overwriting the failed workflow', async () => {
  const f = await fixture(false, 'all', undefined, true), alice = f.client(), bob = f.peer();
  const service = f.zero.notifications!; const publish = service.notifyUsersOnce.bind(service); let calls = 0;
  service.notifyUsersOnce = (...args) => { const result = publish(...args); if (++calls === 1) throw new Error('Synthetic error after the native receiver committed.'); return result; };
  try {
    await enroll(alice, 'notice-recovery-alice'); await enroll(bob, 'notice-recovery-bob');
    const conversation = await alice.messaging.conversations.create({ userIds: [bob.user!.userId] }, { requestId: 'notice-recovery-conversation' });
    await alice.messaging.messages.send(conversation.id, { text: 'PRIVATE_NATIVE_NOTICE_RECOVERY_SOURCE' }, { requestId: 'notice-recovery-send' });
    const deadline = Date.now() + 10000;
    while (calls < 2 && Date.now() < deadline) await Bun.sleep(20);
    expect(calls).toBe(2);
    const page = await bob.fetch<{ notifications: { notification_id: string; body: string | null }[] }>('/notifications');
    expect(page.notifications).toHaveLength(1); expect(page.notifications[0]!.body).toBeNull();
    let runs = f.zero.workflows!.list();
    while (!runs.some(run => run.name === 'zero.messaging.job.v1' && run.status === 'completed') && Date.now() < deadline) { await Bun.sleep(20); runs = f.zero.workflows!.list(); }
    const failed = runs.filter(run => run.name === 'zero.messaging.job.v1' && run.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(runs.filter(run => run.name === 'zero.messaging.job.v1' && run.status === 'completed')).toHaveLength(1);
    expect(JSON.stringify(runs)).not.toContain('PRIVATE_NATIVE_NOTICE_RECOVERY_SOURCE');
    expect(JSON.stringify(runs)).not.toContain('Synthetic error after the native receiver committed.');
  } finally { service.notifyUsersOnce = publish; alice.disconnect(); bob.disconnect(); await f.close(); }
}, 90000);

test('native HTTP and SDK expose an unrecoverable peer notice only to its sender and dismiss it without resending', async () => {
  const f = await fixture(false, 'all', undefined, true), alice = f.client(), bob = f.peer();
  const service = f.zero.notifications!, publish = service.notifyUsersOnce.bind(service); let calls = 0;
  service.notifyUsersOnce = () => { calls++; throw new AuthError('Synthetic invalid native notice, no real user data.', 'NOTIFICATION_INPUT_INVALID', 422); };
  try {
    await enroll(alice, 'notice-review-alice'); await enroll(bob, 'notice-review-bob');
    const conversation = await alice.messaging.conversations.create({ userIds: [bob.user!.userId] }, { requestId: 'notice-review-chat' });
    await alice.messaging.messages.send(conversation.id, { text: 'PRIVATE_PEER_NOTICE_SOURCE' }, { requestId: 'notice-review-send' });
    let page = await alice.messaging.review.list(conversation.id); const deadline = Date.now() + 12000;
    while (!page.items.length && Date.now() < deadline) { await Bun.sleep(30); page = await alice.messaging.review.list(conversation.id); }
    expect(page.items).toHaveLength(1); expect(calls).toBe(1);
    expect((await alice.messaging.conversations.get(conversation.id)).reviewCount).toBe(1);
    expect((await bob.messaging.review.list(conversation.id)).items).toHaveLength(0);
    await expect(bob.messaging.review.get(conversation.id, page.items[0]!.id)).rejects.toMatchObject({ status: 404 });
    const detail = await alice.messaging.review.get(conversation.id, page.items[0]!.id);
    expect(detail.kind).toBe('notification'); expect(detail.draftText).toBeNull();
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_PEER_NOTICE_SOURCE');
    expect(JSON.stringify(detail)).not.toContain('Synthetic invalid native notice');
    const intent = { requestId: 'notice-review-dismiss' };
    const resolution = await alice.messaging.review.dismiss(conversation.id, detail.id, conversation.ownerEpoch, intent);
    expect(await alice.messaging.review.dismiss(conversation.id, detail.id, conversation.ownerEpoch, intent)).toEqual(resolution);
    expect((await alice.messaging.review.list(conversation.id)).items).toHaveLength(0); expect(calls).toBe(1);
    expect((await bob.messaging.messages.list(conversation.id)).items).toHaveLength(1);
  } finally { service.notifyUsersOnce = publish; alice.disconnect(); bob.disconnect(); await f.close(); }
}, 90000);
