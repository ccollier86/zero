import { expect, test } from 'bun:test';
import { MessagingWorkspaceController } from './messaging-workspace-controller';
import { workspaceConversation, workspaceFixture, workspaceMessage } from './workspace.test-fixtures';
import { MessagingLiveError } from '../../messaging/live-error';
import { FetchError } from '../../frontend/client/sdk';
import type { MessagingPerson, MessagingPage } from '../../messaging/contracts';
import type { MessagingWatchOptions } from '../../messaging/client-contracts';
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test.each([
  ['direct service rejection', Object.assign(new Error('Synthetic retained restriction.'), { status: 403, code: 'MESSAGING_PEER_RESTRICTED' })],
  ['native SDK rejection', new FetchError('Synthetic retained restriction.', 403, { code: 'MESSAGING_PEER_RESTRICTED' })],
])('a retained peer restriction keeps the draft and readable inbox direction (%s)', async (_name, error) => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current });
  f.mutable.messages.send = async () => { throw error; };
  try {
    await owner.start(); await owner.select('one'); owner.edit('SYNTHETIC_RETAINED_DRAFT'); await owner.send();
    expect(owner.getSnapshot().draft).toMatchObject({ phase: 'rejected', text: 'SYNTHETIC_RETAINED_DRAFT', requestId: null });
    expect(owner.getSnapshot().draft.error).toContain('team inbox'); expect(f.messages).toHaveLength(1);
  } finally { owner.dispose(); }
});

test('an uncertain portal open pins its inbox, mode and request identity through explicit retry', async () => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current });
  const calls: Array<{ input: unknown; requestId: string }> = [];
  f.source.support = { ...f.source.support, open: async (input, options) => {
    calls.push({ input: structuredClone(input), requestId: options.requestId });
    if (calls.length === 1) throw new Error('Synthetic accepted response interruption.');
    return { ...workspaceConversation(), kind: 'support', inboxId: 'billing' };
  } };
  try {
    await owner.start(); await owner.openSupport('human', 'billing');
    expect(owner.getSnapshot().command?.phase).toBe('unknown');
    await owner.retryCommand();
    expect(calls).toHaveLength(2); expect(calls[0]).toEqual(calls[1]); expect(calls[1]?.input).toEqual({ mode: 'human', inboxId: 'billing' });
    expect(owner.getSnapshot().command).toBeNull(); expect(owner.getSnapshot().selectedId).toBe('one');
  } finally { owner.dispose(); }
});

test('selection never marks read; live append/backfill retain rows and historical edits/reactions remain live', async () => {
  const f = workspaceFixture(), owner = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current });
  try {
    await owner.start(); await owner.select('one'); await flush();
    expect(owner.getSnapshot().messages.map(row => row.sequence)).toEqual(Array.from({ length: 50 }, (_, i) => i + 21)); expect(f.reads).toEqual([]);
    const retained = owner.getSnapshot().messages[0]; await owner.older(); await flush();
    expect(owner.getSnapshot().messages).toHaveLength(70); expect(owner.getSnapshot().messages[20]).toBe(retained);
    f.messages[0] = { ...f.messages[0]!, revision: 2, text: 'Edited retained message', reactions: [{ emoji: '👍', count: 1, selected: false }] }; f.emit();
    expect(owner.getSnapshot().messages[0]?.text).toBe('Edited retained message');
    f.messages.push(workspaceMessage(71)); f.emit(); expect(owner.getSnapshot().messages.at(-1)?.sequence).toBe(71);
    expect(f.reads).toEqual([]); await owner.markPresented(71); await owner.markPresented(70);
    expect(f.reads).toEqual([71]); expect(owner.getSnapshot().conversation?.unreadCount).toBe(0);
  } finally { owner.dispose(); }
});
test('uncertain sends are locked, reconcile edited accepted messages, and explicit retries retain the exact key and pinned intent', async () => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current });
  try {
    await owner.start(); await owner.select('one'); owner.edit('Original draft');
    const original = f.mutable.messages.send; let lose = true;
    f.mutable.messages.send = async (...args) => { const result = await original(...args); if (lose) { lose = false; throw new Error('Synthetic response lost'); } return result; };
    await owner.send(); expect(owner.getSnapshot().draft.phase).toBe('unknown'); owner.edit('Must not replace the uncertain intent');
    await owner.send(); expect(f.sends).toHaveLength(1); expect(owner.getSnapshot().draft.text).toBe('Original draft');
    await owner.reconcileSend(); expect(owner.getSnapshot().draft.phase).toBe('unknown');
    const sent = f.sends[0]!; f.mutable.receipt = async requestId => ({ requestId, operation: 'message.send', resourceId: f.messages.at(-1)!.id, acceptedAt: 1 });
    f.messages[f.messages.length - 1] = { ...f.messages.at(-1)!, text: 'Later authorized edit', revision: 2 };
    await owner.reconcileSend(); expect(owner.getSnapshot().draft.phase).toBe('editing'); expect(owner.getSnapshot().draft.text).toBe('');
    expect(f.sends).toHaveLength(1); expect(sent.options.requestId).toBeTruthy();
    owner.edit('Another draft'); f.mutable.messages.send = async (...args) => { f.sends.push({ id: args[0], input: args[1], options: args[2] }); throw new Error('Lost again'); };
    await owner.send(); const before = f.sends.at(-1)!; await owner.send(true); const after = f.sends.at(-1)!;
    expect(after.options.requestId).toBe(before.options.requestId); expect(after.input).toEqual(before.input);
  } finally { owner.dispose(); }
});
test('scope retirement masks state before notifications; selection races, late watches and denied live access cannot restore old history', async () => {
  const f = workspaceFixture(2), owner = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current });
  try {
    await owner.start(); await owner.select('one'); await flush(); const old = [...f.watchers][0]!;
    await owner.select('two'); old.listener(f.page('one')); expect(owner.getSnapshot().messages).toEqual([]);
    await owner.select('one'); await flush(); const current = [...f.watchers].find(watch => watch.id === 'one')!;
    current.options.onError?.(new MessagingLiveError('MESSAGING_LIVE_UNAVAILABLE', true)); expect(owner.getSnapshot().messages).toHaveLength(2);
    current.options.onError?.(new MessagingLiveError('MESSAGING_LIVE_INVALIDATED', false)); expect(owner.getSnapshot().messages).toEqual([]);
    expect(owner.getSnapshot().conversation).toBeNull(); old.listener(f.page('one')); expect(owner.getSnapshot().messages).toEqual([]);
    [...f.listWatchers][0]!.listener({ items: [await f.source.conversations.get('one')], hasMore: false, nextCursor: null });
    expect(owner.getSnapshot().conversation).toBeNull(); await owner.select('one'); await flush(); expect(owner.getSnapshot().messages).toHaveLength(2);
    f.retire(); expect(owner.getSnapshot().conversations).toEqual([]); await owner.markPresented(2); expect(f.reads).toEqual([]);
  } finally { owner.dispose(); }
});
test('large reconnect gaps and retained-history bounds do not invent continuity or displace an older reader', async () => {
  const f = workspaceFixture(50), owner = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current, maxMessages: 50 });
  try {
    await owner.start(); await owner.select('one'); await flush(); owner.setFollowing(false);
    for (let sequence = 51; sequence <= 150; sequence++) f.messages.push(workspaceMessage(sequence)); f.emit();
    expect(owner.getSnapshot().messages.at(-1)?.sequence).toBe(50); expect(owner.getSnapshot().hasNewer).toBe(true);
    owner.latest(); expect(owner.getSnapshot().messages[0]?.sequence).toBe(101); expect(owner.getSnapshot().messages).toHaveLength(50);
    expect(owner.getSnapshot().hasOlder).toBe(true); await owner.older(); expect(owner.getSnapshot().messages).toHaveLength(50);
    expect(owner.getSnapshot().messages[0]?.sequence).toBe(76); expect(owner.getSnapshot().messages.at(-1)?.sequence).toBe(125); expect(owner.getSnapshot().hasNewer).toBe(true);
    await owner.older(); expect(owner.getSnapshot().messages[0]?.sequence).toBe(51);
  } finally { owner.dispose(); }
});

test('list outages are visible without erasing retained data, and explicit post-denial recovery restores the transcript subscription', async () => {
  const f = workspaceFixture(2), owner = new MessagingWorkspaceController(f.source, 'me');
  try {
    await owner.start(); await owner.select('one'); await flush(); const watch = [...f.listWatchers][0]!;
    watch.options.onError?.(new MessagingLiveError('MESSAGING_LIVE_UNAVAILABLE', true));
    expect(owner.getSnapshot().listError).toContain('unavailable'); expect(owner.getSnapshot().conversations).toHaveLength(1); expect(owner.getSnapshot().messages).toHaveLength(2);
    watch.listener({ items: [await f.source.conversations.get('one')], hasMore: false, nextCursor: null }); expect(owner.getSnapshot().listError).toBeNull();
    watch.options.onError?.(new MessagingLiveError('MESSAGING_LIVE_INVALIDATED', false));
    expect(owner.getSnapshot().status).toBe('error'); expect(owner.getSnapshot().messages).toEqual([]);
    await owner.retry(); await flush(); expect(owner.getSnapshot().status).toBe('ready'); expect(owner.getSnapshot().messages).toHaveLength(2);
    f.messages.push(workspaceMessage(3)); f.emit(); expect(owner.getSnapshot().messages.at(-1)?.sequence).toBe(3);
  } finally { owner.dispose(); }
});

test('people snapshots replace and withdraw private photos without a conversation revision change, and retire with selection', async () => {
  const f = workspaceFixture(1), watches: Array<{ id: string; listener: (page: MessagingPage<MessagingPerson>) => void; options: MessagingWatchOptions<never> }> = [], stopped: string[] = [];
  const photo = (revision: number): MessagingPerson => ({ id: 'peer', kind: 'user', name: 'Peer', avatarUrl: null, privateAvatar: { revision, asset: null } });
  f.source.conversations.people = async () => ({ items: [photo(1)], hasMore: false, nextCursor: null });
  f.source.watchPeople = (id, listener, options = {}) => { watches.push({ id, listener, options }); return () => { stopped.push(id); }; };
  const owner = new MessagingWorkspaceController(f.source, 'me');
  const emit = (items: readonly MessagingPerson[]) => watches.at(-1)!.listener({ items, hasMore: false, nextCursor: null });
  try {
    await owner.start(); await owner.select('one');
    const revision = owner.getSnapshot().conversation!.revision;
    emit([photo(2)]); expect(owner.getSnapshot().people.peer?.privateAvatar?.revision).toBe(2);
    expect(owner.getSnapshot().conversation!.revision).toBe(revision);
    expect(owner.getSnapshot().conversation!.participants.find(row => row.id === 'peer')?.privateAvatar?.revision).toBe(2);
    emit([{ ...photo(2), privateAvatar: null }]); expect(owner.getSnapshot().people.peer?.privateAvatar).toBeNull();
    emit([]); expect(owner.getSnapshot().people.peer?.privateAvatar).toBeNull();
    const old = watches[0]!; await owner.select('two');
    expect(old.options.signal?.aborted).toBe(true); expect(stopped).toContain('one');
    old.listener({ items: [photo(99)], hasMore: false, nextCursor: null });
    expect(owner.getSnapshot().people.peer?.privateAvatar?.revision).toBe(1);
    watches.at(-1)!.options.onError?.(new MessagingLiveError('MESSAGING_LIVE_INVALIDATED', false));
    expect(owner.getSnapshot().people).toEqual({}); expect(owner.getSnapshot().conversation).toBeNull();
    old.listener({ items: [photo(99)], hasMore: false, nextCursor: null }); expect(owner.getSnapshot().people).toEqual({});
  } finally { owner.dispose(); }
  expect(stopped).toContain('two');
});

test.each([
  new FetchError('Busy', 503, {}),
  new FetchError('Throttled', 429, {}),
  new TypeError('Network interrupted'),
  new DOMException('Deadline', 'TimeoutError'),
])('a transient background read waits for the next authorized head and rechecks the pair without writes (%p)', async failure => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me');
  try {
    await owner.start(); await owner.select('one'); await flush(); owner.edit('Keep this draft');
    const people = f.source.conversations.people;
    let attempts = 0, rosterReads = 0;
    f.source.conversations.get = async id => {
      if (++attempts === 1) throw failure;
      return { ...workspaceConversation(id), revision: 2 };
    };
    f.source.conversations.people = async (...args) => { rosterReads++; return people(...args); };
    [...f.listWatchers][0]!.listener({ items: [], hasMore: false, nextCursor: null }); await flush();
    expect(attempts).toBe(1);
    expect(owner.getSnapshot()).toMatchObject({ error: null, conversation: { id: 'one', revision: 1 }, draft: { text: 'Keep this draft' } });
    expect(owner.getSnapshot().messages).toHaveLength(1);
    f.emit(); await flush(); f.emit(); await flush();
    expect(owner.getSnapshot()).toMatchObject({ error: null, conversation: { id: 'one', revision: 2 }, draft: { text: 'Keep this draft' } });
    expect(attempts).toBe(2); expect(rosterReads).toBe(2);
    expect(f.reads).toEqual([]); expect(f.sends).toEqual([]);
  } finally { owner.dispose(); }
});

test('an early network failure cannot mask a later access refusal in the same refresh', async () => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me');
  const refusal = Promise.withResolvers<never>();
  try {
    await owner.start(); await owner.select('one'); await flush();
    const head = [...f.watchers][0]!;
    f.source.conversations.people = async () => { throw new FetchError('Busy', 503, {}); };
    f.source.conversations.get = () => refusal.promise;
    [...f.listWatchers][0]!.listener({ items: [], hasMore: false, nextCursor: null }); await flush();
    expect(owner.getSnapshot().conversation?.id).toBe('one');
    refusal.reject(new FetchError('Denied', 403, {})); await flush();
    head.listener(f.page('one')); await flush();
    expect(f.watchers.size).toBe(0);
    expect(owner.getSnapshot()).toMatchObject({ conversation: null, messages: [], people: {} });
  } finally { owner.dispose(); }
});

test('a deferred background retry belongs only to the original selection', async () => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me');
  try {
    await owner.start(); await owner.select('one'); await flush();
    const head = [...f.watchers][0]!, calls: string[] = [];
    f.source.conversations.get = async id => {
      calls.push(id);
      if (id === 'one') throw new FetchError('Timeout', 408, {});
      return workspaceConversation(id);
    };
    [...f.listWatchers][0]!.listener({ items: [], hasMore: false, nextCursor: null }); await flush();
    await owner.select('two'); await flush();
    head.listener(f.page('one')); f.emit(); await flush();
    expect(owner.getSnapshot().conversation?.id).toBe('two');
    expect(calls).toEqual(['one', 'two']);
  } finally { owner.dispose(); }
});

test('an older in-flight selected refresh cannot overwrite a newer authoritative people snapshot', async () => {
  const f = workspaceFixture(1), pending = Promise.withResolvers<MessagingPage<MessagingPerson>>();
  let listener: ((page: MessagingPage<MessagingPerson>) => void) | undefined;
  f.source.watchPeople = (_id, receive) => { listener = receive; return () => {}; };
  const owner = new MessagingWorkspaceController(f.source, 'me');
  try {
    await owner.start(); await owner.select('one');
    f.source.conversations.people = () => pending.promise;
    const changed = { ...workspaceConversation(), participants: workspaceConversation().participants.map(row => row.id === 'peer' ? { ...row, role: 'owner' as const } : row) };
    [...f.listWatchers][0]!.listener({ items: [changed], hasMore: false, nextCursor: null }); await flush();
    listener!({ items: [{ id: 'peer', kind: 'user', name: 'Peer', avatarUrl: null, privateAvatar: { revision: 3, asset: null } }], hasMore: false, nextCursor: null });
    pending.resolve({ items: [{ id: 'peer', kind: 'user', name: 'Peer', avatarUrl: null, privateAvatar: { revision: 2, asset: null } }], hasMore: false, nextCursor: null }); await flush();
    expect(owner.getSnapshot().people.peer?.privateAvatar?.revision).toBe(3);
  } finally { pending.resolve({ items: [], hasMore: false, nextCursor: null }); owner.dispose(); }
});

test('a late refresh and list frame cannot restore private previews after selected people admission is withdrawn', async () => {
  const f = workspaceFixture(1), pending = Promise.withResolvers<MessagingPage<MessagingPerson>>();
  let onError: ((error: unknown) => void) | undefined;
  f.source.watchPeople = (_id, _receive, options = {}) => { onError = options.onError; return () => {}; };
  const owner = new MessagingWorkspaceController(f.source, 'me');
  try {
    await owner.start(); await owner.select('one');
    f.source.conversations.people = () => pending.promise;
    const changed = { ...workspaceConversation(), participants: workspaceConversation().participants.map(row => row.id === 'peer' ? { ...row, role: 'owner' as const } : row) };
    const list = [...f.listWatchers][0]!;
    list.listener({ items: [changed], hasMore: false, nextCursor: null }); await flush();
    onError!(new MessagingLiveError('MESSAGING_LIVE_INVALIDATED', false));
    pending.resolve({ items: [{ id: 'peer', kind: 'user', name: 'Peer', avatarUrl: null, privateAvatar: { revision: 99, asset: null } }], hasMore: false, nextCursor: null }); await flush();
    list.listener({ items: [changed], hasMore: false, nextCursor: null });
    expect(owner.getSnapshot().people).toEqual({}); expect(owner.getSnapshot().conversation).toBeNull(); expect(owner.getSnapshot().conversations).toEqual([]);
  } finally { pending.resolve({ items: [], hasMore: false, nextCursor: null }); owner.dispose(); }
});

test('synchronous optional people-watch withdrawal cannot start a retired transcript subscription', async () => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me');
  f.source.watchPeople = (_id, _receive, options = {}) => {
    options.onError?.(new MessagingLiveError('MESSAGING_LIVE_INVALIDATED', false)); return () => {};
  };
  try { await owner.start(); await owner.select('one'); expect(owner.getSnapshot().conversation).toBeNull(); expect(f.watchers.size).toBe(0); }
  finally { owner.dispose(); }
});

test.each([true, false])('a changed audience cannot redirect a group shortcut on receipt or immediate reply (reconcile %p)', async reconcile => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current });
  const changed = { ...workspaceConversation('group'), kind: 'group' as const };
  f.source.conversations.create = async () => {
    if (reconcile) throw new Error('Synthetic lost acknowledgement');
    return changed;
  };
  f.mutable.receipt = async requestId => ({ requestId, operation: 'conversation.create', resourceId: changed.id });
  f.mutable.conversations.get = async id => id === changed.id ? changed : workspaceConversation(id);
  try {
    await owner.start(); await owner.select('one'); owner.edit('Direct draft');
    await owner.create({ kind: 'group', userIds: ['peer', 'other'], reuseMatchingGroup: true });
    if (reconcile) await owner.checkCommand();
    expect(owner.getSnapshot().command).toBeNull();
    expect(owner.getSnapshot().selectedId).toBe('one');
    expect(owner.getSnapshot().draft.text).toBe('Direct draft');
    expect(owner.getSnapshot().error).toContain('group changed');
  } finally { owner.dispose(); }
});

test('a temporary initial read rechecks the complete selection without hiding the inbox or resending', async () => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me');
  let reads = 0, lookups = 0;
  f.mutable.conversations.get = async id => { lookups++; return workspaceConversation(id); };
  f.mutable.messages.list = async (id, query) => {
    if (++reads === 1) throw { status: 503 };
    return f.page(id, query);
  };
  try {
    await owner.start();
    const pending = owner.select('one');
    await flush();
    expect(owner.getSnapshot()).toMatchObject({ error: null, loading: true, conversation: null, messages: [] });
    await pending;
    expect(lookups).toBe(2);
    expect(owner.getSnapshot()).toMatchObject({ loading: false, conversation: { id: 'one' }, error: null });
    expect(owner.getSnapshot().conversations).toHaveLength(1);
    expect(f.sends).toHaveLength(0);
  } finally { owner.dispose(); }
});

test('switching chats cancels a waiting first read and a concurrent denial still wins', async () => {
  const f = workspaceFixture(1), owner = new MessagingWorkspaceController(f.source, 'me');
  let first = 0;
  f.mutable.conversations.get = async id => {
    if (id === 'one') { first++; throw { status: 429 }; }
    return workspaceConversation(id);
  };
  try {
    await owner.start();
    const pending = owner.select('one');
    await flush();
    await owner.select('two');
    await pending;
    expect(first).toBe(1);
    expect(owner.getSnapshot().conversation?.id).toBe('two');
    f.mutable.conversations.people = async () => { throw { status: 403 }; };
    await owner.select('one');
    expect(first).toBe(2);
    expect(owner.getSnapshot()).toMatchObject({ conversation: null, messages: [], conversations: [] });
    expect(owner.getSnapshot().error).toContain('access');
  } finally { owner.dispose(); }
});

test.each(['me', 'peer'])('%s authored read evidence refreshes at the same revision and expires outside the current live coverage', async authorId => {
  const f = workspaceFixture(52), controller = new MessagingWorkspaceController(f.source, 'me');
  f.mutable.capabilities = async () => ({ enabled: true, directory: 'everyone', canSupport: false, maxParticipants: 100,
    maxMessageLength: 20000, maxUploadBytes: 1000, readSharing: false, directReadReceipts: 'required' });
  const message = (sequence: number, readAt?: number | null) => ({ ...workspaceMessage(sequence), authorId, readAt });
  const receipt = (sequence: number) => controller.getSnapshot().messages.find(row => row.sequence === sequence)?.readAt;
  f.messages[0] = message(1, 8);
  f.messages[51] = message(52, null);
  try {
    await controller.start(); await controller.select('one'); await flush();
    const head = [...f.watchers][0]!;
    head.options.onConnection?.('connected');
    expect(receipt(52)).toBeNull();
    f.messages[51] = message(52, 100); f.emit();
    expect(receipt(52)).toBe(100);
    expect(controller.getSnapshot().messages.at(-1)?.revision).toBe(1);
    f.messages[51] = message(52, null); f.emit();
    expect(receipt(52)).toBeNull();
    f.messages[51] = message(52, 111); f.emit();
    f.messages[51] = message(52); f.emit();
    expect(receipt(52)).toBeUndefined();
    f.messages[51] = message(52, 117); f.emit();
    head.options.onConnection?.('unavailable');
    head.options.onConnection?.('connected');
    expect(receipt(52) == null).toBe(true);
    head.listener(f.page('one'));
    expect(receipt(52)).toBe(117);

    await controller.older(); await flush();
    const history = [...f.watchers].find(watch => watch !== head)!;
    expect(receipt(1)).toBe(8);
    f.messages[0] = message(1, null); f.emit();
    expect(receipt(1)).toBeNull();
    f.messages[0] = message(1, 9); f.emit();
    expect(receipt(1)).toBe(9);
    controller.observeVisible(52);
    await Bun.sleep(200);
    expect(f.watchers.size).toBe(1);
    expect(receipt(1) == null).toBe(true);
    history.listener(f.page('one', history.options.query));
    expect(receipt(1) == null).toBe(true);
    head.options.onError?.(new MessagingLiveError('MESSAGING_LIVE_INVALIDATED', false));
    head.listener(f.page('one'));
    expect(controller.getSnapshot().messages).toEqual([]);
  } finally { controller.dispose(); }
});

test('visible-end marks coalesce to the newest presented sequence only within their selection', async () => {
  const f = workspaceFixture(5), controller = new MessagingWorkspaceController(f.source, 'me');
  let resume!: () => void;
  f.mutable.conversations.markRead = async (id, sequence) => {
    expect(id).toBe('one');
    f.reads.push(sequence);
    if (sequence === 1 || sequence === 4) await new Promise<void>(resolve => { resume = resolve; });
    return { throughSequence: sequence, unreadCount: 0 };
  };
  try {
    await controller.start(); await controller.select('one');
    const first = controller.markPresented(1);
    const newer = controller.markPresented(3);
    const stale = controller.markPresented(2);
    expect(f.reads).toEqual([1]);
    resume(); await Promise.all([first, newer, stale]);
    expect(f.reads).toEqual([1, 3]);
    const pending = controller.markPresented(4);
    const newerAgain = controller.markPresented(5);
    await controller.select('two'); resume();
    await Promise.all([pending, newerAgain]);
    expect(f.reads).toEqual([1, 3, 4]);
    expect(controller.getSnapshot().conversation?.unreadCount).toBe(3);
  } finally { controller.dispose(); }
});
