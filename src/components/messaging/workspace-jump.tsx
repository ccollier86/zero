'use client';
/** Keep the latest-message action inside the active ScrollArea without moving transcript rows. */
import { createPortal } from 'react-dom';
import { ArrowDown } from '../animate-ui/icons/arrow-down';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import './workspace-jump.css';

interface WorkspaceJumpProps {
  viewport: HTMLDivElement | null;
  count: number;
  hasNewer: boolean;
  onJump: () => void;
}

/** Announce only admitted arrivals. When the head is held outside the current page, omit an uncertain count. */
export function WorkspaceJump({ viewport, count, hasNewer, onJump }: WorkspaceJumpProps) {
  const frame = viewport?.closest('[data-slot="scroll-area"]');
  if (!frame) return null;
  const arrival = hasNewer ? 'New messages' : count > 0 ? `${count} new message${count === 1 ? '' : 's'}` : '';
  const label = arrival ? `${arrival} · Jump to latest` : 'Jump to latest';
  return createPortal(<div className="zero-workspace-jump" data-arrival={!!arrival || undefined}>
    <MessagingTooltip label="Jump to latest">
      <Button type="button" size={arrival ? 'sm' : 'icon'} variant={arrival ? 'default' : 'outline'}
        aria-label={label} animateIcon={false} onPointerDown={event => event.preventDefault()} onClick={onJump}>
        <ArrowDown aria-hidden="true" />
        <span aria-live="polite" aria-atomic="true" hidden={!arrival}>{arrival}</span>
      </Button>
    </MessagingTooltip>
  </div>, frame);
}
