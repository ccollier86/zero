/** Managed HTTP end-to-end. No production users, browser profiles or credentials. */
import { expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { portalFixture } from './test-support/portal-fixture';
import { defineEndpoint } from '../frontend/server/server-extensions';

type Notice = { notification_id: string; metadata: string; receipt: { read_at: number | null; seen_at: number | null } | null };
type Peer = ReturnType<Awaited<ReturnType<typeof portalFixture>>['peer']>;
const notices = async (user: Peer) => (await user.json<{ notifications: Notice[] }>('/notifications')).notifications;
async function waitFor(user: Peer, ready: (list: Notice[]) => boolean): Promise<Notice[]> {
  const deadline = Date.now() + 12000;
  let list = await notices(user);
  while (!ready(list) && Date.now() < deadline) { await Bun.sleep(50); list = await notices(user); }
  expect(ready(list)).toBe(true);
  return list;
}
const find = (list: Notice[], id: string) => list.find(n => JSON.parse(n.metadata).zero.messageId === id)!;

test('native cursor policy marks only the authenticated participant and covered ordinary and mention alerts', async () => {
  const f = await portalFixture({ messaging: { notifications: { markReadOnCursor: true } }, workflows: {} });
  const alice = f.peer(), bob = f.peer(), carol = f.peer();
  try {
    await alice.register('reader-alice'); await bob.register('reader-bob'); await carol.register('reader-carol');
    const { id } = await alice.messaging.conversations.create({ kind: 'group', userIds: [bob.id, carol.id] }, { requestId: 'create' });
    const other = await alice.messaging.conversations.create({ kind: 'direct', userIds: [bob.id] }, { requestId: 'other' });
    const send = (target: string, text: string) => alice.messaging.messages.send(target, { text }, { requestId: text });
    const ordinary = await send(id, 'first'), unrelated = await send(other.id, 'elsewhere');
    const label = '@reader-bob';
    const selected = await alice.messaging.messages.send(id, { text: label,
      mentions: [{ userId: bob.id, start: 0, length: label.length }] }, { requestId: 'mention' });
    const newer = await send(id, 'newer');
    const before = await waitFor(bob, rows => rows.length === 4);
    expect(JSON.parse(find(before, selected.id).metadata).zeroMention).toBe(true);
    expect(before.every(row => row.receipt === null)).toBe(true);
    await waitFor(carol, rows => rows.length === 3);
    const read = () => bob.messaging.conversations.markRead(id, selected.sequence, { requestId: 'read' });
    expect(await read()).toEqual({ throughSequence: selected.sequence, unreadCount: 1 });
    const after = await waitFor(bob, rows => rows.filter(row => row.receipt?.read_at).length === 2);
    const firstRead = find(after, ordinary.id).receipt;
    expect(firstRead?.seen_at).toBeNumber(); expect(firstRead?.read_at).toBeNumber();
    expect(find(after, selected.id).receipt?.read_at).toBeNumber();
    expect(find(after, newer.id).receipt).toBeNull();
    expect(find(after, unrelated.id).receipt).toBeNull();
    expect((await notices(carol)).every(n => n.receipt === null)).toBe(true);
    expect((await alice.messaging.conversations.readTime(other.id, unrelated.id)).readAt).toBeNull();
    await read();
    expect(find(await notices(bob), ordinary.id).receipt).toEqual(firstRead);
    await bob.messaging.conversations.markRead(other.id, unrelated.sequence, { requestId: 'read-other' });
    await waitFor(bob, rows => !!find(rows, unrelated.id)?.receipt?.read_at);
    // Notification acknowledgement is independent of the default private chat-sharing policy.
    expect((await alice.messaging.conversations.readTime(other.id, unrelated.id)).readAt).toBeNull();
  } finally {
    await f.close();
    await rm(f.config.projectRoot!, { recursive: true });
  }
}, 60000);

test('a managed launch action can reconcile a pre-install alert without minting a direct receipt', async () => {
  const f = await portalFixture({ messaging: { notifications: true }, workflows: {} });
  const sender = f.peer(), recipient = f.peer();
  try {
    await sender.register('launch-sender'); await recipient.register('launch-recipient');
    const { id } = await sender.messaging.conversations.create({ userIds: [recipient.id] }, { requestId: 'create' });
    const message = await sender.messaging.messages.send(id, { text: 'Before upgrade' }, { requestId: 'old' });
    const before = await waitFor(recipient, rows => rows.length === 1);
    const noticeId = find(before, message.id).notification_id;
    await recipient.messaging.conversations.markRead(id, message.sequence, { requestId: 'old-read' });
    expect(find(await notices(recipient), message.id).receipt).toBeNull();

    // Only this synthetic endpoint knows the pre-upgrade ID. A caller cannot select a recipient.
    const path = '/proof/reconcile-notices';
    f.config.messaging = { directReadReceipts: 'required', notifications: { markReadOnCursor: true } };
    f.config.serverExtensions = [defineEndpoint({ method: 'POST', path, auth: 'user', async handler({ zero, request }) {
      await zero.messaging!.reconcileNotificationReads!([noticeId], { signal: request.signal });
      return { ok: true };
    } })];
    sender.close(); recipient.close(); await f.restart();
    await sender.login('launch-sender'); await recipient.login('launch-recipient');
    const launch = (peer: Peer) => peer.json(path, { method: 'POST' });
    expect(await launch(sender)).toEqual({ ok: true });
    expect(find(await notices(recipient), message.id).receipt).toBeNull();
    expect(await launch(recipient)).toEqual({ ok: true });
    const proof = find(await notices(recipient), message.id).receipt;
    expect(proof?.read_at).toBeNumber();
    await launch(recipient);
    expect(find(await notices(recipient), message.id).receipt).toEqual(proof);
    for (const peer of [sender, recipient]) {
      expect(await peer.messaging.conversations.readTime(id, message.id)).toEqual({ readAt: null });
    }
  } finally {
    await f.close();
    await rm(f.config.projectRoot!, { recursive: true });
  }
}, 60000);
