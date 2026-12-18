/** Shared composer, actor and SDK bounds. No access to a user directory, database or network. */
import { expect, test } from 'bun:test';
import { assertMessagingMessage, assertMessagingPerson } from '../frontend/client/messaging-response';
import { captureMessagingMentions } from './message-mentions';
import { mentionLabel } from './mention-boundaries';

const text = '🚲 (@Jo 林), then @Jo 林!';
const jo = { userId: 'user-2', start: text.indexOf('@'), length: '@Jo 林'.length };
const again = { ...jo, start: text.lastIndexOf('@') };
const message = { id: 'msg', conversationId: 'group', authorKind: 'user', authorId: 'user-1', text,
  visibility: 'conversation', deleted: false, editedAt: null, sequence: 1, revision: 1, createdAt: 1, attachmentIds: [], reactions: [] };

test('explicit mentions support UTF-16, repeated selections and names with spaces without inferring recipients', () => {
  expect(mentionLabel(' Jo 林 ')).toBe('@Jo 林');
  expect(mentionLabel('Jo\n林')).toBeNull();
  expect(mentionLabel(' ')).toBeNull();
  expect(mentionLabel('\u200b\u200d')).toBeNull();
  expect(mentionLabel('Jo\u202eDoe')).toBeNull();
  expect(mentionLabel('سارة 👩‍💻')).toBe('@سارة 👩‍💻');
  expect(captureMessagingMentions(undefined, text, message.authorId)).toEqual([]);
  expect(captureMessagingMentions([], text, message.authorId)).toEqual([]);
  const mentions = [jo, again];
  expect(captureMessagingMentions(mentions, text, message.authorId)).toEqual(mentions);
  assertMessagingMessage(message);
  assertMessagingMessage({ ...message, mentions });
  const many = Array.from({ length: 11 }, (_, i) => ({ ...jo, start: i * 3, length: 2 }));
  expect(captureMessagingMentions(many.slice(0, 10), '@J '.repeat(11), message.authorId)).toHaveLength(10);
  expect(() => captureMessagingMentions(many, '@J '.repeat(11), message.authorId)).toThrow();
  expect(() => assertMessagingMessage({ ...message, text: '@J '.repeat(11), mentions: many })).toThrow();
});

test('both sides reject fake, overlapping, malformed and ambiguous mention spans', () => {
  for (const mentions of [null, jo, [null], [jo, jo], [again, jo], [{ ...jo, userId: message.authorId }],
    [{ ...jo, userId: '' }], [{ ...jo, extra: true }], [{ ...jo, start: '4' }], [{ ...jo, length: 100 }],
    [{ ...jo, start: jo.start + 1 }], [{ ...jo, length: 1 }], [{ ...jo, length: 3.5 }]]) {
    expect(() => captureMessagingMentions(mentions, text, message.authorId)).toThrow();
    expect(() => assertMessagingMessage({ ...message, mentions })).toThrow();
  }
  for (const invalid of ['x@Jo 林', '@Jo 林z', '@Jo\n林', '@ Jo林', '@Jo林 ']) {
    const mentions = [{ ...jo, start: invalid.indexOf('@') }];
    expect(() => captureMessagingMentions(mentions, invalid, message.authorId)).toThrow();
    expect(() => assertMessagingMessage({ ...message, text: invalid, mentions })).toThrow();
  }
});

test('SDK disallows mentions on staff notes, tombstones, edits and non-human authors or picker candidates', () => {
  for (const change of [{ visibility: 'staff' }, { deleted: true }, { editedAt: 2 }, { authorKind: 'external' }, { authorKind: 'assistant' }]) {
    expect(() => assertMessagingMessage({ ...message, ...change, mentions: [jo] })).toThrow();
  }
  const user = { kind: 'user', id: jo.userId, name: 'Jo 林', avatarUrl: null, mentionable: true };
  assertMessagingPerson(user);
  for (const change of [{ name: ' ' }, { mentionable: 1 }, { kind: 'external' }, { kind: 'assistant' }]) {
    expect(() => assertMessagingPerson({ ...user, ...change })).toThrow();
  }
});
