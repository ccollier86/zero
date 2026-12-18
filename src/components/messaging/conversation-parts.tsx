'use client';
/** Composable list, header, search and day markers for messaging surfaces. */

import * as React from 'react';
import { MessageSquare } from '../animate-ui/icons/message-square';
import { Users } from '../animate-ui/icons/users';
import { X } from '../animate-ui/icons/x';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import { Search } from '../animate-ui/icons/search';
import type { AvatarPresence } from '../avatar-group/avatar-group-types';
import { Input } from '../ui/input';
import { MenuActiveHighlight } from '../overlays/menu-active-highlight';
import { cn } from '../../lib/utils';
import type { MessagingConversationSummary, MessagingParticipant } from '../../messaging/presentation';
import { useClientMaybe } from '../../frontend/client/client-context';
import { useGuardianPresence } from '../../frontend/client/guardian-presence-hooks';
import { conversationHeaderPresence, useMessagingPresence } from './use-messaging-presence';
import { MessagingAvatar } from './messaging-avatar';
import './messaging.css';
import './workspace-inbox.css';

export interface ConversationListProps {
  conversations: readonly MessagingConversationSummary[];
  /** Separate sibling controls never trigger the row's open/read action. */
  actions?: (row: MessagingConversationSummary) => React.ReactNode;
  activeId?: string | null;
  onSelect: (id: string) => void;
  loading?: boolean;
  emptyLabel?: string;
  className?: string;
  /** Observe the existing Guardian feed when provided. False keeps this a controlled-only view. */
  livePresence?: boolean;
}

/** Controlled list: keeps existing keyed rows during reactivity and never marks messages read. */
export function ConversationList(props: ConversationListProps) {
  const client = useClientMaybe();
  return client?.presence && props.livePresence !== false ? <ConnectedConversationList {...props} /> : <ConversationListView {...props} />;
}
function ConnectedConversationList(props: ConversationListProps) {
  const { presenceFor } = useMessagingPresence();
  return <ConversationListView {...props} presenceFor={presenceFor} />;
}
function ConversationListView({ conversations, actions, activeId, onSelect, loading, emptyLabel = 'No conversations yet', className, presenceFor }:
  ConversationListProps & { presenceFor?: (participant: MessagingParticipant) => AvatarPresence | undefined }) {
  const [container, setContainer] = React.useState<HTMLUListElement | null>(null);
  return <ul ref={setContainer} data-slot="conversation-list" className={cn('zero-messaging-conversations', className)} aria-label="Conversation list" aria-busy={!!loading}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
        || !(event.target instanceof HTMLElement) || !event.target.matches('[data-conversation-open]')) return;
      const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-conversation-open]')];
      const index = choices.indexOf(event.target as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : Math.max(0, Math.min(choices.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      event.preventDefault(); choices[next]?.focus();
    }}>
    <MenuActiveHighlight container={container} activeSelector="[data-active]" hoverSelector="[data-conversation-open]" preserveSelectionFill={false} />
    {conversations.map(conversation => {
      const unread = Number.isSafeInteger(conversation.unreadCount) && conversation.unreadCount! > 0 ? conversation.unreadCount! : 0;
      const presence = conversation.presence ?? presenceFor?.(conversation.participant);
      const group = conversation.participant.kind === 'group';
      return <li key={conversation.id} data-unread={unread > 0 || undefined}>
        <button type="button" data-conversation-open="" data-conversation-id={conversation.id} data-active={activeId === conversation.id || undefined}
          aria-pressed={activeId === conversation.id} className="zero-messaging-conversation" onClick={() => onSelect(conversation.id)}>
          <span className="zero-inbox-avatar">
            <MessagingAvatar participant={conversation.participant} presence={presence} presenceEnabled className="zero-messaging-conversation-avatar" />
            {group && <span className="zero-inbox-group"><Users aria-hidden="true" /><span className="sr-only">Group</span></span>}
          </span>
          <span className="zero-messaging-conversation-detail">
            <span className="zero-messaging-conversation-title">
              <b dir="auto">{conversation.participant.label}</b>
              {conversation.channelLabel && (!group || conversation.channelLabel !== 'Group') && <small className="zero-inbox-channel">{conversation.channelLabel}</small>}
              <small>{conversation.updatedAtLabel}</small>
            </span>
            <span className="zero-inbox-line">
              <span className={cn('zero-messaging-conversation-preview', conversation.activityLabel && 'is-active')}>
                {conversation.activityLabel || <>{conversation.authorLabel && <span>{conversation.authorLabel}: </span>}<bdi>{conversation.preview}</bdi></>}
              </span>
              {unread > 0 && <span className="zero-messaging-unread" aria-label={unread + (unread === 1 ? ' unread message' : ' unread messages')}>{unread > 99 ? '99+' : unread}</span>}
            </span>
          </span>
          {presence && <span className="sr-only">{presence.label}</span>}
        </button>
        {actions?.(conversation)}
      </li>;
    })}
    {!conversations.length && <li className="zero-messaging-list-empty"><MessageSquare aria-hidden="true" className="size-5" /><span role="status">{loading ? 'Loading conversations…' : emptyLabel}</span></li>}
  </ul>;
}

export interface ConversationListHeadingProps {
  title?: string;
  count?: number;
  action?: React.ReactNode;
  query?: string;
  onQueryChange?: (query: string) => void;
}
/** Search is controlled: the authorized source, not this heading, determines matching conversations. */
export function ConversationListHeading({ title = 'Messages', count, action, query = '', onQueryChange }: ConversationListHeadingProps) {
  const input = React.useRef<HTMLInputElement>(null);
  return <div className="zero-messaging-list-heading">
    <div><h2>{title}</h2>{count !== undefined && Number.isSafeInteger(count) && count >= 0 && <span className="zero-messaging-counter">{count}</span>}<span className="zero-messaging-list-action">{action}</span></div>
    {onQueryChange && <div className="zero-inbox-search">
      <Search aria-hidden="true" />
      <Input ref={input} aria-label="Search conversations" placeholder="Search conversations…" value={query}
        onChange={event => onQueryChange(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) { event.preventDefault(); onQueryChange(''); } }} />
      {query && <MessagingTooltip label="Clear search"><Button type="button" variant="ghost" size="icon-xs" aria-label="Clear search"
        onClick={() => { onQueryChange(''); input.current?.focus(); }}><X aria-hidden="true" /></Button></MessagingTooltip>}
    </div>}
  </div>;
}

export interface ConversationHeaderProps {
  participant: MessagingParticipant;
  /** Optional participant controls on the header avatar, separate from conversation actions. */
  avatarActions?: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Use the status line in place of a generic subtitle in narrow conversations. */
  compactStatus?: boolean;
  presence?: AvatarPresence;
  actions?: React.ReactNode;
  /** False omits automatic Guardian binding, not explicitly supplied presence. */
  livePresence?: boolean;
}
/** Capability-dependent calls, profile, menus and takeover controls are explicit action slots. */
export function ConversationHeader(props: ConversationHeaderProps) {
  const client = useClientMaybe();
  return client?.presence && props.livePresence !== false ? <ConnectedConversationHeader {...props} /> : <ConversationHeaderView {...props} />;
}
function ConnectedConversationHeader(props: ConversationHeaderProps) {
  const snapshot = useGuardianPresence();
  return <ConversationHeaderView {...props} presence={props.presence ?? conversationHeaderPresence(snapshot, props.participant)} />;
}
/** Keep participant actions and conversation controls independently focusable. */
function ConversationHeaderView({ participant, subtitle, presence, actions, avatarActions, compactStatus }: ConversationHeaderProps) {
  return <div data-slot="conversation-header" className="zero-messaging-conversation-header">
    <MessagingAvatar participant={participant} actions={avatarActions} presence={presence} presenceEnabled className="zero-messaging-conversation-avatar" />
    <div className="zero-messaging-header-identity"><h2>{participant.label}{participant.kind === 'assistant' && <span className="zero-messaging-assistant-tag">AI</span>}</h2><div>{compactStatus && presence
      ? <><span className="zero-messaging-subtitle">{subtitle}</span><span className="zero-messaging-compact-status">{presence.label}</span></>
      : subtitle}</div></div>
    {presence && <span className="zero-messaging-presence-label">{presence.label}</span>}
    <div className="zero-messaging-header-actions">{actions}</div>
  </div>;
}

export function ConversationSeparator({ children }: { children: string }) {
  return <div className="zero-messaging-separator" role="separator" aria-label={children}><span aria-hidden="true">{children}</span></div>;
}
