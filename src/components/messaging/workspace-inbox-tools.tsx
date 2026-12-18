'use client';

/** The inbox and the support queue share the heading, with only the current view's actions. */
import { useState, type ReactNode } from 'react';
// Zero's icon catalog does not yet include an archive box.
import { Archive } from 'lucide-react';
import { ArrowLeft } from '../animate-ui/icons/arrow-left';
import { MessageCircle } from '../animate-ui/icons/message-circle';
import { MessageSquare } from '../animate-ui/icons/message-square';
import type { AvatarGroupShape } from '../avatar-group/avatar-group-types';
import { Menu } from '../animate-ui/icons/menu';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { useChatPopover } from './use-chat-popover';
import { Button } from '../ui/button';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { MessagingTooltip } from './messaging-tooltip';
import { WorkspaceHistory } from './workspace-history';
import { WorkspaceStart } from './workspace-start';
import './workspace-inbox-tools.css';

interface InboxToolsProps {
  controller: MessagingWorkspaceController;
  state: MessagingWorkspaceState;
  shape?: AvatarGroupShape;
  compact?: boolean;
  actions?: ReactNode;
  queue: boolean;
  onToggleQueue: () => void;
  onStartOpen: (open: boolean) => void;
  onHistoryOpen: (open: boolean) => void;
  sidebarAction?: ReactNode;
}

export function WorkspaceInboxTools({ compact, actions, controller, state, shape, queue, onToggleQueue, onStartOpen, onHistoryOpen, sidebarAction }: InboxToolsProps) {
  const [menu, setMenu] = useState(false);
  const placement = useChatPopover();
  const supportLabel = queue ? 'Back to messages' : 'Open support queue';
  const archiveLabel = state.showArchived ? 'Active conversations' : 'Archived conversations';
  const choices = <>
    {state.capabilities?.canSupport && <MessagingTooltip label={supportLabel}>
      <Button type="button" size="icon-sm" variant={queue ? 'secondary' : 'ghost'}
        aria-label={supportLabel} aria-pressed={queue} onClick={() => { setMenu(false); onToggleQueue(); }}>
        {queue ? <MessageSquare aria-hidden="true" /> : <MessageCircle aria-hidden="true" />}{compact && supportLabel}
      </Button>
    </MessagingTooltip>}
    {!queue && <>
      {state.capabilities?.historyPeriods && <WorkspaceHistory labeled={compact} controller={controller} state={state} onOpenChange={onHistoryOpen} />}
      <MessagingTooltip label={archiveLabel}>
        <Button type="button" size="icon-sm" variant={state.showArchived ? 'secondary' : 'ghost'}
          aria-label={archiveLabel} onClick={() => { setMenu(false); controller.latestConversations(!state.showArchived); }}>
          {state.showArchived ? <ArrowLeft aria-hidden="true" /> : <Archive aria-hidden="true" />}{compact && archiveLabel}
        </Button>
      </MessagingTooltip>
    </>}
  </>;
  return <span className="zero-messaging-inbox-tools">
    {compact ? <Popover open={menu} onOpenChange={setMenu}>
      <MessagingTooltip label="Inbox options" disabled={menu}>
        <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Inbox options"><Menu aria-hidden="true" /></Button></PopoverTrigger>
      </MessagingTooltip>
      <PopoverContent {...placement} align="end" className="zero-floating-options" aria-label="Inbox options">{choices}</PopoverContent>
    </Popover> : choices}
    {!queue && (sidebarAction ?? <WorkspaceStart onOpenChange={onStartOpen} controller={controller} state={state} shape={shape} />)}
    {actions}
  </span>;
}
