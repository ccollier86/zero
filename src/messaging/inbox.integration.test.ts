/** Synthetic native Guardian, HTTP, SDK, live projection and Fabric commit hints. */
import { expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { portalFixture } from './test-support/portal-fixture';
import type { MessagingInboxSummary } from './contracts';

test('one live inbox summary follows reads, removal, deletion, blocks and archive without transcript data', async () => {
  const f = await portalFixture({ messaging: { support: false } }), alice = f.peer(), bob = f.peer(), outsider = f.peer();
  let stop: (() => void) | undefined;
  try {
    await alice.register('inbox-alice'); await bob.register('inbox-bob'); await outsider.register('inbox-outsider');
    expect((await bob.messaging.capabilities()).floatingInbox).toBe(true);
    const direct = await alice.messaging.conversations.create({ userIds: [bob.id], kind: 'direct', title: 'Do not use this as the peer name' }, { requestId: 'direct' });
    const group = await alice.messaging.conversations.create({ userIds: [bob.id], kind: 'group', title: 'Weekend' }, { requestId: 'group' });
    const ids = [group.id, 'unavailable', direct.id];
    const expected = [
      { id: group.id, kind: 'group', label: 'Weekend', unread: false },
      { id: direct.id, kind: 'direct', label: 'inbox-alice', unread: false, peer: { id: alice.id, name: 'inbox-alice' } },
    ] as const;
    expect(await bob.messaging.inboxSummary!(ids)).toMatchObject({ unreadCount: 0, heads: expected });
    const invalid = ['?ids=a,a', '?ids=a&ids=b', '?ids=', '?ids=a,b,c,d,e,f,g,h,i', '?ids=with%20space', '?ids=a&scope=application'];
    for (const query of invalid) expect((await bob.request('/api/messaging/inbox-summary' + query)).status).toBe(422);
    await expect(bob.messaging.conversations.list({ filter: 'unknown' as never })).rejects.toMatchObject({ status: 422 });
    expect(await bob.messaging.inboxSummary!(Array.from({ length: 8 }, (_, i) => 'z'.repeat(199) + i))).toEqual({ unreadCount: 0, heads: [] });
    const pages: MessagingInboxSummary[] = [], errors: unknown[] = [];
    const next = async (n: number) => {
      // Require a commit-driven refresh well before periodic reauthorization.
      const deadline = Date.now() + 4000;
      while (pages.length < n && !errors.length && Date.now() < deadline) await Bun.sleep(20);
      expect(errors).toEqual([]); expect(pages).toHaveLength(n);
      return pages[n - 1]!;
    };
    stop = bob.messaging.watchInboxSummary!(ids, summary => pages.push(summary), { onError: error => errors.push(error) });
    expect(await next(1)).toMatchObject({ unreadCount: 0, heads: expected });
    const sent = await alice.messaging.messages.send(direct.id, { text: 'Private body' }, { requestId: 'sent' });
    expect(await next(2)).toMatchObject({ unreadCount: 1, heads: [expected[0], { ...expected[1], unread: true }] });
    expect(await outsider.messaging.inboxSummary!(ids)).toEqual({ unreadCount: 0, heads: [] });
    expect(await bob.messaging.inboxSummary!([])).toEqual({ unreadCount: 1, heads: [] });
    expect((await bob.messaging.conversations.list({ filter: 'unread' })).items.map(row => row.id)).toEqual([direct.id]);
    expect((await bob.messaging.conversations.list({ filter: 'groups' })).items.map(row => row.id)).toEqual([group.id]);
    await bob.messaging.conversations.markRead(direct.id, sent.sequence, { requestId: 'read' });
    expect((await next(3)).unreadCount).toBe(0);
    const removable = await alice.messaging.messages.send(group.id, { text: 'Private body' }, { requestId: 'send-group' });
    expect((await next(4)).unreadCount).toBe(1);
    await alice.messaging.messages.remove(group.id, removable.id, removable.revision, { requestId: 'delete' });
    expect((await next(5)).unreadCount).toBe(0);
    await alice.messaging.contacts.block(bob.id, { requestId: 'block' });
    expect((await next(6)).heads).toEqual([expected[0]!]);
    await alice.messaging.contacts.unblock(bob.id, { requestId: 'unblock' });
    expect((await next(7)).heads).toMatchObject(expected);
    await bob.messaging.conversations.removeParticipant(group.id, group.revision, bob.id, { requestId: 'leave' });
    expect((await next(8)).heads).toMatchObject([expected[1]]);
    await alice.messaging.messages.send(direct.id, { text: 'Private body' }, { requestId: 'unseen' });
    expect((await next(9)).unreadCount).toBe(1);
    await alice.messaging.conversations.archive(direct.id, direct.revision, true, { requestId: 'archive' });
    expect(await next(10)).toEqual({ unreadCount: 0, heads: [], archivedIds: [direct.id] });
    expect(await outsider.messaging.inboxSummary!(ids)).toEqual({ unreadCount: 0, heads: [] });
    expect(await bob.messaging.inboxSummary!([])).toEqual({ unreadCount: 0, heads: [] });
    await bob.messaging.contacts.block(alice.id, { requestId: 'block-archive' });
    expect(await next(11)).toEqual({ unreadCount: 0, heads: [] });
    await bob.messaging.contacts.unblock(alice.id, { requestId: 'unblock-archive' });
    expect(await next(12)).toEqual({ unreadCount: 0, heads: [], archivedIds: [direct.id] });
    expect(JSON.stringify(pages)).not.toMatch(/Private body|Do not use|lastMessage|participants|unavailable/);
    expect((await bob.messaging.conversations.list({ archived: true, filter: 'unread' })).items.map(row => row.id)).toEqual([direct.id]);
  } finally { stop?.(); await f.close(); await rm(f.config.projectRoot!, { recursive: true, force: true }); }
}, 60000);
