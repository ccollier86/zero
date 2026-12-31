'use client';

import { useUserTimeZone } from '../../frontend/client/user-time-zone';
/** Message content, optional timeline details, attachments and delivery evidence. */

import * as React from 'react';
import { CheckCheck } from '../animate-ui/icons/check-check';
import { CircleAlert } from '../animate-ui/icons/circle-alert';
import { File } from '../animate-ui/icons/file';
import { Check } from '../animate-ui/icons/check';
import { Clock } from '../animate-ui/icons/clock';
import { Loader } from '../animate-ui/icons/loader';
import { MessagingAvatar } from './messaging-avatar';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { useMessageHold } from './use-message-hold';
import { useChatPopover } from './use-chat-popover';
import { utcTimestamp, type WorkspaceTimelineEntry } from './workspace-timeline';
import { cn } from '../../lib/utils';
import type { MessagingMention } from '../../messaging/contracts';
import { MAX_MESSAGING_MENTIONS, validMentionRange } from '../../messaging/mention-boundaries';
import type { MessageDeliveryState, MessagingAttachment, MessagingAttachmentDisplay, MessagingMessageDisplay, NativeMessagingAttachmentDisplay } from '../../messaging/presentation';
import './messaging.css';
import './composer-mentions.css';

const DELIVERY_LABELS: Record<MessageDeliveryState, string> = { queued: 'Queued', sending: 'Sending', accepted: 'Saved by server', delivered: 'Delivered', read: 'Read', failed: 'Failed', unknown: 'Delivery not confirmed' };
export interface MessageDeliveryIndicatorProps { state: MessageDeliveryState; readByYou?: boolean }
/** Describe only the delivery state supplied by the caller. */
export function MessageDeliveryIndicator({ state, readByYou }: MessageDeliveryIndicatorProps) {
  const Icon = state === 'read' || state === 'delivered' ? CheckCheck : state === 'accepted' ? Check : state === 'sending' ? Loader : state === 'failed' || state === 'unknown' ? CircleAlert : Clock;
  return <span data-slot="message-delivery" data-state={state} className="zero-messaging-delivery"><Icon aria-hidden="true" className="size-3" /><span>{state === 'read' && readByYou ? 'Read by you' : DELIVERY_LABELS[state]}</span></span>;
}
interface MessageBubbleDisplayProps<Attachment extends MessagingAttachmentDisplay> {
  message: MessagingMessageDisplay<Attachment>; own?: boolean; onAttachment?: (attachment: Attachment) => void;
  /** Server-confirmed UTF-16 ranges. Unstructured @text is always plain text. */
  mentions?: readonly MessagingMention[];
  onReaction?: (emoji: string) => void;
  /** Composable native actions; the controller owns permissions and mutation receipts. */
  actions?: React.ReactNode;
  /** Extra server-backed information mounted only while the time panel is open. */
  detailsContent?: React.ReactNode;
  /** Optional controls on an incoming author's avatar. */
  avatarActions?: React.ReactNode;
  /** A custom preview may return null to retain the default file download control. */
  renderAttachment?: (file: Attachment) => React.ReactNode;
  /** Managed presentation with a local time and accessible sent details. */
  timeline?: WorkspaceTimelineEntry;
  /** Native visible ordinal, used only for bounded viewport observation. */
  sequence?: number;
  /** Defaults to stable UTC HH:mm for identical server/browser hydration. */
  formatTime?: (timestamp: number) => React.ReactNode;
  className?: string;
}
/** Existing generic-Storage bubble contract remains source/type compatible. */
export interface MessageBubbleProps extends MessageBubbleDisplayProps<MessagingAttachment> {}
/** Native private attachments use the conversation facade, not generic Storage coordinates. */
export interface NativeMessageBubbleProps extends MessageBubbleDisplayProps<NativeMessagingAttachmentDisplay> {
  /** Show the same server-confirmed receipt on the recipient's copy of a required direct message. */
  incomingReceipt?: boolean;
}
export function MessageBubble(props: MessageBubbleProps) { return <MessageBubbleDisplay {...props} />; }
export function NativeMessageBubble(props: NativeMessageBubbleProps) { return <MessageBubbleDisplay {...props} />; }
/** Preserve one observable article per message even when adjacent authors are grouped. */
function MessageBubbleDisplay<Attachment extends MessagingAttachmentDisplay>({ message, mentions, own = false, incomingReceipt, onAttachment, renderAttachment, onReaction, actions, avatarActions, detailsContent, timeline, sequence, formatTime, className }: MessageBubbleDisplayProps<Attachment> & { incomingReceipt?: boolean }) {
  const placement = useChatPopover();
  const timeZone = useUserTimeZone();
  const date = new Date(message.createdAt), validDate = Number.isFinite(date.getTime());
  const [details, setDetails] = React.useState(false);
  const hold = useMessageHold(() => setDetails(true), !!timeline && validDate);
  const delivery = (own || incomingReceipt) && message.delivery && <MessageDeliveryIndicator state={message.delivery} readByYou={!own} />;
  const author = <span>{own ? 'You' : message.author.label}{message.author.kind === 'assistant' && <span className="zero-messaging-assistant-tag">AI</span>}</span>;
  const displayTime = timeline ?? (validDate && timeZone === 'UTC' ? utcTimestamp(date) : undefined);
  const timestamp = validDate && <time dateTime={date.toISOString()} title={displayTime?.sent ?? date.toLocaleString(undefined, { timeZone, dateStyle: 'full', timeStyle: 'long' })}>
    {formatTime ? formatTime(message.createdAt) : displayTime?.time ?? date.toLocaleTimeString(undefined, { timeZone, timeStyle: 'short' })}
  </time>;
  return <article data-slot="message-bubble" data-message-id={message.id} data-message-sequence={sequence} data-own={own || undefined} className={cn('zero-messaging-message', className)} aria-label={`Message from ${message.author.label}`}>
    {!own && !timeline?.continuation && <MessagingAvatar participant={message.author} actions={avatarActions} className="zero-messaging-message-avatar" />}
    <div className="zero-messaging-message-content">
      {(!timeline || (!own && !timeline.continuation)) && <div className="zero-messaging-message-meta">{author}{!timeline && timestamp}</div>}
      {message.text && <div className="zero-messaging-message-text" dir="auto" {...hold}>{mentionText(message.text, mentions)}</div>}
      {!!message.attachments?.length && <div className="zero-messaging-message-files">{message.attachments.map(file =>
        <React.Fragment key={file.id}>{renderAttachment?.(file) ?? (
          <button type="button" className="zero-messaging-message-file" disabled={!onAttachment} onClick={() => onAttachment?.(file)}>
            <File aria-hidden="true" className="size-5" /><span><b>{file.name}</b>
              <small>{file.sizeBytes < 1024 ? `${file.sizeBytes} B` : `${Math.round(file.sizeBytes / 1024)} KB`}</small>
            </span>
          </button>
        )}</React.Fragment>)}</div>}
      {!!message.reactions?.length && <div className="zero-messaging-reactions" aria-label="Reactions">{message.reactions.map(reaction => <button type="button" key={reaction.emoji} disabled={!onReaction} aria-pressed={!!reaction.selected} aria-label={`${reaction.emoji}, ${reaction.count} reaction${reaction.count === 1 ? '' : 's'}`} onClick={() => onReaction?.(reaction.emoji)}>{reaction.emoji} <span>{reaction.count}</span></button>)}</div>}
      <div className="zero-messaging-message-foot">
        {timeline && validDate && <Popover open={details} onOpenChange={setDetails}>
          <PopoverTrigger asChild><button type="button" className="zero-messaging-time" aria-label={`Message info, sent ${timeline.sent}`}>{timestamp}</button></PopoverTrigger>
          <PopoverContent {...placement} align={own ? 'end' : 'start'} aria-label="Message info" className="zero-messaging-info">
            <strong>{author}</strong>
            <div>Sent <time dateTime={date.toISOString()}>{timeline.sent}</time></div>
            {details && detailsContent}
            {delivery}
          </PopoverContent>
        </Popover>}
        {message.edited && <span>Edited</span>}{delivery}{actions}
      </div>
    </div>
  </article>;
}

/** Preserve every original character and copy/paste behavior, including emoji before a name. */
function mentionText(text: string, mentions?: readonly MessagingMention[]) {
  if (!mentions?.length || mentions.length > MAX_MESSAGING_MENTIONS) return text;
  const fragments: React.ReactNode[] = [];
  let end = 0;
  for (const m of mentions) {
    if (!validMentionRange(text, m, end)) return text;
    fragments.push(text.slice(end, m.start));
    end = m.start + m.length;
    fragments.push(<span key={m.start} className="zero-messaging-mention">{text.slice(m.start, end)}</span>);
  }
  fragments.push(text.slice(end));
  return fragments;
}
