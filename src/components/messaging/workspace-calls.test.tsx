/** Check the managed header against synthetic current, archived and retired workspace projections. */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createHookContainer, installMinimalHookDom } from '../../frontend/client/test-fixtures/react-hook-dom';
import type { ConversationRecord } from '../../messaging/contracts';
import { MessagingWorkspaceController } from './messaging-workspace-controller';
import { workspaceConversation, workspaceFixture } from './workspace.test-fixtures';
import { WorkspaceCalls, useWorkspaceCallActions, type MessagingCalls } from './workspace-calls';

/** Exercise the real controller's selected conversation without contacting a calling service. */
async function header(calls: MessagingCalls, change: Partial<ConversationRecord> = {}, retire = false) {
  const fixture = workspaceFixture(1);
  fixture.mutable.conversations.get = async id => ({ ...workspaceConversation(id), ...change });
  const controller = new MessagingWorkspaceController(fixture.source, 'me', { isCurrent: fixture.current });
  try {
    await controller.start();
    await controller.select('one');
    if (retire) fixture.retire();
    return renderToStaticMarkup(<WorkspaceCalls calls={calls} conversationId="one" controller={controller} />);
  } finally { controller.dispose(); }
}

test('only supplied calling controls appear and rendering never initiates a call', async () => {
  let starts = 0;
  const audio = () => { starts++; };
  expect(await header({})).toBe('');
  const markup = await header({ audio, current: { conversationId: 'two', kind: 'video', status: 'ongoing' } });
  expect(markup).toContain('aria-label="Start audio call"');
  expect(markup).not.toContain('Start video call');
  expect(markup).not.toContain('role="status"');
  expect(markup).not.toContain('disabled=""');
  expect(starts).toBe(0);
});

test('reported call time uses the shared media format and ongoing calls disable both buttons', async () => {
  const markup = await header({ audio: () => {}, video: () => {},
    current: { conversationId: 'one', kind: 'video', status: 'ongoing', durationSeconds: 3661.8 } }, { kind: 'group' });
  expect(markup).toContain('Ongoing video call · 1:01:01');
  expect(markup.match(/disabled=""/g)).toHaveLength(2);
  expect(await header({ current: { conversationId: 'one', kind: 'audio', status: 'ended', durationSeconds: 0 } }))
    .toContain('Audio call ended · 0:00');
  expect(await header({ current: { conversationId: 'one', kind: 'audio', status: 'missed', durationSeconds: 300 } }))
    .toContain('Missed audio call</span>');
});

test.each([undefined, -1, NaN, Infinity, 360_000])('omit unknown or out-of-range durations (%s)', async durationSeconds => {
  const markup = await header({ current: { conversationId: 'one', kind: 'video', status: 'ended', durationSeconds } });
  expect(markup).toContain('Video call ended</span>');
});

test('archival disables launch and scope retirement or ineligible conversations hide all call information', async () => {
  const calls: MessagingCalls = { video: () => {}, current: { conversationId: 'one', kind: 'video', status: 'missed' } };
  expect(await header(calls, { archived: true })).toContain('disabled=""');
  expect(await header(calls, {}, true)).toBe('');
  expect(await header(calls, { kind: 'assistant' })).toBe('');
  expect(await header(calls, { kind: 'support' })).toBe('');
});

test('a pending launch locks both actions, aborts on selection change and cannot report across scopes', async () => {
  const fixture = workspaceFixture(1);
  const controller = new MessagingWorkspaceController(fixture.source, 'me', { isCurrent: fixture.current });
  const pending = Promise.withResolvers<void>(), starts: AbortSignal[] = [];
  const calls: MessagingCalls = {
    audio: (_id, signal) => { starts.push(signal); return pending.promise; },
    video: (_id, signal) => { starts.push(signal); throw new Error('Synthetic provider details'); },
  };
  let actions!: ReturnType<typeof useWorkspaceCallActions>;
  /** Exercise the actual hook with the SDK's in-memory React fixture. */
  function Probe({ id }: { id: string }) {
    actions = useWorkspaceCallActions({ calls, conversationId: id, controller });
    return null;
  }
  const restore = installMinimalHookDom();
  const { createRoot } = await import('react-dom/client'), root = createRoot(createHookContainer());
  try {
    await controller.start();
    await controller.select('one');
    await act(async () => root.render(<Probe id="one" />));
    let launch!: Promise<void>;
    await act(async () => { launch = actions.start('audio'); await actions.start('video'); });
    expect(starts).toHaveLength(1);
    expect(actions.disabled).toBe(true);
    expect(actions.status).toBe('starting');
    // The provider can report both connection and hang-up before its launch promise settles.
    calls.current = { conversationId: 'one', kind: 'audio', status: 'ongoing' };
    await act(async () => root.render(<Probe id="one" />));
    expect(actions.label).toBe('Ongoing audio call');
    calls.current = { ...calls.current, status: 'ended', durationSeconds: 88 };
    await act(async () => root.render(<Probe id="one" />));
    expect(actions.label).toBe('Audio call ended · 1:28');
    expect(actions.disabled).toBe(true);
    await controller.select('two');
    await act(async () => root.render(<Probe id="two" />));
    expect(starts[0]?.aborted).toBe(true);
    await act(async () => { pending.reject(new Error('Synthetic previous conversation')); await launch; });
    expect(actions.label).toBeUndefined();
    expect(actions.disabled).toBe(false);
    await act(async () => actions.start('video'));
    expect(actions.label).toBe('Call start unconfirmed');
    fixture.retire();
    await act(async () => actions.start('video'));
    expect(starts).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    controller.dispose();
    restore();
  }
});
