'use client';
/** Give portaled chat popovers the visible bounds of the panel that owns their trigger. */
import { createContext, useContext } from 'react';
import type { PopoverContentProps } from '../popover';

export const ConversationBoundary = createContext<HTMLElement | null>(null);

/** Let Radix flip and shift the surface, then scroll its body when there is no room left. */
export function useChatPopover(): PopoverContentProps & { 'data-chat-overlay'?: string } {
  const panel = useContext(ConversationBoundary);
  return {
    'data-chat-overlay': panel?.closest('[data-floating-root]')?.id,
    collisionBoundary: panel ?? undefined,
    collisionPadding: 10,
    sideOffset: 7,
    sticky: 'always',
    hideWhenDetached: true,
    style: {
      boxSizing: 'border-box',
      maxWidth: 'min(calc(100vw - 20px), var(--radix-popover-content-available-width, 100vw))',
      maxHeight: 'min(calc(100dvh - 20px), var(--radix-popover-content-available-height, 100dvh))',
      overflowY: 'auto',
      overscrollBehavior: 'contain',
    },
  };
}
