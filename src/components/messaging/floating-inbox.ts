/** Scope-local navigation hints and a single authorized projection for every minimized chat. */
import { useLayoutEffect, useState } from 'react';
import type { ConversationRecord, MessagingInboxSummary } from '../../messaging/contracts';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import { MessagingLiveError } from '../../messaging/live-error';

export const MAX_HEADS = 8;

/** The limit applies only to shortcuts, never to drafts or sends. */
export function changeHeads(ids: readonly string[], minimize?: string, remove?: string) {
  const next = ids.filter(id => id !== minimize && id !== remove);
  if (minimize && minimize !== remove) next.unshift(minimize);
  next.length = Math.min(next.length, MAX_HEADS);
  return next.length === ids.length && next.every((id, i) => id === ids[i]) ? ids : next;
}

/** Old servers may only supply a head for a currently admitted inbox row. */
function legacySummary(rows: readonly ConversationRecord[], ids: readonly string[], userId: string) {
  return ids.flatMap(id => {
    const row = rows.find(item => item.id === id && !item.archived);
    if (!row) return [];
    const peer = row.kind === 'direct' && row.participants.find(member => member.id !== userId);
    return [{ id, kind: row.kind, label: peer && peer.name || row.title || 'Conversation', unread: row.unreadCount > 0 }];
  });
}

/** No retained labels while a replacement scope or grant is being checked. */
export function useFloatingInbox(controller: MessagingWorkspaceController, enabled: boolean, modern: boolean) {
  const [ids, setIds] = useState<readonly string[]>([]);
  const [snapshot, setSnapshot] = useState<{ ids: readonly string[]; value: MessagingInboxSummary }>();
  useLayoutEffect(() => {
    if (!enabled || !modern || !controller.source.watchInboxSummary) {
      setSnapshot(undefined);
      return;
    }
    const abort = new AbortController();
    const current = () => controller.current() && !abort.signal.aborted;
    const clear = (error: unknown) => {
      if (!current()) return;
      setSnapshot(undefined);
      if (error instanceof MessagingLiveError && !error.retryable) setIds(old => old.length ? [] : old);
    };
    let stop: (() => void) | undefined;
    try {
      stop = controller.source.watchInboxSummary(ids, value => {
        if (!current()) return;
        const admitted = ids.filter(id => value.heads.some(head => head.id === id));
        if (admitted.length !== ids.length) {
          for (const id of ids) if (!admitted.includes(id) && !value.archivedIds?.includes(id)) controller.continuity?.forget(id);
          setIds(old => old === ids ? admitted : old);
        }
        setSnapshot({ ids, value });
      }, { signal: abort.signal, onError: clear });
    } catch (error) { clear(error); }
    return () => { abort.abort(); stop?.(); };
  }, [ids, controller, enabled, modern]);
  const summary = enabled && snapshot?.ids === ids ? snapshot.value : undefined;
  const heads = modern ? summary?.heads ?? [] : legacySummary(controller.getSnapshot().conversations, ids, controller.userId);
  return {
    heads, count: summary?.unreadCount,
    move(minimize?: string, remove?: string) { setIds(old => changeHeads(old, minimize, remove)); },
  };
}
