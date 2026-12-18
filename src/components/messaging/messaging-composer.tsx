'use client';
/** Compose text and attachments while preserving the host's send and typing policies. */

import * as React from 'react';
// No microphone glyph is available in the Zero catalog.
import { Mic } from 'lucide-react';
import { ComposerAttachments } from './composer-attachments';
import { MessagingTooltip } from './messaging-tooltip';
import { useComposerMentions } from './composer-mentions';
import type { MessagingMention } from '../../messaging/contracts';
import type { MessagingParticipant } from '../../messaging/presentation';
import { Send } from '../animate-ui/icons/send';
import { Clock } from '../animate-ui/icons/clock';
import { X } from '../animate-ui/icons/x';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { cn } from '../../lib/utils';
import './messaging.css';

export interface MessagingComposerFile { id: string; name: string; state: 'uploading' | 'ready' | 'failed'; progress?: number }
export interface MessagingComposerProps {
  value: string; onChange: (value: string, mentions?: readonly MessagingMention[]) => void; onSubmit: () => void;
  /** Caller-admitted people in this conversation, and the explicit choices bound to the controlled value. */
  mentionTargets?: readonly MessagingParticipant[];
  mentions?: readonly MessagingMention[];
  /** Keep a draft editable while the user resolves an unavailable selection. */
  submitDisabled?: boolean;
  disabled?: boolean; sending?: boolean; placeholder?: string; className?: string;
  maxLength?: number;
  files?: readonly MessagingComposerFile[]; onAttach?: (files: readonly File[]) => void; onRemoveFile?: (id: string) => void;
  /** Start local recording only after the user activates the microphone or menu item. */
  onRecord?: () => void;
  onTyping?: (text: string) => void; onStopTyping?: () => void;
  onCompositionStart?: () => void; onCompositionEnd?: (text: string) => void;
}
/** Controlled composer. Upload/acceptance is supplied by the real service owner, never faked by a timer. */
export function MessagingComposer(props: MessagingComposerProps) {
  const { value, onSubmit, disabled, sending, placeholder = 'Message…', maxLength, files = [], onAttach, onRemoveFile, onRecord, onTyping, onStopTyping, onCompositionStart, onCompositionEnd, className } = props;
  const picker = useComposerMentions(props);
  const composing = React.useRef(false);
  React.useEffect(() => { if (disabled || sending) onStopTyping?.(); }, [disabled, sending, onStopTyping]);
  const blocked = disabled || sending || props.submitDisabled || files.some(file => file.state !== 'ready') || !value.trim() && !files.length;
  const submit = () => { if (!blocked) { onStopTyping?.(); onSubmit(); } };
  /** A tap on Send should not move an existing caret. Keyboard navigation still focuses the button normally. */
  const preserveCaret = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.button === 0 && event.currentTarget.form?.querySelector('textarea:focus')) event.preventDefault();
  };
  return <form data-slot="messaging-composer" className={cn('zero-messaging-composer', className)} onSubmit={event => { event.preventDefault(); submit(); }}>
    {/* Disabling a focused field dismisses the keyboard. Keep the controlled draft locked until acknowledgment. */}
    {picker.wrap(<Textarea {...picker.fieldProps} aria-label="Message" enterKeyHint="send" placeholder={placeholder} maxLength={maxLength} value={value} disabled={disabled} rows={3}
      aria-readonly={sending || undefined} aria-busy={sending || undefined}
      onBeforeInput={event => { if (sending) event.preventDefault(); }}
      onChange={event => { if (!sending) picker.edit(event.currentTarget, composing.current); }}
      onSelect={event => { if (!sending && !composing.current) picker.select(event.currentTarget); }}
      onBlur={() => { picker.dismiss(); onStopTyping?.(); }}
      onCompositionStart={() => { if (!sending) { composing.current = true; picker.dismiss(); onCompositionStart?.(); } }}
      onCompositionEnd={event => { composing.current = false; if (!sending) { picker.select(event.currentTarget); onTyping?.(event.currentTarget.value); onCompositionEnd?.(event.currentTarget.value); } }}
      onKeyDown={event => {
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current) return;
        if (picker.keyDown(event)) return;
        if (event.key === 'Enter') { event.preventDefault(); submit(); }
      }} />)}
    {!!files.length && <ul className="zero-messaging-composer-files" aria-label="Attachments">{files.map(file => <li key={file.id}>
      <span>{file.name}</span><small>{file.state === 'ready' ? 'Ready' : file.state === 'failed' ? 'Upload failed' : file.progress !== undefined && Number.isFinite(file.progress) ? `${Math.round(Math.min(100, Math.max(0, file.progress)))}%` : 'Uploading…'}</small>
      {onRemoveFile && <MessagingTooltip label="Remove attachment" disabled={disabled || sending}>
        <Button type="button" size="icon-xs" variant="ghost" disabled={disabled || sending} aria-label={`Remove ${file.name}`} onClick={() => onRemoveFile(file.id)}><X className="size-3" /></Button>
      </MessagingTooltip>}
    </li>)}</ul>}
    <div className="zero-messaging-composer-controls">
      {onAttach && <ComposerAttachments onAttach={onAttach} disabled={!!disabled || !!sending} onRecord={onRecord} />}
      <span className="zero-messaging-composer-hint">Shift + Enter for a new line</span>
      {onRecord && !disabled && !sending && !value && !files.length
        ? <MessagingTooltip label="Record voice message">
          <Button type="button" variant="ghost" className="zero-messaging-mic" aria-label="Record voice message" onClick={onRecord}><Mic aria-hidden="true" /></Button>
        </MessagingTooltip>
        : <MessagingTooltip label="Send message" disabled={!!blocked}>
          <Button type="submit" size="sm" variant="ghost" disabled={!!blocked} onMouseDown={preserveCaret} aria-label={sending ? 'Sending message' : 'Send message'} aria-busy={sending || undefined}>
            {sending ? <Clock className="size-3.5" /> : <Send className="size-3.5" />}{sending ? 'Sending…' : 'Send'}
          </Button>
        </MessagingTooltip>}
    </div>
  </form>;
}
