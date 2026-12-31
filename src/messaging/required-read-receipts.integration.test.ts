/** Real managed Guardian, messaging HTTP, SDK projections and the private Fabric writer. */
import { expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { derivePkceS256Challenge } from '../auth/native';
import type { DurableMessage } from './contracts';
import { portalFixture } from './test-support/portal-fixture';

const required = { support: false, directReadReceipts: 'required' } as const;

test('installing required receipts honors future advances without inventing past reads or overwriting either preference', async () => {
  const f = await portalFixture({ messaging: { support: false } });
  const alice = f.peer(), bob = f.peer();
  const a = alice.messaging.conversations, b = bob.messaging.conversations;
  const restart = async () => {
    alice.close(); bob.close();
    await f.restart();
    await alice.login('receipt-alice'); await bob.login('receipt-bob');
  };
  try {
    await alice.register('receipt-alice'); await bob.register('receipt-bob');
    const { id } = await a.create({ kind: 'direct', userIds: [bob.id] }, { requestId: 'direct' });
    expect(await alice.messaging.capabilities()).toMatchObject({ directReadReceipts: 'mutual', readSharing: true });
    const old = { enabled: false, mutual: false, revision: 2 };
    for (const api of [a, b]) {
      expect(await api.readSharing(id)).toEqual({ enabled: false, mutual: false, revision: 0 });
      await api.setReadSharing(id, true, 0, { requestId: 'opt-in' });
      expect(await api.setReadSharing(id, false, 1, { requestId: 'opt-out' })).toEqual(old);
    }
    const prior = await alice.messaging.messages.send(id, { text: 'Previously read' }, { requestId: 'prior' });
    await b.markRead(id, prior.sequence, { requestId: 'prior-read' });
    expect(await a.readTime(id, prior.id)).toEqual({ readAt: null });
    expect(await alice.messaging.messages.get(id, prior.id)).not.toHaveProperty('readAt');
    const pending = await alice.messaging.messages.send(id, { text: 'Still unread' }, { requestId: 'pending' });

    // A second direct chat keeps both original grants through the policy switch.
    const ongoing = await a.create({ kind: 'direct', userIds: [bob.id] }, { requestId: 'ongoing' });
    for (const api of [a, b]) await api.setReadSharing(ongoing.id, true, 0, { requestId: 'ongoing-on' });
    const earlier = await bob.messaging.messages.send(ongoing.id, { text: 'Earlier' }, { requestId: 'earlier' });
    await a.markRead(ongoing.id, earlier.sequence, { requestId: 'earlier-read' });
    const voluntary = await b.readTime(ongoing.id, earlier.id);
    expect(voluntary.readAt).toBeNumber();

    f.config.messaging = required;
    await restart();
    expect(await bob.messaging.capabilities()).toMatchObject({ directReadReceipts: 'required', readSharing: false });
    expect((await bob.messaging.messages.get(ongoing.id, earlier.id)).readAt).toEqual(voluntary.readAt);
    const later = await bob.messaging.messages.send(ongoing.id, { text: 'Later' }, { requestId: 'later' });
    await a.markRead(ongoing.id, later.sequence, { requestId: 'later-read' });
    expect((await b.readTime(ongoing.id, later.id)).readAt).toBeNumber();
    const forbidden = { code: 'MESSAGING_FORBIDDEN', status: 403 };
    for (const api of [a, b]) {
      expect(await api.readSharing(id)).toMatchObject({ policy: 'required', enabled: true, mutual: true });
      // Both a retransmitted pre-upgrade command and a fresh settings request must be fenced.
      await expect(api.setReadSharing(id, false, 1, { requestId: 'opt-out' })).rejects.toMatchObject(forbidden);
      await expect(api.setReadSharing(id, true, 2, { requestId: 'force-on' })).rejects.toMatchObject(forbidden);
      await expect(api.setReadSharing(id, false, 2, { requestId: 'force-off' })).rejects.toMatchObject(forbidden);
    }
    await b.markRead(id, prior.sequence, { requestId: 'unchanged' });
    expect(await a.readTime(id, prior.id)).toEqual({ readAt: null });
    expect(await a.readTime(id, pending.id)).toEqual({ readAt: null });
    await b.markRead(id, pending.sequence, { requestId: 'new-read' });
    const receipt = await a.readTime(id, pending.id);
    expect(receipt.readAt).toBeNumber();
    expect((await alice.messaging.messages.get(id, pending.id)).readAt).toEqual(receipt.readAt);
    expect(await a.readTime(id, prior.id)).toEqual({ readAt: null });
    const other = await bob.messaging.messages.send(id, { text: 'Other' }, { requestId: 'other' });
    await a.markRead(id, other.sequence, { requestId: 'other-read' });
    expect((await bob.messaging.messages.get(id, other.id)).readAt).toBeNumber();

    // Required reads survive owner rotation. Leaving the policy restores the exact prior choices.
    await restart();
    expect(await a.readTime(id, pending.id)).toEqual(receipt);
    f.config.messaging = { support: false };
    await restart();
    expect(await b.readTime(ongoing.id, earlier.id)).toEqual(voluntary);
    expect(await b.readTime(ongoing.id, later.id)).toEqual({ readAt: null });
    expect(await a.readSharing(id)).toEqual(old);
    expect(await b.readSharing(id)).toEqual(old);
    expect(await a.readTime(id, pending.id)).toEqual({ readAt: null });
    expect((await alice.messaging.messages.list(id)).items.every(item => !('readAt' in item))).toBe(true);
    await a.setReadSharing(id, true, 2, { requestId: 'restore-a' });
    await b.setReadSharing(id, true, 2, { requestId: 'restore-b' });
    expect(await a.readTime(id, pending.id)).toEqual({ readAt: null });
  } finally {
    await f.close();
    await rm(f.config.projectRoot!, { recursive: true, force: true });
  }
}, 90000);

test('required SDK and live projections acknowledge only the reader, direction and message actually covered', async () => {
  const f = await portalFixture({ messaging: required });
  const alice = f.peer(), bob = f.peer(), outsider = f.peer();
  const stops: Array<() => void> = [];
  try {
    await alice.register('live-alice'); await bob.register('live-bob'); await outsider.register('live-outsider');
    const a = alice.messaging, b = bob.messaging;
    const { id } = await a.conversations.create({ kind: 'direct', userIds: [bob.id] }, { requestId: 'direct' });
    const first = await a.messages.send(id, { text: 'First' }, { requestId: 'first' });
    const second = await a.messages.send(id, { text: 'Second' }, { requestId: 'second' });
    const reply = await b.messages.send(id, { text: 'Reply' }, { requestId: 'reply' });
    await expect(outsider.messaging.messages.get(id, first.id)).rejects.toMatchObject({ status: 404 });
    await expect(outsider.messaging.conversations.readTime(id, first.id)).rejects.toMatchObject({ status: 404 });
    await expect(outsider.messaging.conversations.markRead(id, first.sequence, { requestId: 'intruder' }))
      .rejects.toMatchObject({ status: 404 });
    await expect(bob.json('/api/messaging/conversations/' + id + '/read', {
      method: 'POST', headers: { 'Idempotency-Key': 'forged' }, body: { throughSequence: first.sequence, readAt: Date.now() },
    })).rejects.toMatchObject({ status: 422 });
    await expect(b.conversations.markRead(id, reply.sequence + 1, { requestId: 'future' })).rejects.toMatchObject({ status: 422 });

    const errors: unknown[] = [];
    const watch = (client: typeof a) => {
      let items: readonly DurableMessage[] = [];
      stops.push(client.watchMessages(id, page => { items = page.items; }, {
        query: { limit: 50 }, onError: error => errors.push(error),
      }));
      return (message: DurableMessage) => items.find(row => row.id === message.id);
    };
    const seenByAlice = watch(a), seenByBob = watch(b);
    let preview: DurableMessage | null | undefined;
    stops.push(b.watchConversations(page => { preview = page.items.find(row => row.id === id)?.lastMessage; },
      { onError: error => errors.push(error) }));
    let detail: number | null | undefined;
    stops.push(a.watchReadTime!(id, first.id, value => { detail = value.readAt; }, { onError: error => errors.push(error) }));
    const until = async (condition: () => boolean) => {
      // Only SSE updates can satisfy these checks. The quiet reauthorization interval is ten seconds.
      const deadline = performance.now() + 4000;
      while (!condition() && !errors.length && performance.now() < deadline) await Bun.sleep(20);
      expect(errors).toEqual([]);
      expect(condition()).toBe(true);
    };
    await until(() => Boolean(seenByAlice(first) && seenByBob(reply)) && detail === null && preview?.id === reply.id);
    expect(seenByAlice(first)?.readAt ?? null).toBeNull();
    expect(seenByBob(reply)?.readAt ?? null).toBeNull();
    expect(preview?.readAt ?? null).toBeNull();
    const start = Date.now();
    await b.conversations.markRead(id, first.sequence, { requestId: 'read-first' });
    const end = Date.now();
    const proof = await a.conversations.readTime(id, first.id);
    expect(proof.readAt).toBeGreaterThanOrEqual(start);
    expect(proof.readAt).toBeLessThanOrEqual(end);
    await until(() => seenByAlice(first)?.readAt === proof.readAt && seenByBob(first)?.readAt === proof.readAt && detail === proof.readAt);
    expect(seenByAlice(first)).not.toHaveProperty('receiptPeerId');
    expect(seenByAlice(second)?.readAt ?? null).toBeNull();
    expect(seenByBob(first)?.readAt).toEqual(proof.readAt);
    expect(await b.conversations.readTime(id, first.id)).toEqual(proof);
    expect((await a.messages.list(id, { search: 'First' })).items[0]?.readAt).toEqual(proof.readAt);
    expect((await a.messages.get(id, first.id)).readAt).toEqual(proof.readAt);
    expect((await b.messages.get(id, first.id)).readAt).toEqual(proof.readAt);

    await b.conversations.markRead(id, first.sequence, { requestId: 'read-first' });
    await b.conversations.markRead(id, 0, { requestId: 'older' });
    expect(await a.conversations.readTime(id, first.id)).toEqual(proof);
    expect(await a.conversations.readTime(id, second.id)).toEqual({ readAt: null });

    await a.conversations.markRead(id, reply.sequence, { requestId: 'read-reply' });
    const reverse = await b.conversations.readTime(id, reply.id);
    expect(reverse.readAt).toBeNumber();
    await until(() => seenByBob(reply)?.readAt === reverse.readAt && seenByAlice(reply)?.readAt === reverse.readAt && preview?.readAt === reverse.readAt);
    expect(preview).not.toHaveProperty('receiptPeerId');
    expect((await b.conversations.get(id)).lastMessage?.readAt).toEqual(reverse.readAt);
    expect((await a.conversations.get(id)).lastMessage?.readAt).toEqual(reverse.readAt);
    expect(seenByAlice(reply)?.readAt).toEqual(reverse.readAt);
    await b.contacts.block(alice.id, { requestId: 'block' });
    await until(() => detail === null && seenByAlice(first)?.readAt == null && seenByBob(first)?.readAt == null
      && seenByAlice(reply)?.readAt == null && seenByBob(reply)?.readAt == null && preview?.readAt == null);
    expect((await a.messages.get(id, first.id)).readAt ?? null).toBeNull();
    expect(await b.conversations.readTime(id, reply.id)).toEqual({ readAt: null });
    await b.conversations.markRead(id, second.sequence, { requestId: 'blocked-read' });
    await b.contacts.unblock(alice.id, { requestId: 'unblock' });
    expect(await a.conversations.readTime(id, second.id)).toEqual({ readAt: null });
    await a.messages.edit(id, first.id, first.revision, 'Edited', { requestId: 'edit' });
    await b.messages.remove(id, reply.id, reply.revision, { requestId: 'remove' });
    await until(() => seenByAlice(first)?.text === 'Edited' && seenByBob(reply)?.deleted === true);
    expect(seenByAlice(first)?.readAt ?? null).toBeNull();
    expect(seenByBob(reply)?.readAt ?? null).toBeNull();

    const group = await a.conversations.create({ kind: 'group', title: 'Group', userIds: [bob.id] }, { requestId: 'group' });
    const message = await a.messages.send(group.id, { text: 'Group message' }, { requestId: 'group-message' });
    await b.conversations.markRead(group.id, message.sequence, { requestId: 'group-read' });
    expect(await a.messages.get(group.id, message.id)).not.toHaveProperty('readAt');
    await expect(a.conversations.readTime(group.id, message.id)).rejects.toMatchObject({ status: 404 });
  } finally {
    for (const stop of stops) stop();
    await f.close();
    await rm(f.config.projectRoot!, { recursive: true, force: true });
  }
}, 60000);

test('required receipts remain scoped to one direct relationship admission', async () => {
  let users: [string, string] | undefined, epoch = 'first';
  const f = await portalFixture({ messaging: { ...required,
    relationships: () => ({ direct: users ? [{ users, epoch }] : [], groups: [] }),
  } });
  const alice = f.peer(), bob = f.peer();
  try {
    await alice.register('admission-alice'); await bob.register('admission-bob');
    users = [alice.id, bob.id];
    const direct = { userIds: [bob.id], reuseMatchingDirect: true };
    const { id } = await alice.messaging.conversations.create(direct, { requestId: 'open' });
    const message = await alice.messaging.messages.send(id, { text: 'Old admission' }, { requestId: 'sent' });
    await bob.messaging.conversations.markRead(id, message.sequence, { requestId: 'read' });
    expect((await alice.messaging.messages.get(id, message.id)).readAt).toBeNumber();
    epoch = 'second';
    const hidden = { status: 404 };
    await expect(alice.messaging.conversations.readTime(id, message.id)).rejects.toMatchObject(hidden);
    await expect(alice.messaging.conversations.readSharing(id)).rejects.toMatchObject(hidden);
    await expect(alice.messaging.messages.get(id, message.id)).rejects.toMatchObject(hidden);
    await expect(alice.messaging.messages.list(id)).rejects.toMatchObject(hidden);
    await expect(bob.messaging.conversations.markRead(id, message.sequence, { requestId: 'fresh' })).rejects.toMatchObject(hidden);
    const replacement = await alice.messaging.conversations.create(direct, { requestId: 'return' });
    expect(replacement.id).not.toBe(id);
    expect(await alice.messaging.conversations.readTime(replacement.id, message.id)).toEqual({ readAt: null });
  } finally {
    await f.close();
    await rm(f.config.projectRoot!, { recursive: true, force: true });
  }
}, 60000);

test('required direct read policy never enables support, portal or private-note receipts', async () => {
  const f = await portalFixture({ messaging: { portal: true, directReadReceipts: 'required' } });
  const staff = f.peer(), member = f.peer();
  try {
    await staff.register('support-staff'); await member.register('support-member');
    expect(await staff.messaging.capabilities()).toMatchObject({ directReadReceipts: 'required', canSupport: true });
    expect(await member.messaging.capabilities()).not.toHaveProperty('directReadReceipts');
    const thread = await member.messaging.support.open({ mode: 'human' }, { requestId: 'open' });
    const claim = await staff.messaging.support.claim(thread.id, thread.ownerEpoch, { requestId: 'claim' });
    const note = await staff.messaging.messages.send(thread.id, { text: 'Note', visibility: 'staff' }, { requestId: 'note' });
    await staff.messaging.messages.send(thread.id, { text: 'Public', expectedOwnerEpoch: claim.ownerEpoch }, { requestId: 'response' });
    const visible = await member.messaging.messages.list(thread.id);
    expect(visible.items.map(item => item.text)).toEqual(['Public']);
    await member.messaging.conversations.markRead(thread.id, visible.items[0]!.sequence, { requestId: 'read' });
    const staffView = await staff.messaging.messages.list(thread.id);
    expect(staffView.items).toHaveLength(2);
    expect(staffView.items.every(item => !('readAt' in item))).toBe(true);
    await expect(staff.messaging.conversations.readTime(thread.id, note.id)).rejects.toMatchObject({ status: 404 });
  } finally {
    await f.close();
    await rm(f.config.projectRoot!, { recursive: true, force: true });
  }
}, 60000);

test('public native PKCE grants need messaging write scope to acknowledge a read and lose projection access at revocation', async () => {
  const f = await portalFixture({ messaging: required });
  const clientId = 'com.example.receipts', redirect = clientId + ':/oauth/callback';
  try {
    // The fixture reserves a loopback port. Bind the native issuer to that same origin.
    f.config.app = { name: 'Synthetic receipts', publicUrl: f.origin };
    f.config.auth = { bootstrap: 'public', nativeApps: { clients: [{
      clientId, name: 'Synthetic native chat', redirectUris: [redirect],
      scopes: ['openid', 'profile', 'messaging:read', 'messaging:write'],
    }] } };
    await f.restart();
    const alice = f.peer();
    await alice.register('web-sender');
    const registered = await fetch(f.origin + '/auth/register', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mobile-reader', email: 'mobile-reader@example.test', password: 'Synthetic-only-123' }),
    });
    expect(registered.status).toBe(200);
    const bobId = (await registered.json() as { user: { userId: string } }).user.userId;
    const cookie = registered.headers.get('set-cookie')!.split(';', 1)[0]!;
    const form = (path: string, fields: Record<string, string>) => fetch(f.origin + '/auth/oauth/' + path, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams(fields),
      headers: { Origin: f.origin, ...(path === 'authorize' ? { Cookie: cookie } : {}) },
    });
    const grant = async (scope: string) => {
      const verifier = 'v'.repeat(64);
      const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope,
        state: crypto.randomUUID(), nonce: crypto.randomUUID(), code_challenge_method: 'S256',
        code_challenge: await derivePkceS256Challenge(verifier) });
      const consent = await fetch(f.origin + '/auth/oauth/authorize?' + query, { headers: { Cookie: cookie }, redirect: 'manual' });
      expect(consent.status).toBe(200);
      const requestId = (await consent.text()).match(/name="request_id" value="([^"]+)"/)?.[1];
      if (!requestId) throw new Error('Missing synthetic authorization request.');
      const approved = await form('authorize', { request_id: requestId, decision: 'approve' });
      expect(approved.status).toBe(302);
      const target = new URL(approved.headers.get('location')!);
      expect(target.searchParams.get('state')).toBe(query.get('state'));
      const token = await form('token', { grant_type: 'authorization_code', code: target.searchParams.get('code')!,
        client_id: clientId, redirect_uri: redirect, code_verifier: verifier });
      expect(token.status).toBe(200);
      const auth = await token.json() as { access_token: string; refresh_token: string };
      return {
        revoke: () => form('revoke', { client_id: clientId, token: auth.refresh_token }),
        call: (path: string, requestId?: string, body?: object) => fetch(f.origin + '/api/messaging' + path, {
          headers: { Authorization: 'Bearer ' + auth.access_token,
            ...(requestId ? { 'Idempotency-Key': requestId, 'Content-Type': 'application/json' } : {}) },
          ...(requestId ? { method: 'POST', body: JSON.stringify(body) } : {}),
        }),
      };
    };
    const reader = await grant('openid profile messaging:read');
    const writer = await grant('openid profile messaging:read messaging:write');
    const { id } = await alice.messaging.conversations.create({ userIds: [bobId] }, { requestId: 'native-open' });
    const thread = '/conversations/' + id;
    const sent = await alice.messaging.messages.send(id, { text: 'Web' }, { requestId: 'web-sent' });
    const mark = { throughSequence: sent.sequence };
    expect((await reader.call(thread + '/read', 'read-only', mark)).status).toBe(403);
    expect(await alice.messaging.conversations.readTime(id, sent.id)).toEqual({ readAt: null });
    expect((await writer.call(thread + '/read', 'native-read', mark)).status).toBe(200);
    const ownRead = (await alice.messaging.messages.get(id, sent.id)).readAt;
    expect(ownRead).toBeNumber();
    const response = await writer.call(thread + '/messages', 'native-sent', { text: 'Mobile' });
    expect(response.status).toBe(200);
    const reply = await response.json() as DurableMessage;
    await alice.messaging.conversations.markRead(id, reply.sequence, { requestId: 'web-read' });
    const point = thread + '/messages/' + reply.id;
    const message = await reader.call(point);
    expect(message.status).toBe(200);
    const projected = await message.json() as DurableMessage;
    expect(projected).not.toHaveProperty('receiptPeerId');
    const { readAt } = projected;
    expect(readAt).toBeNumber();
    expect(await (await reader.call(point + '/read-time')).json()).toEqual({ readAt });
    const page = await (await reader.call(thread + '/messages?limit=50')).json() as { items: DurableMessage[] };
    expect(page.items.every(item => !('receiptPeerId' in item))).toBe(true);
    expect(page.items.find(item => item.id === reply.id)?.readAt).toEqual(readAt);
    expect(page.items.find(item => item.id === sent.id)?.readAt).toEqual(ownRead);
    expect(await (await reader.call(thread + '/messages/' + sent.id + '/read-time')).json()).toEqual({ readAt: ownRead });
    expect((await reader.revoke()).status).toBe(200);
    expect((await reader.call(point)).status).toBe(401);
    expect((await writer.call(point)).status).toBe(200);
    expect((await writer.revoke()).status).toBe(200);
  } finally {
    await f.close();
    await rm(f.config.projectRoot!, { recursive: true, force: true });
  }
}, 60000);
