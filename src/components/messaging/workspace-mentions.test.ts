import { expect, test } from 'bun:test';
import type { MessagingMention, MessagingPerson } from '../../messaging/contracts';
import { MAX_MESSAGING_MENTIONS, validMentionRange } from '../../messaging/mention-boundaries';
import { editedMentions, insertMention, mentionQuery, mentionTargets } from './workspace-mentions';
import { initialMessagingWorkspaceState, type MessagingWorkspaceState } from './workspace-state';
import { workspaceConversation, workspaceFixture, workspaceMessage } from './workspace.test-fixtures';
import { MessagingWorkspaceSends } from './workspace-send';

test('mention suggestions require both live people authorization and current membership', () => {
  const conversation = workspaceConversation();
  const person = (id: string): MessagingPerson => ({ id, kind: 'user', name: ' Alice ', avatarUrl: null, mentionable: true });
  const state: MessagingWorkspaceState = { ...initialMessagingWorkspaceState(), selectedId: conversation.id, conversation,
    people: { me: person('me'), peer: person('peer'), stranger: person('stranger') },
    capabilities: { enabled: true, directory: 'everyone', canSupport: false, maxMessageLength: 100, maxParticipants: 8, maxUploadBytes: 0, mentions: true } };
  const choices = [{ id: 'peer', label: 'Alice' }];
  expect(mentionTargets(state, 'me')).toEqual(choices);
  expect(mentionTargets(state, 'former-member')).toEqual([]);
  expect(mentionTargets({ ...state, conversation: { ...conversation, kind: 'group', managedGroupId: 'staff' } }, 'me')).toEqual(choices);
  const excluded: Partial<MessagingWorkspaceState>[] = [
    { people: {} }, { people: { peer: { ...person('peer'), mentionable: false } } },
    { people: { peer: { ...person('peer'), kind: 'assistant' } } },
    { people: { peer: { ...person('peer'), name: '   ' } } },
    { capabilities: { ...state.capabilities!, enabled: false } },
    { capabilities: { ...state.capabilities!, mentions: false } }, { capabilities: { ...state.capabilities!, portal: true } },
    { conversation: { ...conversation, archived: true } }, { conversation: { ...conversation, kind: 'support' } },
    { visibility: 'staff' }, { selectedId: 'another' }, { loading: true },
  ];
  for (const patch of excluded) expect(mentionTargets({ ...state, ...patch }, 'me')).toEqual([]);
});

test('an explicit mention replaces only the query and preserves Unicode, suffixes and the character budget', () => {
  const target = { id: 'one', label: 'María Chen' };
  for (const plain of ['alice@team', '💫@', '@@', '@\ntext', '@ ']) expect(mentionQuery(plain, plain.length, [])).toBeNull();
  const text = '🌍 (@Ma), ready?', caret = text.indexOf(')');
  const range = mentionQuery(text, caret, [])!;
  expect(range.query).toBe('Ma');
  const result = insertMention(text, range, target, [], 100)!;
  expect(result.text).toBe('🌍 (@María Chen), ready?');
  expect(result.caret).toBe(result.text.indexOf(')'));
  expect(result.mentions).toEqual([{ userId: 'one', start: 4, length: 11 }]);
  expect(validMentionRange(result.text, result.mentions[0]!, 0)).toBe(true);
  expect(mentionQuery(result.text, result.caret, result.mentions)).toBeNull();
  const first = mentionQuery('@', 1, [])!;
  expect(insertMention('@', first, target, [], 12)?.text).toBe('@María Chen ');
  expect(insertMention('@', first, target, [], 11)?.text).toBe('@María Chen');
  expect(insertMention('@', first, target, [], 10)).toBeNull();
  expect(mentionQuery('@', 1, Array(MAX_MESSAGING_MENTIONS).fill(result.mentions[0]))).toBeNull();
});

test('editing removes touched names, shifts unchanged explicit mentions and never infers pasted recipients', () => {
  const text = '@Sam @Sam ', ranges = [{ userId: 'first', start: 0, length: 4 }, { userId: 'second', start: 5, length: 4 }];
  expect(editedMentions(text, '@Sam ', 0, ranges)).toEqual([{ ...ranges[1]!, start: 0 }]);
  expect(editedMentions(text, '@Sam ', 5, ranges)).toEqual([ranges[0]!]);
  expect(editedMentions(text, '@Samx @Sam ', 5, ranges)).toEqual([{ ...ranges[1]!, start: 6 }]);
  expect(editedMentions(text, '@Sam @Tam ', 7, ranges)).toEqual([ranges[0]!]);
  expect(editedMentions(text, '@Sam @Sam @Sam ', 15, ranges)).toEqual(ranges);
  expect(editedMentions(text, '📣 ' + text, 3, ranges)).toEqual(ranges.map(m => ({ ...m, start: m.start + 3 })));
  expect(editedMentions('', '@Sam', 4, [])).toEqual([]);
});

test('draft identities stay in their conversation and remain pinned through an uncertain send retry', async () => {
  const f = workspaceFixture(0), abort = new AbortController();
  const sends = new MessagingWorkspaceSends(f.source, f.current, abort.signal, () => {}, () => {});
  const mentions: MessagingMention[] = [{ userId: 'peer', start: 0, length: 5 }];
  const calls: Array<{ requestId: string; mentions?: readonly MessagingMention[] }> = [];
  f.mutable.messages.send = async (id, input, options) => {
    calls.push({ requestId: options.requestId, mentions: input.mentions });
    if (calls.length === 1) throw new Error('Synthetic connection loss');
    return { ...workspaceMessage(1, id), text: input.text, mentions: input.mentions };
  };
  sends.edit('one', '@Peer ', 100, 'conversation', mentions);
  sends.edit('one', '@Peer ', 100, 'staff', mentions);
  sends.edit('two', '@Peer ', 100);
  expect(sends.draft('two').mentions).toBeUndefined();
  expect(sends.draft('one', 'staff').mentions).toBeUndefined();
  await sends.send('one');
  expect(sends.draft('one')).toMatchObject({ phase: 'unknown', mentions });
  sends.edit('one', '@Other', 100);
  await sends.send('one', [], true);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]!);
  expect(calls[1]?.mentions).toEqual(mentions);
  expect(sends.draft('one').text).toBe('');
  expect(sends.draft('two').text).toBe('@Peer ');
  abort.abort();
  sends.clear();
});
