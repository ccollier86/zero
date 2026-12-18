'use client';
/** Compose the inbox and active chat with a shared boundary for floating controls. */

import * as React from 'react';
import { ArrowLeft } from '../animate-ui/icons/arrow-left';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import { ScrollArea } from '../ui/scroll-area';
import { ConversationBoundary } from './use-chat-popover';
import { cn } from '../../lib/utils';
import './messaging.css';

export interface MessagingLayoutProps {
  sidebar: React.ReactNode;
  sidebarHeader?: React.ReactNode;
  sidebarViewportRef?: React.Ref<HTMLDivElement>;
  mainProps?: React.HTMLAttributes<HTMLDivElement>;
  overlay?: React.ReactNode;
  sidebarFooter?: React.ReactNode;
  header: React.ReactNode;
  children: React.ReactNode;
  composer?: React.ReactNode;
  activity?: React.ReactNode;
  /** Controlled narrow-screen navigation; the existing AppShell remains the first sidebar. */
  mobileView?: 'list' | 'conversation';
  onBack?: () => void;
  viewportRef?: React.Ref<HTMLDivElement>;
  className?: string;
  /** Reuse the managed transcript in a widget or embedded thread without a second sidebar. */
  hideSidebar?: boolean;
}

/** Double-sidebar reference: this owns conversation sidebar + main, never a duplicate app shell. */
export function MessagingLayout({ sidebar, sidebarHeader, sidebarFooter, sidebarViewportRef, mainProps, overlay, header, children, composer, activity, mobileView = 'list', onBack, viewportRef, className, hideSidebar = false }: MessagingLayoutProps) {
  const [panel, setPanel] = React.useState<HTMLDivElement | null>(null);
  const [inbox, setInbox] = React.useState<HTMLElement | null>(null);
  return <section data-slot="messaging-layout" data-mobile-view={hideSidebar ? 'conversation' : mobileView} data-single-conversation={hideSidebar || undefined} className={cn('zero-messaging-layout', className)} aria-label="Messaging workspace">
    {!hideSidebar && <aside ref={setInbox} className="zero-messaging-sidebar" aria-label="Conversations">
      <ConversationBoundary.Provider value={inbox}>
        {sidebarHeader}
        <ScrollArea viewportRef={sidebarViewportRef} className="min-h-0 flex-1" scrollChaining="auto">{sidebar}</ScrollArea>
        {sidebarFooter}
      </ConversationBoundary.Provider>
    </aside>}
    <div {...mainProps} ref={setPanel} className="zero-messaging-main">
      <ConversationBoundary.Provider value={panel}>
      <header className="zero-messaging-header">{onBack && <MessagingTooltip label="Back to conversations"><Button type="button" variant="ghost" size="icon-sm" className="zero-messaging-back" aria-label="Back to conversations" onClick={onBack}><ArrowLeft className="size-4" /></Button></MessagingTooltip>}{header}</header>
      <ScrollArea viewportRef={viewportRef} className="min-h-0 flex-1" scrollChaining="auto"><div className="zero-messaging-transcript">{children}</div></ScrollArea>
      {activity && <div className="zero-messaging-activity-area">{activity}</div>}
      {composer && <footer className="zero-messaging-composer-area">{composer}</footer>}
      {overlay}
      </ConversationBoundary.Provider>
    </div>
  </section>;
}
