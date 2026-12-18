/** Draft mentions bind text ranges to explicit choices in the currently admitted roster. */
import type { MessagingMention } from '../../messaging/contracts';
import { MAX_MESSAGING_MENTIONS, mentionEnd, mentionLabel, mentionStart } from '../../messaging/mention-boundaries';
import type { MessagingWorkspaceState } from './workspace-state';

export function hasMentionPicker({ capabilities, conversation, visibility }: MessagingWorkspaceState) {
  return capabilities?.enabled === true && capabilities.mentions === true && !capabilities.portal
    && visibility === 'conversation' && (conversation?.kind === 'direct' || conversation?.kind === 'group');
}

/** Intersect live people with current membership. Never search the broader account directory. */
export function mentionTargets(state: MessagingWorkspaceState, self: string) {
  const { conversation } = state;
  if (!hasMentionPicker(state) || !conversation || conversation.id !== state.selectedId || conversation.archived
    || state.loading || !conversation.participants.some(member => member.id === self && member.kind === 'user')) return [];
  return conversation.participants.flatMap(member => {
    if (member.id === self || member.kind !== 'user') return [];
    const person = state.people[member.id];
    const label = person?.mentionable === true && person.kind === 'user' && person.id === member.id ? mentionLabel(person.name) : null;
    return label ? [{ id: member.id, label: label.slice(1) }] : [];
  });
}

/** A caret may reopen a partial query, but a completed choice never opens a second picker. */
export function mentionQuery(text: string, caret: number, mentions: readonly MessagingMention[]) {
  if (caret < 1 || caret > text.length || mentions.length >= MAX_MESSAGING_MENTIONS || !mentionEnd(text, caret)) return null;
  const start = text.lastIndexOf('@', caret - 1);
  if (start < 0 || !mentionStart(text, start) || mentions.some(m => m.start < caret && m.start + m.length > start)) return null;
  const query = text.slice(start + 1, caret);
  if (/^\s|[\r\n]/u.test(query)) return null;
  return { start, caret, query };
}

/** Use the post-edit caret to distinguish identical adjacent names when deleting one of them. */
export function editedMentions(previous: string, next: string, caret: number, mentions: readonly MessagingMention[]): readonly MessagingMention[] {
  if (!mentions.length || previous === next) return mentions;
  const delta = next.length - previous.length, oldEnd = caret - delta;
  // Complex replacements (autocorrect, history restore, drag/drop) may have multiple changed
  // spans. Drop uncertain identities rather than assigning their text to another occurrence.
  if (oldEnd < 0 || oldEnd > previous.length || previous.slice(oldEnd) !== next.slice(caret)) return [];
  let start = 0;
  while (start < Math.min(oldEnd, caret) && previous[start] === next[start]) start++;
  return mentions.flatMap(mention => {
    const before = mention.start + mention.length <= start;
    if (!before && mention.start < oldEnd) return [];
    const offset = before ? mention.start : mention.start + delta;
    if (!mentionStart(next, offset) || !mentionEnd(next, offset + mention.length)) return [];
    return [{ ...mention, start: offset }];
  });
}

/** Keep the suffix and UTF-16 positions intact when a choice is made in the middle of a draft. */
export function insertMention(text: string, range: NonNullable<ReturnType<typeof mentionQuery>>, target: { id: string; label: string },
  mentions: readonly MessagingMention[], maximum: number) {
  const token = mentionLabel(target.label);
  if (!token || mentions.length >= MAX_MESSAGING_MENTIONS) return null;
  const size = text.length - range.caret + range.start + token.length;
  if (size > maximum) return null;
  const replacement = token + (range.caret === text.length && size < maximum ? ' ' : '');
  const next = text.slice(0, range.start) + replacement + text.slice(range.caret);
  const caret = range.start + replacement.length;
  const retained = editedMentions(text, next, caret, mentions);
  const added = { userId: target.id, start: range.start, length: token.length };
  return { text: next, caret, mentions: [...retained, added].sort((a, b) => a.start - b.start) };
}
