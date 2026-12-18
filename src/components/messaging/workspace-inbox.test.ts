import { expect, test } from 'bun:test';
import { messagingLiveHttpFailure } from '../../messaging/live-error';
import { MessagingWorkspaceController } from './messaging-workspace-controller';
import { workspaceConversation, workspaceFixture } from './workspace.test-fixtures';

/** Deliver snapshots by hand so a retired watch can still race its replacement. */
async function inboxFixture() {
  const f = workspaceFixture(1);
  let peak = 0;
  f.mutable.watchConversations = (listener, options) => {
    const watch = { listener, options };
    f.listWatchers.add(watch);
    peak = Math.max(peak, f.listWatchers.size);
    return () => { f.listWatchers.delete(watch); };
  };
  const owner = new MessagingWorkspaceController(f.source, 'me');
  await owner.start();
  const watch = (after?: string) => {
    const active = [...f.listWatchers].find(w => w.options.query?.after === after);
    if (!active) throw new Error('Missing conversation watch');
    return {
      query: active.options.query,
      emit(ids: string[], nextCursor: string | null = null) {
        const items = ids.map(id => ({ ...workspaceConversation(id), archived: active.options.query.archived }));
        active.listener({ items, hasMore: nextCursor !== null, nextCursor });
      },
      fail(status: number) { active.options.onError!(messagingLiveHttpFailure(status)); },
    };
  };
  return { owner, watch, peak: () => peak, count: () => f.listWatchers.size, transcriptCount: () => f.watchers.size,
    ids: () => owner.getSnapshot().conversations.map(row => row.id) };
}

test('scrolling keeps two adjacent watches, preserves the overlap and can return to a dropped head', async () => {
  const { owner, watch, ids, count, peak } = await inboxFixture();
  try {
    expect(watch().query).toMatchObject({ archived: false, limit: 25 });
    watch().emit(['one'], 'a');
    await owner.select('one');
    owner.edit('Unsent');
    owner.scrollConversations('older');
    owner.scrollConversations('older');
    expect(count()).toBe(2);
    const middle = watch('a');
    middle.emit(['two'], 'b');
    owner.scrollConversations('older');
    expect(ids()).toEqual(['two']);
    watch('b').emit(['three']);
    expect(ids()).toEqual(['two', 'three']);
    expect(owner.getSnapshot().conversationPage).toBe(1);
    owner.scrollConversations('newer');
    expect(ids()).toEqual(['two']);
    watch().emit(['one'], 'a');
    middle.emit(['two', 'four'], 'b');
    expect(ids()).toEqual(['one', 'two', 'four']);
    expect(owner.getSnapshot().conversationPage).toBe(0);
    expect(owner.getSnapshot().selectedId).toBe('one');
    expect(owner.getSnapshot().draft.text).toBe('Unsent');
    expect(peak()).toBe(2);
  } finally { owner.dispose(); }
  expect(count()).toBe(0);
});

test('a moving cursor replaces the suffix and ignores delayed snapshots and denials across archive changes', async () => {
  const { owner, watch, ids, count, peak } = await inboxFixture();
  try {
    const head = watch();
    head.emit(['one'], 'a');
    owner.scrollConversations('older');
    const old = watch('a');
    old.emit(['two', 'three']);
    head.emit(['two'], 'b');
    old.emit(['stale']);
    old.fail(403);
    expect(ids()).toEqual(['two']);
    expect(owner.getSnapshot().loadingConversations).toBe(true);
    const replacement = watch('b');
    replacement.emit(['two', 'one'], 'b');
    expect(ids()).toEqual(['two', 'one']);
    expect(owner.getSnapshot().conversationsCursor).toBeNull();
    owner.latestConversations(true);
    expect(count()).toBe(1);
    expect(ids()).toEqual([]);
    expect(watch().query.archived).toBe(true);
    watch().emit(['archived'], 'a');
    head.fail(403);
    replacement.emit(['late']);
    expect(ids()).toEqual(['archived']);
    expect(owner.getSnapshot().status).toBe('ready');
    owner.scrollConversations('older');
    expect(watch('a').query.archived).toBe(true);
    expect(peak()).toBe(2);
  } finally { owner.dispose(); }
});

test('a retryable interruption preserves the current list and draft while denial closes every protected view', async () => {
  const { owner, watch, ids, count, transcriptCount } = await inboxFixture();
  try {
    const head = watch();
    head.emit(['one'], 'a');
    await owner.select('one');
    owner.edit('Unsent');
    owner.scrollConversations('older');
    const tail = watch('a');
    tail.emit(['two'], 'b');
    tail.fail(503);
    owner.scrollConversations('older');
    expect(ids()).toEqual(['one', 'two']);
    expect(owner.getSnapshot().status).toBe('ready');
    expect(owner.getSnapshot().draft.text).toBe('Unsent');
    expect(owner.getSnapshot().messages).toHaveLength(1);
    tail.emit(['two', 'three']);
    expect(ids()).toEqual(['one', 'two', 'three']);
    expect(owner.getSnapshot().listError).toBeNull();
    tail.fail(403);
    head.emit(['late']);
    expect(count()).toBe(0);
    expect(transcriptCount()).toBe(0);
    expect(owner.getSnapshot()).toMatchObject({ status: 'error', conversation: null, conversations: [], messages: [], draft: { text: '' } });
  } finally { owner.dispose(); }
});

test('headless previous and next keep a single page and stop at either end', async () => {
  const { owner, watch, ids, peak } = await inboxFixture();
  try {
    watch().emit(['one'], 'a');
    owner.previousConversations();
    expect(ids()).toEqual(['one']);
    await owner.moreConversations();
    watch('a').emit(['two']);
    await owner.moreConversations();
    expect(ids()).toEqual(['two']);
    expect(owner.getSnapshot().conversationPage).toBe(1);
    owner.previousConversations();
    watch().emit(['one'], 'a');
    expect(ids()).toEqual(['one']);
    expect(owner.getSnapshot().conversationPage).toBe(0);
    expect(peak()).toBe(1);
  } finally { owner.dispose(); }
});
