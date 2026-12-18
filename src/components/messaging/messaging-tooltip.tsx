'use client';

/** Keep one named control for hover, keyboard, tap and a non-activating touch or pen hold. */
import { useEffect, useState, type ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '../tooltip';
import { useMessageHold } from './use-message-hold';

export function MessagingTooltip({ label, children, disabled = false, container, side }: {
  label: string; children: ReactElement; disabled?: boolean; side?: 'left' | 'right'; container?: HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const hold = useMessageHold(() => setOpen(true), !disabled);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  return <Tooltip open={!disabled && open} onOpenChange={value => setOpen(!disabled && value)}>
    <TooltipTrigger asChild {...hold} onPointerCancel={() => setOpen(false)}
      onPointerUp={event => { if (event.pointerType === 'touch' || event.pointerType === 'pen') setOpen(false); }}>
      {children}
    </TooltipTrigger>
    <TooltipContent side={side} container={container}>{label}</TooltipContent>
  </Tooltip>;
}
