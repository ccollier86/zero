/** Synthetic history grants exercise the native workspace controller without a browser or a provider. */
import { expect, test } from 'bun:test';
import type { DurableMessage, MessageHistoryQuery, MessagingPage } from '../../messaging/contracts';
import { MessagingWorkspaceController } from './messaging-workspace-controller';
import { workspaceFixture } from './workspace.test-fixtures';
import { renderToStaticMarkup } from 'react-dom/server';
import { planWorkspaceSearch, searchExcerpt } from './workspace-search';

type Page = MessagingPage<DurableMessage>;

test('long hit descriptions show the prefix in context and retain plain text when inspecting', () => {
  const text = 'a'.repeat(100) + ' <b>Réservation</b> confirmed';
  const brief = renderToStaticMarkup(searchExcerpt(text, 'rés', false));
  expect(brief.startsWith('…')).toBe(true);
  expect(brief).toContain('&lt;b&gt;<mark>Réservation</mark>&lt;/b&gt;');
  expect(renderToStaticMarkup(searchExcerpt(text, 'rés', true))).toStartWith('a'.repeat(100));
  expect(searchExcerpt('unrelated text', '[.*]', false)).toBe('unrelated text');
});

// Exercise the same admission checks as the browser with one synthetic page per projection.
async function readWorkspaceSearch(...args: Parameters<typeof planWorkspaceSearch>) {
  const [{ controller, state }, , signal] = args;
  const plan = await planWorkspaceSearch(...args);
  return plan.project(await controller.source.messages.list(state.selectedId!, plan.query, { signal }));
}

/** Let the test alter the response after the controller has admitted its normal transcript. */
async function fixture() {
  const f = workspaceFixture(620);
  const calls: MessageHistoryQuery[] = [];
  const transport = { respond: async (page: Page, _query: MessageHistoryQuery) => page };
  const controller = new MessagingWorkspaceController({
    ...f.source,
    messages: { ...f.source.messages, list: async (id, query = {}) => {
      calls.push(query);
      const page = f.page(id, query);
      return transport.respond({ ...page, history: { revision: 1, visibility: 'conversation', from: 1 } }, query);
    } },
  }, 'me', { isCurrent: f.current });
  await controller.start();
  await controller.select('one');
  calls.length = 0;
  const props = { controller, state: controller.getSnapshot() };
  const read = (request: Parameters<typeof readWorkspaceSearch>[1], signal = new AbortController().signal) =>
    readWorkspaceSearch(props, request, signal);
  return { f, controller, calls, transport, read };
}

test('cursor pages and cross-page match navigation use exclusive boundaries in either direction', async () => {
  const { read, calls, controller } = await fixture();
  try {
    const term = 'Synthetic mess';
    const first = await read({ term });
    expect(first.matches.rows[0]!.sequence).toBe(620);
    expect(first.matches.newer).toBeUndefined();
    expect(first.matches.older).toEqual({ before: 609, from: 1 });
    const second = await read({ term, cursor: first.matches.older, selected: 'nearest' });
    expect(second.matches.rows[second.detail!.index]!.sequence).toBe(608);
    expect(second.matches.newer).toEqual({ after: 608, from: 1 });
    const back = await read({ term, cursor: second.matches.newer, selected: 'nearest' });
    expect(back.matches.rows[back.detail!.index]!.sequence).toBe(609);
    expect(back.matches.rows).toEqual(first.matches.rows);
    expect(calls.filter(row => row.search)).toEqual([
      { search: term, limit: 12 }, { search: term, limit: 12, before: 609 }, { search: term, limit: 12, after: 608 },
    ]);
  } finally { controller.dispose(); }
});

test('a distant anchor uses one bounded live range without replacing a single transcript row or marking it read', async () => {
  const { read, calls, controller, f } = await fixture();
  try {
    const term = 'Synthetic';
    const transcript = controller.getSnapshot().messages;
    const { matches } = await read({ term, cursor: { before: 33, from: 1 } });
    calls.length = 0;
    const { detail } = await read({ term, selected: { matches, index: 0 } });
    expect(calls).toEqual([{ after: 27, limit: 9 }]);
    expect(detail!.rows.map(row => row.sequence)).toEqual([28, 29, 30, 31, 32, 33, 34, 35, 36]);
    expect(controller.getSnapshot().messages).toBe(transcript);
    expect(f.reads).toEqual([]);
  } finally { controller.dispose(); }
});

test('changed grants, mismatched threads, private notes and deleted or replaced anchors fail closed', async () => {
  const { read, transport, controller } = await fixture();
  try {
    const term = 'Synthetic';
    const { matches } = await read({ term });
    for (const patch of [{ conversationId: 'foreign' }, { visibility: 'staff' as const }, { deleted: true }, { id: 'replacement' }, { revision: 2 }]) {
      transport.respond = async (page, query) => query.after === undefined ? page : { ...page, items: page.items.map(row => row.id === matches.rows[0]!.id ? { ...row, ...patch } : row) };
      await expect(read({ term, selected: { matches, index: 0 } })).rejects.toThrow();
    }
    for (const change of [{ from: 2 }, { revision: 2 }, { visibility: 'staff' as const }]) {
      transport.respond = async page => ({ ...page, history: { ...page.history!, ...change } });
      await expect(read({ term, cursor: matches.older })).rejects.toThrow();
    }
    transport.respond = async page => ({ ...page, history: undefined });
    await expect(read({ term })).rejects.toThrow();
  } finally { controller.dispose(); }
});

test('support staff can search private notes only on their own history projection', async () => {
  const { controller, f, transport } = await fixture();
  try {
    const conversation = controller.getSnapshot().conversation!;
    const staff = { ...conversation, kind: 'support' as const, participants: conversation.participants.map(person =>
      person.id === 'me' ? { ...person, role: 'staff' as const } : person) };
    f.mutable.conversations.get = async () => staff;
    for (const watcher of f.listWatchers) watcher.listener({ items: [staff], hasMore: false, nextCursor: null });
    const props = { controller, state: controller.getSnapshot() }, request = { term: 'Synthetic' }, signal = new AbortController().signal;
    await expect(readWorkspaceSearch(props, request, signal)).rejects.toThrow();
    transport.respond = async page => ({ ...page, history: { ...page.history!, visibility: 'staff' },
      items: page.items.map(row => ({ ...row, visibility: 'staff' })) });
    const { matches } = await readWorkspaceSearch(props, request, signal);
    expect(matches.rows[0]?.visibility).toBe('staff');
  } finally { controller.dispose(); }
});

test.each(['abort', 'retire', 'switch', 'readmission'])('late results after %s cannot be displayed even when transport ignores abort', async action => {
  const { read, controller, f, transport } = await fixture();
  try {
    const stop = new AbortController();
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    transport.respond = async (page, query) => { if (query.search) await delayed; return page; };
    const pending = read({ term: 'Synthetic' }, stop.signal);
    if (action === 'abort') stop.abort();
    else if (action === 'retire') f.retire();
    else if (action === 'switch') await controller.select('two');
    else {
      const conversation = controller.getSnapshot().conversation!;
      for (const watcher of f.listWatchers) watcher.listener({ items: [{ ...conversation, revision: 2 }], hasMore: false, nextCursor: null });
    }
    release();
    await expect(pending).rejects.toThrow();
  } finally { controller.dispose(); }
});
