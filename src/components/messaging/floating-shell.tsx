'use client';

/** One desktop popover, nonmodal chat or managed phone dialog at a time. */
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { ControlledModal } from '../../modals/modal-controlled';
import { modalStore } from '../../modals/modal-store';
import { Button } from '../ui/button';
import { MessageCircle } from '../animate-ui/icons/message-circle';
import { Maximize } from '../animate-ui/icons/maximize';
import { Minimize } from '../animate-ui/icons/minimize';
import { ChevronDown } from '../animate-ui/icons/chevron-down';
import { X } from '../animate-ui/icons/x';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { MessagingTooltip } from './messaging-tooltip';
import { FloatingHeads } from './floating-heads';
import type { MessagingInboxHead } from '../../messaging/contracts';
import './floating-chat.css';

const subscribe = (update: () => void) => {
  const sub = modalStore.subscribe(update);
  return () => sub.unsubscribe();
};
const top = () => modalStore.getSnapshot().context.modals.at(-1);
export function useChatForeground(modal: boolean, page: boolean) {
  const covering = useSyncExternalStore(subscribe, top, () => undefined);
  const [outside, setOutside] = useState(false);
  useLayoutEffect(() => {
    const check = (event: Event) => {
      if (event.target instanceof Element) {
        const overlay = event.target.closest<HTMLElement>('[data-chat-overlay]')?.dataset.chatOverlay;
        setOutside(!event.target.closest('[data-floating-root]') && !(overlay && document.getElementById(overlay)));
      }
    };
    document.addEventListener('focusin', check);
    document.addEventListener('pointerdown', check);
    return () => {
      document.removeEventListener('focusin', check);
      document.removeEventListener('pointerdown', check);
    };
  }, []);
  return modal ? covering?.descriptor?.dataSlot === 'floating-chat' : !covering && (page || !outside);
}

export type FloatingMode = 'closed' | 'dock' | 'expanded';
interface FloatingShellProps {
  mode: FloatingMode;
  modal: boolean;
  selected: string | null;
  count?: number;
  heads: readonly MessagingInboxHead[];
  bottomOffset?: string;
  expand?: () => void;
  close: () => void;
  inbox: () => void;
  minimize: () => void;
  restore: (id: string) => void;
  remove: (id: string) => void;
  view: (actions: { inboxActions?: ReactNode; conversationActions?: ReactNode }) => ReactNode;
}

function Action({ label, run, children }: { label: string; run: () => void; children: ReactNode }) {
  return <MessagingTooltip label={label}>
    <Button type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={run}>{children}</Button>
  </MessagingTooltip>;
}

export function FloatingShell({ mode, modal, selected, count, heads, bottomOffset, expand,
  close, inbox, minimize, restore, remove, view }: FloatingShellProps) {
  const fab = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const id = useId();
  const covering = useSyncExternalStore(subscribe, top, () => undefined);
  const wasModal = useRef(false);
  const returnFocus = useRef(false);
  const showModal = modal && (!covering || wasModal.current);
  const open = mode !== 'closed', expanded = mode === 'expanded';
  const list = open && !modal && !selected;
  const chat = open && !modal && !!selected;
  const badge = count && count >= 100 ? '99+' : count || null;
  const label = 'Messages' + (badge ? ', ' + badge + (count === 1 ? ' unread chat' : ' unread chats') : '');
  const focusLauncher = () => fab.current?.focus({ preventScroll: true });
  const end = (action: () => void) => { action(); if (!modal) focusLauncher(); };
  useLayoutEffect(() => {
    // Dismissing an unrelated app dialog must not pull focus or read attention into chat.
    if (chat && !top()) panel.current?.focus({ preventScroll: true });
  }, [chat, selected]);
  useLayoutEffect(() => {
    const prior = wasModal.current;
    wasModal.current = showModal;
    if (open) returnFocus.current = false;
    else if (prior) returnFocus.current = true;
    // The manager releases focus and inertness after retiring a controlled dialog.
    if (!showModal && (!returnFocus.current || covering)) return;
    if (showModal) {
      const frame = requestAnimationFrame(() => {
        if (top()?.descriptor?.dataSlot === 'floating-chat' && !panel.current?.contains(document.activeElement))
          panel.current?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
    // Exit paint can outlive the descriptor. Wait for Zero's shell to allow interaction.
    const surface = fab.current?.closest('[data-zero-modal-surface]');
    const restore = () => {
      if (surface?.hasAttribute('inert') || !returnFocus.current) return;
      returnFocus.current = false;
      if (!top() && fab.current?.isConnected && document.activeElement === document.body) focusLauncher();
    };
    if (!surface?.hasAttribute('inert')) { restore(); return; }
    const observer = new MutationObserver(restore);
    observer.observe(surface, { attributes: true, attributeFilter: ['inert'] });
    return () => observer.disconnect();
  }, [chat, selected, showModal, open, covering?.id]);

  const size = expand && <Action label={expanded ? 'Return to floating chat' : 'Expand messages'} run={expand}>
    {expanded ? <Minimize /> : <Maximize />}
  </Action>;
  const exit = <Action label={selected ? 'Close conversation' : 'Close messages'} run={() => end(close)}><X /></Action>;
  const actions = {
    inboxActions: selected ? undefined : <>{size}{exit}</>,
    conversationActions: !selected ? undefined : <div className="zero-chat-window-tools">
      {size}<Action label="Minimize conversation" run={() => end(minimize)}><ChevronDown /></Action>{exit}
    </div>,
  };
  const body = open && <section data-floating-root="" aria-label={selected ? 'Conversation' : 'Chats'} id={id}
    className="zero-chat-panel" tabIndex={-1} ref={panel} onKeyDown={event => {
      if (chat && event.key === 'Escape' && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) {
        event.preventDefault(); end(minimize);
      }
    }}>{view(actions)}</section>;
  return <>
    <div className="zero-floating-messages" hidden={modal} style={{ '--zero-chat-offset': bottomOffset } as CSSProperties}>
      <Popover open={list} onOpenChange={next => next ? inbox() : list && close()}>
        <MessagingTooltip side="left" label={chat ? 'Show chats' : label} disabled={list}>
          <PopoverTrigger asChild>
            <Button type="button" size="icon" ref={fab} className="zero-chat-launcher"
              aria-label={label} aria-controls={open ? id : undefined} aria-expanded={open}>
              {list ? <X /> : <MessageCircle />}
              {badge && <span aria-hidden="true" className="zero-chat-count">{badge}</span>}
            </Button>
          </PopoverTrigger>
        </MessagingTooltip>
        {list && <PopoverContent side="top" align="end" sideOffset={12} collisionPadding={12}
          aria-label="Chats" className="zero-floating-inbox"
          onOpenAutoFocus={event => { event.preventDefault(); panel.current?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={event => { if (panel.current?.isConnected) event.preventDefault(); }}>
          {body}
        </PopoverContent>}
      </Popover>
      {!list && !modal && !!heads.length && <FloatingHeads heads={heads} restore={restore}
        remove={key => { remove(key); focusLauncher(); }} />}
      {chat && <div className="zero-chat-window">{body}</div>}
    </div>
    {showModal && <ControlledModal open onOpenChange={value => { if (!value) minimize(); }}
      descriptor={{ title: 'Messages', size: 'full', height: 'fixed', scrollTreatment: 'native',
        dataSlot: 'floating-chat', className: 'zero-floating-modal', trigger: fab.current,
        initialFocus: '[data-floating-root]', body }} />}
  </>;
}
