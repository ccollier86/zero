'use client';
/** Scroll through live chat rows without moving the transcript or changing its read cursor. */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button } from '../ui/button';
import type { MessagingConversationSummary } from '../../messaging/presentation';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import type { InboxPosition } from './workspace-display';
import { WorkspaceConversationMenu } from './workspace-conversation-menu';
import { ConversationList } from './conversation-parts';

interface Props {
  controller: MessagingWorkspaceController;
  state: MessagingWorkspaceState;
  position?: InboxPosition;
  viewport: HTMLDivElement | null;
  query: string;
  rows: MessagingConversationSummary[];
  livePresence: boolean;
  onSelect: (id: string) => void;
  children?: ReactNode;
}

/** Save an overlapping DOM row before moving a window. Native anchoring alone varies by browser. */
function useInboxScroll({ viewport, controller, query, state, position }: Props) {
  const { conversations, conversationsCursor, conversationPage, showArchived, loadingConversations, listError, inboxFilter } = state;
  const anchor = useRef<{ id: string; offset: number } | null>(null);
  const resetKey = JSON.stringify([query, showArchived, inboxFilter]);
  const restored = useRef(false);
  useLayoutEffect(() => {
    restored.current = false;
    anchor.current = null;
    if (position && position.key !== resetKey) Object.assign(position, { key: resetKey, top: 0, id: undefined, offset: undefined });
    if (viewport) viewport.scrollTop = 0;
  }, [viewport, resetKey, position, controller]);

  useLayoutEffect(() => {
    if (!viewport) return;
    const relative = (row: HTMLElement) => row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    if (position && !restored.current && viewport.clientHeight && !loadingConversations && !listError) {
      restored.current = true;
      viewport.scrollTop = position.top;
      if (position.id) anchor.current = { id: position.id, offset: position.offset ?? 0 };
    }
    const saved = anchor.current;
    if (saved && viewport.clientHeight) {
      const row = Array.from(viewport.querySelectorAll<HTMLElement>('[data-conversation-id]'))
        .find(button => button.dataset.conversationId === saved.id);
      if (row) viewport.scrollTop += relative(row) - saved.offset;
      // During a live reorder the new suffix can arrive in a later frame.
      // Ignore the browser's automatic clamp until the overlap has returned.
      else if (loadingConversations) return;
    }
    const capture = () => {
      if (!viewport.clientHeight || position && !restored.current) return;
      const rows = viewport.querySelectorAll<HTMLElement>('[data-conversation-id]');
      const top = viewport.getBoundingClientRect().top;
      const row = Array.from(rows).find(el => el.getBoundingClientRect().bottom > top);
      anchor.current = row && (viewport.scrollTop > 0 || conversationPage > 0 || loadingConversations) ? { id: row.dataset.conversationId!, offset: relative(row) } : null;
      if (position) Object.assign(position, { top: viewport.scrollTop, id: anchor.current?.id, offset: anchor.current?.offset });
    };
    const nearEdge = () => {
      if (query || !viewport.clientHeight || loadingConversations || listError || !controller.current()) return;
      const gap = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      if (conversationPage && viewport.scrollTop < 120 && gap > 120) controller.scrollConversations('newer');
      else if (conversationsCursor && gap < 160 && (viewport.scrollTop > 120 || !conversationPage)) controller.scrollConversations('older');
    };
    const scroll = () => { capture(); nearEdge(); };
    if (!loadingConversations) capture();
    viewport.addEventListener('scroll', scroll, { passive: true });
    const resize = new ResizeObserver(nearEdge);
    resize.observe(viewport);
    return () => { resize.disconnect(); viewport.removeEventListener('scroll', scroll); };
  }, [controller, viewport, query, position, inboxFilter, conversations, conversationsCursor, conversationPage, loadingConversations, listError]);
}

export function WorkspaceInboxList(props: Props) {
  const { controller, state, rows, query, children } = props;
  useInboxScroll(props);
  const { showArchived, listError, conversationPage, conversationsCursor, loadingConversations } = state;
  const matches = query ? rows.filter(row => (row.participant.label + ' ' + row.preview).toLowerCase().includes(query)) : rows;
  return <>
    {(matches.length > 0 || !children || loadingConversations) && <>
      {!showArchived && matches.length > 0 && <h3 className="zero-inbox-label">{query ? 'Chats' : 'Recent'}</h3>}
      <ConversationList livePresence={props.livePresence} loading={loadingConversations || !!listError} activeId={state.selectedId}
        onSelect={props.onSelect} conversations={matches}
        actions={row => <WorkspaceConversationMenu controller={controller} row={row} connected={props.livePresence} onOpen={() => props.onSelect(row.id)} />}
        emptyLabel={query ? 'No matching chats in view' : showArchived ? 'No archived conversations' : state.inboxFilter === 'unread' ? 'You’re all caught up' : state.inboxFilter === 'groups' ? 'No group conversations' : undefined} />
    </>}
    {!listError && !loadingConversations && query && (conversationPage || conversationsCursor) ? <div className="zero-inbox-hint">
        <span>Filtering loaded chats</span>
        {!!conversationPage && <Button size="xs" variant="ghost" onClick={() => controller.scrollConversations('newer')}>Search newer chats</Button>}
        {conversationsCursor && <Button size="xs" variant="ghost" onClick={() => controller.scrollConversations('older')}>Search older chats</Button>}
      </div> : null}
    {children}
  </>;
}
