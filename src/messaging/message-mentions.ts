/** Validate explicit spans before admission. No scanning for @text or looking up arbitrary directory IDs. */
import type { MessagingMention } from './contracts';
import { MAX_MESSAGING_MENTIONS, validMentionRange } from './mention-boundaries';
import { messagingArray, messagingFail, messagingId, messagingInteger, messagingRecord } from './validation';

export function captureMessagingMentions(value: unknown, text: string, author: string): MessagingMention[] {
  if (value === undefined) return [];
  let previousEnd = 0;
  return messagingArray(value, MAX_MESSAGING_MENTIONS).map(item => {
    const r = messagingRecord(item, ['userId', 'start', 'length']);
    const mention = { userId: messagingId(r.userId), start: messagingInteger(r.start, 0), length: messagingInteger(r.length) };
    if (mention.userId === author || !validMentionRange(text, mention, previousEnd)) messagingFail('MESSAGING_INPUT_INVALID', 422);
    previousEnd = mention.start + mention.length;
    return mention;
  });
}
