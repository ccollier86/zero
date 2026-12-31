import { expect, test } from 'bun:test';
import { VoiceDraft } from './use-voice-recording';
import { MessagingWorkspaceController } from './messaging-workspace-controller';
import { MessagingLiveError } from '../../messaging/live-error';
import { workspaceConversation, workspaceFixture } from './workspace.test-fixtures';
import type { ConversationRecord } from '../../messaging/contracts';
import type { MessagingPlainTextSubmit, MessagingPlainTextSubmitContext } from './workspace-extensions';

async function setup(kind: ConversationRecord['kind'] = 'direct') {
  const f = workspaceFixture(1);
  f.mutable.conversations.get = async id => ({ ...workspaceConversation(id), kind });
  const controller = new MessagingWorkspaceController(f.source, 'me', { isCurrent: f.current });
  await controller.start();
  await controller.select('one');
  return { ...f, controller, submit: (handler: MessagingPlainTextSubmit) => controller.send(false, 'conversation', 'one', handler) };
}

test.each(['direct', 'group'] as const)('an app can consume one %s command, pass ordinary text and prefill without sending', async kind => {
  const { controller, submit, messages, sends, reads } = await setup(kind);
  const accepted: MessagingPlainTextSubmitContext[] = [];
  try {
    const prefill = controller.messagePrefill(messages[0]!);
    expect(prefill('  ')).toBe(false);
    expect(prefill('a'.repeat(20001))).toBe(false);
    expect(prefill('/launch')).toBe(true);
    expect(controller.prefill('replace')).toBe(false);
    expect(controller.getSnapshot().draft.text).toBe('/launch');
    expect(sends).toHaveLength(0);
    expect(reads).toHaveLength(0);
    const handler: MessagingPlainTextSubmit = async attempt => {
      accepted.push(attempt);
      return attempt.text === '/launch' ? 'handled' : 'pass';
    };
    await Promise.all([submit(handler), submit(handler)]);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ conversation: { kind, id: 'one' }, text: '/launch', userId: 'me' });
    expect(accepted[0]!.requestId).toBeTruthy();
    expect(controller.getSnapshot().draft.text).toBe('');
    expect(sends).toHaveLength(0);
    controller.edit('  normal chat  ');
    await submit(handler);
    expect(sends.map(send => send.input.text)).toEqual(['  normal chat  ']);
    expect(sends[0]!.options.requestId).toBe(accepted[1]!.requestId);
    controller.edit('@Peer', 'one', 'conversation', [{ userId: 'peer', start: 0, length: 5 }]);
    await submit(handler);
    expect(sends).toHaveLength(2);
    expect(accepted).toHaveLength(2);
  } finally { controller.dispose(); }
});

test('a rejected app action keeps its text and request identity and can never fall through as ordinary text', async () => {
  const { controller, submit, sends } = await setup();
  const ids: string[] = [];
  try {
    controller.edit('/private instruction');
    await submit(({ requestId }) => { ids.push(requestId); throw new Error('Synthetic private response'); });
    expect(controller.getSnapshot().draft).toMatchObject({ phase: 'rejected', text: '/private instruction' });
    expect(controller.getSnapshot().draft.error).not.toContain('Synthetic private response');
    await controller.send();
    await controller.send(true);
    await submit(() => 'pass');
    await submit((() => undefined) as unknown as MessagingPlainTextSubmit);
    expect(controller.getSnapshot().draft.text).toBe('/private instruction');
    await submit(({ requestId }) => { ids.push(requestId); return 'handled'; });
    expect(ids[1]).toBe(ids[0]);
    expect(sends).toHaveLength(0);
    expect(controller.getSnapshot().draft.text).toBe('');
  } finally { controller.dispose(); }
});

test('a real chat transport retry retains its original key without replaying the application hook', async () => {
  const { controller, mutable, submit, sends } = await setup();
  let checks = 0;
  const send = mutable.messages.send;
  mutable.messages.send = async (...args) => {
    const response = await send(...args);
    if (sends.length === 1) throw new Error('Synthetic lost response');
    return response;
  };
  try {
    controller.edit('Ordinary text');
    const hook: MessagingPlainTextSubmit = () => { checks++; return 'pass'; };
    await submit(hook);
    expect(controller.getSnapshot().draft.phase).toBe('unknown');
    await controller.send(true, 'conversation', 'one', hook);
    expect(sends).toHaveLength(2);
    expect(sends[0]!.options.requestId).toBe(sends[1]!.options.requestId);
    expect(checks).toBe(1);
  } finally { controller.dispose(); }
});

test.each(['switch', 'loss', 'audience'] as const)('a delayed pass and stale prefill have no effect after %s', async event => {
  const { controller, submit, messages, sends, watchers, listWatchers } = await setup();
  try {
    const prefill = controller.messagePrefill(messages[0]!);
    controller.edit('/slow');
    let signal!: AbortSignal, resume!: () => void;
    const started = Promise.withResolvers<void>();
    const wait = submit(ctx => new Promise(resolve => {
      signal = ctx.signal;
      resume = () => resolve('pass');
      started.resolve();
    }));
    await started.promise;
    expect(controller.prefill('overwrite')).toBe(false);
    if (event === 'audience') {
      const row = workspaceConversation();
      const participants = row.participants.map(peer => ({ ...peer, joinedAt: peer.joinedAt + 1 }));
      [...listWatchers][0]!.listener({ items: [{ ...row, revision: 2, participants }], hasMore: false, nextCursor: null });
      resume();
    } else {
      if (event === 'switch') await controller.select('two');
      else [...watchers][0]!.options.onError?.(new MessagingLiveError('MESSAGING_LIVE_INVALIDATED', false));
      expect(signal.aborted).toBe(true);
      await wait;
      if (event === 'switch') await controller.select('one');
      resume();
    }
    await wait;
    if (event === 'loss') expect(controller.getSnapshot().draft.text).toBe('');
    else {
      expect(controller.getSnapshot().draft.text).toBe('/slow');
      controller.edit('');
    }
    expect(prefill('stale')).toBe(false);
    expect(sends).toHaveLength(0);
  } finally { controller.dispose(); }
});

test.each(['support', 'assistant'] as const)('%s keeps its own delivery path and receives no app extension calls', async kind => {
  const { controller, submit, sends } = await setup(kind);
  try {
    expect(controller.prefill('/no')).toBe(false);
    controller.edit('Plain reply');
    let called = false;
    await submit(() => { called = true; return 'handled'; });
    expect(called).toBe(false);
    expect(sends).toHaveLength(1);
  } finally { controller.dispose(); }
});

test('failed app drafts resist mention, attachment, and retry routes until an explicit clear or app decision', async () => {
  const { controller, submit, sends } = await setup();
  const files = [new File(['private'], 'fixture.txt', { type: 'text/plain' })];
  const mentions = [{ userId: 'peer', start: 9, length: 5 }];
  try {
    controller.edit('/private @Peer');
    await submit(() => Promise.reject(new Error('Synthetic failure')));
    const original = controller.getSnapshot().draft;
    controller.edit(original.text, 'one', 'conversation', mentions);
    expect(controller.getSnapshot().draft).toEqual(original);
    controller.addFiles(files);
    expect(controller.getSnapshot().uploads).toHaveLength(0);
    await controller.send(true);
    await controller.reconcileSend();
    await controller.send();
    await submit(() => 'pass');
    expect(sends).toHaveLength(0);
    expect(controller.getSnapshot().draft.requestId).toBe(original.requestId);
    controller.edit('/private @Peer changed', 'one', 'conversation', mentions);
    controller.addFiles(files);
    expect(controller.getSnapshot().uploads).toHaveLength(0);
    expect(controller.getSnapshot().draft.mentions).toBeUndefined();
    await controller.send();
    expect(sends).toHaveLength(0);
    await submit(({ requestId }) => { expect(requestId).not.toBe(original.requestId); return 'handled'; });
    expect(controller.getSnapshot().draft.text).toBe('');
    controller.edit('/private @Peer');
    await submit(() => Promise.reject(new Error('Synthetic failure')));
    controller.edit('');
    controller.edit('Hi there @Peer', 'one', 'conversation', mentions);
    await submit(() => 'handled');
    expect(sends.map(send => send.input.text)).toEqual(['Hi there @Peer']);
  } finally { controller.dispose(); }
});

test('prefill leaves active voice, uploads and stale or removed message actions untouched', async () => {
  const f = workspaceFixture(1);
  const controller = new MessagingWorkspaceController(f.source, 'me', { continuity: true });
  try {
    await controller.start(); await controller.select('one');
    const owner = controller.continuity!;
    const slot = { owner, id: 'one', key: 'one-public', visibility: 'conversation' as const };
    const clip = new VoiceDraft(slot);
    expect(owner.retain(slot, clip, 100)).toBe(100);
    expect(controller.prefill('/action')).toBe(false);
    owner.release(slot.key, clip);
    const original = f.messages[0]!, edit = controller.messagePrefill(original);
    f.messages[0] = { ...original, text: 'Changed', editedAt: 5, revision: 2 }; f.emit();
    expect(edit('/stale')).toBe(false);
    const revised = controller.messagePrefill(f.messages[0]);
    f.messages[0] = { ...original, deleted: true, revision: 3 }; f.emit();
    expect(revised('/removed')).toBe(false);
    controller.addFiles([new File(['private'], 'fixture.txt', { type: 'text/plain' })]);
    expect(controller.getSnapshot().uploads).toHaveLength(1);
    expect(controller.prefill('/action')).toBe(false);
    expect(controller.getSnapshot().draft.text).toBe('');
    expect(f.sends).toHaveLength(0);
  } finally { controller.dispose(); }
});
