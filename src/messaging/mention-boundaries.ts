/** Shared UTF-16 boundaries for the composer, message writer and SDK. Plain text is never parsed into recipients. */
import type { MessagingMention } from './contracts';

export const MAX_MESSAGING_MENTIONS = 10;

export function mentionStart(text: string, start: number): boolean {
  return start === 0 || /[\s\p{Ps}\p{Pi}"']/u.test(text[start - 1] ?? '');
}

export function mentionEnd(text: string, end: number): boolean {
  return end === text.length || /[\s\p{Pe}\p{Pf}.,;:!?…。，、！？"']/u.test(text[end] ?? '');
}

/** The visible label is always the admitted display name, never an unverified nickname or an opaque ID. */
export function mentionLabel(name: string | undefined): string | null {
  const label = name?.trim();
  // Preserve real RTL names and emoji joiners. Invisible-only names and direction overrides can hide the selection.
  return label && label.length <= 241 && /[\p{L}\p{N}\p{P}\p{S}]/u.test(label)
    && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(label) ? '@' + label : null;
}

export function validMentionRange(text: string, { start, length }: MessagingMention, previousEnd: number): boolean {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < previousEnd || length < 2 || length > 242) return false;
  const end = start + length;
  if (end > text.length || !mentionStart(text, start) || !mentionEnd(text, end)) return false;
  return text.slice(start, end) === mentionLabel(text.slice(start + 1, end));
}
