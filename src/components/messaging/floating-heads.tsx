'use client';
/** Round shortcuts for admitted chats. Only explicit activation opens a transcript. */
import { useLayoutEffect, useRef, useState } from 'react';
import type { MessagingInboxHead } from '../../messaging/contracts';
import type { MessagingParticipant } from '../../messaging/presentation';
import { X } from '../animate-ui/icons/x';
import { MessageCircle } from '../animate-ui/icons/message-circle';
import { Button } from '../ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../tooltip';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '../popover';
import { MessagingAvatar } from './messaging-avatar';
import { MessagingPrivateAvatar } from './messaging-private-avatar';
import { useMessagingPresence } from './use-messaging-presence';
import { useMessageHold } from './use-message-hold';
import { MessagingTooltip } from './messaging-tooltip';

interface Actions {
  restore: (id: string) => void;
  remove: (id: string) => void;
}

/** Render only current Guardian identity fields. Group IDs are never looked up as people. */
function HeadAvatar({ head }: { head: MessagingInboxHead }) {
  const { presenceFor } = useMessagingPresence();
  const peer = head.peer;
  const participant: MessagingParticipant = {
    id: peer?.id ?? head.id, label: head.label, avatarShape: 'circle',
    kind: peer ? 'user' : head.kind === 'group' ? 'group' : head.kind === 'assistant' ? 'assistant' : 'external',
    avatar: peer && <MessagingPrivateAvatar userId={peer.id} label={head.label} privateAvatar={peer.privateAvatar} avatarUrl={peer.avatarUrl ?? null} />,
  };
  return <><MessagingAvatar participant={participant} presence={presenceFor(participant)} />
    {head.unread && <span aria-hidden="true" className="zero-head-dot" />}</>;
}

function FloatingHead({ head, restore, remove }: Actions & { head: MessagingInboxHead }) {
  const [menu, setMenu] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hold = useMessageHold(() => setMenu(true));
  const name = head.label + (head.unread ? ', unread' : '');
  return <div className="zero-chat-head">
    <Popover open={menu} onOpenChange={setMenu}>
      <Tooltip><TooltipTrigger asChild><PopoverAnchor asChild>
        <Button ref={trigger} type="button" variant="ghost" size="icon" className="zero-head-photo" aria-label={'Restore ' + name}
          aria-haspopup="dialog" aria-expanded={menu} data-head-id={head.id} {...hold}
          onContextMenu={event => { event.preventDefault(); setMenu(true); }}
          onKeyDown={event => {
            if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
              event.preventDefault(); setMenu(true);
            }
          }}
          onClick={() => restore(head.id)}>
          <HeadAvatar head={head} />
        </Button>
      </PopoverAnchor></TooltipTrigger>
        {!menu && <TooltipContent side="left">{name}</TooltipContent>}
      </Tooltip>
      <PopoverContent onEscapeKeyDown={() => trigger.current?.focus({ preventScroll: true })}
        side="top" align="end" collisionPadding={10} className="zero-floating-options" aria-label={'Options for ' + head.label}>
        <Button type="button" variant="ghost" onClick={() => restore(head.id)}><MessageCircle />Open conversation</Button>
        <Button type="button" variant="ghost" onClick={() => remove(head.id)}><X />Close shortcut</Button>
      </PopoverContent>
    </Popover>
    <MessagingTooltip side="left" label={'Close ' + head.label}>
      <Button type="button" variant="secondary" size="icon-xs" className="zero-head-close"
        aria-label={'Close ' + head.label} onClick={() => remove(head.id)}><X aria-hidden="true" /></Button>
    </MessagingTooltip>
  </div>;
}

/** Measure real available rail space, including shell and safe-area offsets. */
export function FloatingHeads({ heads, restore, remove }: Actions & { heads: readonly MessagingInboxHead[] }) {
  const rail = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState(1);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = rail.current;
    if (!element) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const size = parseFloat(style.width), gap = parseFloat(style.rowGap) || 0;
      if (size > 0) setSlots(Math.max(1, Math.floor((element.clientHeight + gap) / (size + gap))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const visible = heads.length > slots ? slots - 1 : heads.length;
  const hidden = heads.slice(visible);
  return <div className="zero-chat-heads" role="group" aria-label="Minimized conversations" ref={rail}>
    {heads.slice(0, visible).map(head => <FloatingHead key={head.id} head={head} restore={restore} remove={remove} />)}
    {hidden.length > 0 && <Popover open={overflow} onOpenChange={setOverflow}>
      <MessagingTooltip label="More minimized chats" disabled={overflow}>
        <PopoverTrigger asChild>
          <Button type="button" size="icon" variant="secondary" className="zero-head-photo" aria-label={'More minimized chats, ' + hidden.length}>
            +{hidden.length}{hidden.some(head => head.unread) && <span className="zero-head-dot" aria-hidden="true" />}
          </Button>
        </PopoverTrigger>
      </MessagingTooltip>
      <PopoverContent side="top" align="end" collisionPadding={12} aria-label="More minimized chats" className="zero-head-overflow">
        {hidden.map(head => <div key={head.id}>
          <Button type="button" variant="ghost" onClick={() => { setOverflow(false); restore(head.id); }}
            aria-label={'Restore ' + head.label + (head.unread ? ', unread' : '')}>
            <HeadAvatar head={head} /><span dir="auto">{head.label}</span>
          </Button>
          <MessagingTooltip side="left" label={'Close ' + head.label}><Button type="button" variant="ghost" size="icon-sm"
            aria-label={'Close ' + head.label} onClick={() => remove(head.id)}><X /></Button></MessagingTooltip>
        </div>)}
      </PopoverContent>
    </Popover>}
  </div>;
}
