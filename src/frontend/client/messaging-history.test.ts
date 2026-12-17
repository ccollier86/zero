/** Synthetic SDK checks keep past groups isolated from live conversation projections. */
import { expect, test } from 'bun:test';
import { createMessagingClient } from './messaging-client';
import { assertMessagingHistoryMessages, assertMessagingHistoryPeriods } from './messaging-response';
import type { FetchInit } from './sdk';

const period = { id: 'past-one', title: 'Earlier group', leftAt: 400, from: 2, through: 5 };
const message = { id: 'message-one', conversationId: 'group-one', sequence: 4, revision: 1, authorId: 'user-one',
  authorKind: 'user', visibility: 'conversation', createdAt: 350, editedAt: null, text: 'Earlier note', attachmentIds: [], deleted: false } as const;
const page = (...items: unknown[]) => ({ items, hasMore: false, nextCursor: null });

test('closed period lists admit empty intervals and bounded pages with all grants revoked', () => {
  expect(() => assertMessagingHistoryPeriods(page({ ...period, through: 1 }))).not.toThrow();
  expect(() => assertMessagingHistoryPeriods({ items: [], hasMore: true, nextCursor: 'opaque' })).not.toThrow();
  for (const change of [{ from: 0 }, { through: 0 }, { title: 'x'.repeat(201) }, { leftAt: Number.MAX_SAFE_INTEGER },
    { participants: [] }, { id: '../all' }, { unreadCount: 1 }]) {
    expect(() => assertMessagingHistoryPeriods(page({ ...period, ...change }))).toThrow();
  }
});

test('past messages reject live data, content on tombstones, unsorted pages and mixed conversations', () => {
  const removed = { ...message, id: 'message-two', sequence: 3, text: '', deleted: true };
  expect(() => assertMessagingHistoryMessages(page(message, removed))).not.toThrow();
  for (const value of [
    page({ ...message, reactions: [] }), page({ ...message, visibility: 'staff' }),
    page({ ...message, deleted: true }), page({ ...removed, editedAt: 500 }), page({ ...removed, attachmentIds: ['file'] }),
    page(removed, message), page(message, { ...removed, conversationId: 'elsewhere' }),
    { ...page(message), history: { revision: 1, from: 1, visibility: 'conversation' } },
    { items: [message], nextCursor: '1', hasMore: true },
  ]) expect(() => assertMessagingHistoryMessages(value)).toThrow();
});

test('past group reads stay on separate routes and discard delayed responses across SDK resets', async () => {
  const paths: string[] = [], pending = Promise.withResolvers<void>();
  const client = createMessagingClient(async <T>(path: string, init?: FetchInit): Promise<T> => {
    paths.push(path);
    expect(init?.method).toBe('GET');
    if (path.includes('search=')) await pending.promise;
    return page(path.includes('/messages') ? message : period) as T;
  });
  try {
    expect((await client.historyPeriods.list({ after: 'past-two', limit: 5 })).items).toEqual([period]);
    expect((await client.historyPeriods.messages(period.id, { before: 5 })).items).toEqual([message]);
    const delayed = client.historyPeriods.messages(period.id, { limit: 12, search: 'earlier note' });
    client.clear(); pending.resolve();
    await expect(delayed).rejects.toThrow();
    expect(paths).toEqual(['/api/messaging/history-periods?after=past-two&limit=5',
      '/api/messaging/history-periods/past-one/messages?before=5',
      '/api/messaging/history-periods/past-one/messages?limit=12&search=earlier+note']);
  } finally { pending.resolve(); client.clear(); }
});
