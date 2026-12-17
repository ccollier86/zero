'use client';

/** Render participant identity and presence with an optional, participant-scoped action panel. */
import { useEffect, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { Avatar, AvatarFallback } from '../ui/avatar';
import { AvatarPresenceIndicator } from '../avatar-group/avatar-presence-indicator';
import { avatarGroupInitials } from '../avatar-group/avatar-group-layout';
import type { AvatarPresence } from '../avatar-group/avatar-group-types';
import type { MessagingParticipant } from '../../messaging/presentation';
import { cn } from '../../lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { Tooltip, TooltipTrigger, TooltipContent } from '../tooltip';
import { useMessageHold } from './use-message-hold';
import { useChatPopover } from './use-chat-popover';
import './messaging.css';

/** One corner contract for the image, fallback and status perimeter, including custom avatars. */
export function MessagingAvatar({ participant, presence, presenceEnabled = false, className, actions }: {
  participant: MessagingParticipant; presence?: AvatarPresence; presenceEnabled?: boolean; className?: string; actions?: ReactNode;
}) {
  const shape = participant.avatarShape;
  const style = shape ? { '--zero-messaging-avatar-radius': shape === 'circle' ? 'var(--zero-avatar-group-circle-radius, 9999px)'
    : shape === 'rounded' ? 'var(--zero-avatar-group-rounded-radius, var(--radius, 0.375rem))'
    : 'var(--zero-avatar-group-square-radius, 0px)' } as CSSProperties : undefined;
  const avatar = <span className={cn('zero-messaging-avatar', className)} data-shape={shape} style={style} aria-hidden="true">
    {participant.avatar ?? <Avatar><AvatarFallback>{avatarGroupInitials(participant.label)}</AvatarFallback></Avatar>}
    <AvatarPresenceIndicator enabled={!!presence} presence={presence} />
  </span>;
  // Keep this wrapper stable while freshness changes, so an avatar image is
  // never remounted/re-downloaded simply because its status became unknown.
  const content = presenceEnabled ? <AvatarStatusTooltip presence={presence}>{avatar}</AvatarStatusTooltip> : avatar;
  if (actions == null || typeof actions === 'boolean') return content;
  return <AvatarActions key={participant.id} label={participant.label} actions={actions}>{content}</AvatarActions>;
}

/** Share one native button for keyboard activation, taps, holds and Popover focus restoration. */
function AvatarActions({ label, actions, children }: { label: string; actions: ReactNode; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const hold = useMessageHold(() => setOpen(true));
  const placement = useChatPopover();
  const name = `Actions for ${label}`;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><button type="button" className="zero-messaging-avatar-trigger" aria-label={name} {...hold}>
      {children}
    </button></PopoverTrigger>
    <PopoverContent {...placement} align="start" className="zero-messaging-avatar-actions" aria-label={name}>
      <strong>{label}</strong>{actions}
    </PopoverContent>
  </Popover>;
}

/** Dismiss stale status without replacing the avatar when presence becomes unknown. */
function AvatarStatusTooltip({ presence, children }: { presence?: AvatarPresence; children: ReactElement }) {
  const [open, setOpen] = useState(false), enabled = !!presence;
  useEffect(() => { if (!enabled) setOpen(false); }, [enabled]);
  return <Tooltip open={enabled && open} onOpenChange={setOpen}><TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent>{presence?.label}</TooltipContent></Tooltip>;
}
