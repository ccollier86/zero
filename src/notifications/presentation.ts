/** Content-free alert routing, not membership, authorization, delivery or a read receipt. */
export interface NotificationChatPresentation {
  readonly kind: 'chat';
  readonly conversationId: string;
  readonly messageId: string;
  /** Only present on the notice targeted to the selected people. Never includes a name or roster. */
  readonly mention?: true;
}
const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
export function isNotificationChatPresentation(value: unknown): value is NotificationChatPresentation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const mentions = Object.hasOwn(r, 'mention');
  return Object.keys(r).length === (mentions ? 4 : 3) && (!mentions || r.mention === true) && r.kind === 'chat'
    && typeof r.conversationId === 'string' && id.test(r.conversationId)
    && typeof r.messageId === 'string' && id.test(r.messageId);
}
export function notificationChatPresentation(metadata: string | null): NotificationChatPresentation | null {
  if (!metadata || metadata.length > 2048) return null;
  try {
    const decoded = JSON.parse(metadata);
    const r = decoded?.zero;
    if (!r || r.version !== 1) return null;
    const { version: _, ...presentation } = r;
    if (!isNotificationChatPresentation(presentation)) return null;
    // 2.16.0 put the flag in the tuple. Keep reading those retained notices.
    return decoded.zeroMention === true ? { ...presentation, mention: true } : presentation;
  } catch { return null; }
}
