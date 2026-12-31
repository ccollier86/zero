/** Trusted application extensions for the signed-in direct and group transcript. */
import type { ReactNode } from 'react';
import type { ConversationRecord, DurableMessage } from '../../messaging/contracts';
import type { MessagingWorkspaceState } from './workspace-state';

export interface MessagingPlainTextSubmitContext {
  readonly conversation: ConversationRecord;
  readonly userId: string;
  readonly text: string;
  /** Stable for retries of this unchanged application draft. Authorize the action in your server. */
  readonly requestId: string;
  /** Cancel pending work when the conversation or authority leaves the workspace. */
  readonly signal: AbortSignal;
}

export type MessagingPlainTextSubmit = (input: MessagingPlainTextSubmitContext) =>
  'pass' | 'handled' | Promise<'pass' | 'handled'>;

export interface MessagingAfterMessageContext {
  readonly conversation: ConversationRecord;
  readonly userId: string;
  readonly message: DurableMessage;
  /** Edit an empty composer in this exact selection. Never submits or publishes typing. */
  readonly prefill: (text: string) => boolean;
}

export interface MessagingWorkspaceExtensions {
  /** Plain text only. Only 'pass' sends ordinary chat text. Return 'handled' when the app accepts it. */
  onPlainTextSubmit?: MessagingPlainTextSubmit;
  /** Return null for messages without app content. Recheck authority on the server for any action. */
  renderAfterMessage?: (input: MessagingAfterMessageContext) => ReactNode;
}

/** Scope both extension surfaces to an active, internal membership with an editable public lane. */
export function extensionConversation(state: MessagingWorkspaceState, userId: string) {
  const row = state.conversation;
  if (state.status !== 'ready' || state.loading || state.capabilities?.portal || state.visibility !== 'conversation'
    || !row || row.id !== state.selectedId || row.archived || row.kind !== 'direct' && row.kind !== 'group'
    || !row.participants.some(member => member.id === userId && member.kind === 'user'
      && (member.role === 'member' || member.role === 'owner'))) return;
  return row;
}

/** Incoming messages and avatar updates are fine. A changed audience requires another explicit submit. */
export function sameAudience(prior: ConversationRecord, current?: ConversationRecord): boolean {
  return !!current && prior.id === current.id && prior.kind === current.kind && prior.ownerEpoch === current.ownerEpoch
    && prior.participants.length === current.participants.length
    && prior.participants.every((member, index) => {
      const peer = current.participants[index];
      return peer?.id === member.id && peer.kind === member.kind && peer.joinedAt === member.joinedAt && peer.role === member.role;
    });
}

export interface PlainTextAttempt {
  submit: MessagingPlainTextSubmit;
  conversation: ConversationRecord;
  userId: string;
  signal: AbortSignal;
  current: () => boolean;
}

/** Even a handler that ignores cancellation cannot keep the original draft locked across a scope change. */
export async function decidePlainText(attempt: PlainTextAttempt, text: string, requestId: string) {
  const { signal, conversation, userId, submit } = attempt;
  let cancel!: () => void;
  const stale = new Promise<never>((_, reject) => { cancel = () => reject(new DOMException('Selection changed.', 'AbortError')); });
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const action = Promise.resolve().then(() => {
      signal.throwIfAborted();
      if (!attempt.current()) throw new Error('Conversation changed.');
      return submit({ signal, conversation, userId, text, requestId });
    });
    return await Promise.race([stale, action]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
