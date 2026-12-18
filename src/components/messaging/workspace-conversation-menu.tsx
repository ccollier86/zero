'use client';
/** The inbox preview only reads the admitted summary. Never select the chat or advance its read cursor. */
import { useState } from 'react';
// Zero has no ellipsis glyph. Use the same fallback as the individual message menu.
import { Ellipsis } from 'lucide-react';
import { Bell } from '../animate-ui/icons/bell';
import { MessageCircle } from '../animate-ui/icons/message-circle';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { useNotificationFeedbackMaybe } from '../../frontend/client/notification-feedback-provider';
import { MUTE_LIMIT } from '../../frontend/client/notification-sound-policy';
import type { MessagingConversationSummary } from '../../messaging/presentation';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import { MessagingTooltip } from './messaging-tooltip';
import { useChatPopover } from './use-chat-popover';

/** Both entry points use the alert provider of the current account. */
export function WorkspaceMute({ controller, conversationId, person, inbox = false }: {
  controller: MessagingWorkspaceController; conversationId: string; person?: { id: string; name: string }; inbox?: boolean;
}) {
  const sounds = useNotificationFeedbackMaybe();
  const capabilities = controller.getSnapshot().capabilities;
  if (!sounds?.enabled || !capabilities?.notifications || capabilities.portal) return null;
  const key = person ? 'mutedPeople' : 'mutedConversations';
  const id = person?.id ?? conversationId, label = person ? 'Mute ' + person.name + ' across chats' : 'Mute conversation';
  const list = sounds.settings[key] ?? [], checked = list.includes(id);
  const full = !checked && list.length >= MUTE_LIMIT;
  return <label className="zero-inbox-mute">
    {!person && <Bell aria-hidden="true" />}
    {person ? <span>Mute<small>Across chats</small></span> : <span>{label}</span>}
    <Switch aria-label={label} checked={checked} disabled={!sounds.ready || full}
      onCheckedChange={value => {
        const state = controller.getSnapshot();
        if (!controller.current() || !(inbox ? state.conversations.some(row => row.id === conversationId)
          : state.conversation?.id === conversationId && (!person || state.conversation.participants.some(row => row.id === id)))) return;
        sounds.update({ [key]: value ? [...list, id] : list.filter(value => value !== id) });
      }} />
    {full && <small>Mute limit reached</small>}
  </label>;
}

export function WorkspaceConversationMenu({ controller, row, connected, onOpen }: {
  controller: MessagingWorkspaceController; row: MessagingConversationSummary; connected: boolean; onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const placement = useChatPopover();
  const label = 'Preview and options';
  return <Popover open={open} onOpenChange={setOpen}>
    <MessagingTooltip label="Preview and options" disabled={open}>
      <PopoverTrigger asChild><Button type="button" size="icon-xs" variant="ghost" className="zero-inbox-options"
        aria-label={label} aria-description={row.participant.label}><Ellipsis aria-hidden="true" /></Button></PopoverTrigger>
    </MessagingTooltip>
    <PopoverContent {...placement} align="end" className="zero-inbox-preview" aria-label="Conversation preview">
      <h3 dir="auto">{row.participant.label}</h3>
      <p dir="auto">{row.preview}</p>
      {connected && <WorkspaceMute controller={controller} conversationId={row.id} inbox />}
      <Button type="button" variant="secondary" onClick={() => { setOpen(false); onOpen(); }}>
        <MessageCircle aria-hidden="true" />Open conversation
      </Button>
    </PopoverContent>
  </Popover>;
}
