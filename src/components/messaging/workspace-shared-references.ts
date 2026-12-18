/** Parse candidate text locally. Never fetch a URL, image, favicon or mailbox to verify it. */
import { isValidEmail } from '../../auth/auth-email-identity';
import type { DurableMessage } from '../../messaging/contracts';
import { safeBlogHref } from '../blog/blog-utils';

export interface SharedReference {
  readonly href: string;
  readonly label: string;
  readonly createdAt: number;
  readonly messageId: string;
}

/** Remove prose punctuation while preserving balanced parentheses in paths. */
function unwrap(raw: string) {
  const value = raw.replace(/^[(['“‘]+/u, '');
  let end = value.length, balance = 0;
  for (const char of value) balance += char === '(' ? 1 : char === ')' ? -1 : 0;
  while (end) {
    const last = value[end - 1]!;
    if (last === ')' && balance < 0) balance++;
    else if (!/[.,;:!?'”’\]}]/u.test(last)) break;
    end--;
  }
  return value.slice(0, end);
}

/** Match complete tokens, never a suffix of a credential, URL query or selected mention. */
export function sharedReferences(message: DurableMessage, kind: 'links' | 'emails'): SharedReference[] {
  const seen = new Set<string>(), matches: SharedReference[] = [];
  for (const token of message.text.matchAll(/[^\s<>"\x60]+/gu)) {
    if (message.mentions?.some(m => token.index < m.start + m.length && token.index + token[0].length > m.start)) continue;
    const value = unwrap(token[0]);
    if (!value || /[\p{Cc}\p{Cf}\\]/u.test(value)) continue;
    let href: string, label: string;
    if (kind === 'emails') {
      label = value.replace(/^mailto:/i, '');
      if (!isValidEmail(label) || /[/?#%]/.test(label)) continue;
      const [local, host] = label.split('@');
      href = 'mailto:' + encodeURIComponent(local!) + '@' + host!.toLowerCase();
    } else {
      if (!/^(?:https?:\/\/|www\.)(?!\/)/i.test(value)) continue;
      const link = safeBlogHref(/^www\./i.test(value) ? 'https://' + value : value);
      if (!link) continue;
      const url = new URL(link);
      if (!url.hostname || url.hostname.includes('..') || /^www\.?$/i.test(url.hostname)) continue;
      href = label = url.href;
    }
    if (!seen.has(href)) matches.push({ href, label, createdAt: message.createdAt, messageId: message.id });
    seen.add(href);
  }
  return matches;
}
