/** Reading positions store no rows. Reopening always uses a fresh native history grant. */
import { expect, test } from 'bun:test';
import { MessagingWorkspaceController } from './messaging-workspace-controller';
import { WorkspaceContinuity } from './workspace-continuity';
import { workspaceFixture } from './workspace.test-fixtures';

const grant = { from: 1, visibility: 'conversation' as const, revision: 1 };
const anchor = { id: 'one-5', sequence: 5, offset: -4, through: 220 };

test('restoring a distant reading position retrieves only the fresh head and one range, without a read', async () => {
  const f = workspaceFixture(220);
  const queries: unknown[] = [];
  f.mutable.messages.list = async (id, query) => {
    queries.push(query);
    return { ...f.page(id, query), history: grant };
  };
  const controller = new MessagingWorkspaceController(f.source, 'me', { continuity: true });
  try {
    await controller.start();
    controller.continuity!.remember('one', anchor);
    await controller.select('one');
    expect(queries).toEqual([{ limit: 50 }, { after: 4, limit: 50 }]);
    expect(controller.getSnapshot().messages[0]?.id).toBe('one-5');
    expect(controller.getSnapshot().hasNewer).toBe(true);
    expect(controller.getSnapshot().hasOlder).toBe(true);
    controller.latest();
    expect(controller.getSnapshot().messages[0]?.id).toBe('one-171');
    expect(controller.getSnapshot().hasNewer).toBe(false);
    expect(f.reads).toEqual([]);
  } finally { controller.dispose(); }
  expect(controller.continuity!.anchor('one')).toBeUndefined();
});

test('restoring an anchor rejects mixed grants and ignores an aborted or no longer authorized range', async () => {
  const f = workspaceFixture(220), owner = new WorkspaceContinuity(f.current);
  const abort = new AbortController();
  const head = { ...f.page('one'), history: grant };
  owner.remember('one', anchor);
  let count = 0;
  f.mutable.messages.list = async (id, query) => {
    count++;
    return { ...f.page(id, query), history: { ...grant, revision: 2 } };
  };
  expect(await owner.restore('one', { ...head, history: { ...grant, from: 6 } }, f.source, abort.signal)).toBeUndefined();
  expect(count).toBe(0);
  await expect(owner.restore('one', head, f.source, abort.signal)).rejects.toThrow('history changed');
  const pending = owner.restore('one', head, f.source, abort.signal);
  abort.abort();
  expect(await pending).toBeUndefined();
  f.retire();
  expect(owner.anchor('one')).toBeUndefined();
});

test('a temporary range outage keeps the freshly authorized head and does not revoke the slot', async () => {
  const f = workspaceFixture(220);
  f.mutable.messages.list = async (id, query) => {
    if (query?.after !== undefined) throw new TypeError('Synthetic connection failure');
    return { ...f.page(id, query), history: grant };
  };
  const controller = new MessagingWorkspaceController(f.source, 'me', { continuity: true });
  try {
    await controller.start();
    controller.continuity!.remember('one', anchor);
    await controller.select('one');
    expect(controller.getSnapshot().conversation?.id).toBe('one');
    expect(controller.getSnapshot().messages[0]?.id).toBe('one-171');
    expect(controller.continuity!.anchor('one')).toEqual(anchor);
    expect(f.reads).toEqual([]);
  } finally { controller.dispose(); }
});

test('reading positions are bounded independently of drafts and can be explicitly cleared', () => {
  const owner = new WorkspaceContinuity(() => true);
  for (let i = 0; i <= 32; i++) owner.remember(String(i), anchor);
  expect(owner.anchor('0')).toBeUndefined();
  expect(owner.anchor('32')).toEqual(anchor);
  owner.remember('32');
  expect(owner.anchor('32')).toBeUndefined();
});
