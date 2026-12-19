'use client';
/** Choose a source in the popover and leave upload admission to the composer owner. */

import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Images, Video } from 'lucide-react';
import { Camera } from '../animate-ui/icons/camera';
import { Mic } from '../animate-ui/icons/mic';
import { MESSAGING_ATTACHMENT_MIMES } from '../../messaging/attachment-contracts';
import { Paperclip } from '../animate-ui/icons/paperclip';
import { Plus } from '../animate-ui/icons/plus';
import { Popover, PopoverContent, PopoverTrigger, PopoverViewport } from '../popover';
import { Button } from '../ui/button';
import { useChatPopover } from './use-chat-popover';
import { MessagingTooltip } from './messaging-tooltip';
import './composer-attachments.css';

const photos = MESSAGING_ATTACHMENT_MIMES.filter(type => type.startsWith('image/'));
const videos = MESSAGING_ATTACHMENT_MIMES.filter(type => type.startsWith('video/'));
const library = [...photos, ...videos];

interface ComposerAttachmentsProps {
  onAttach: (files: readonly File[]) => void;
  disabled: boolean;
  onRecord?: () => void;
}

/** Keep an ordinary focusable button for each action, including on touch devices. */
function Choice({ source, icon, children, onClick }: {
  source: 'library' | 'photo' | 'video' | 'files' | 'voice';
  icon: ReactNode; children: string; onClick: () => void;
}) {
  return <Button type="button" variant="ghost" animateIcon={false} className="zero-messaging-attachment-choice"
    data-source={source} onClick={onClick}>
    <span aria-hidden="true" className="zero-messaging-attachment-icon">{icon}</span>
    {children}
  </Button>;
}

/** Inputs live outside the transient panel so a native picker can finish after dismissal. */
export function ComposerAttachments({ onAttach, disabled, onRecord }: ComposerAttachmentsProps) {
  const files = useRef<HTMLInputElement>(null), media = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null), video = useRef<HTMLInputElement>(null);
  const [capture, setCapture] = useState(false), [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const contentProps = useChatPopover();
  useEffect(() => { setCapture(!!files.current && 'capture' in files.current); }, []);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  /** Native pickers require a synchronous click within the activating user gesture. */
  function choose(input: HTMLInputElement | null) {
    if (disabled || !input) return;
    input.click();
    setOpen(false);
  }

  /** Browsers can ignore accept hints. Reject an incompatible media batch as a whole. */
  function picked(event: ChangeEvent<HTMLInputElement>, allowed?: readonly string[]) {
    const input = event.currentTarget, selected = [...(input.files ?? [])];
    input.value = '';
    if (disabled || !selected.length) return;
    if (allowed && selected.some(file => !allowed.includes(file.type))) {
      setError('Unsupported media format. Choose a different photo or video.');
      setOpen(true);
      return;
    }
    onAttach(selected);
  }

  return <>
    <input ref={files} type="file" hidden multiple disabled={disabled} onChange={picked} />
    <input ref={media} type="file" hidden multiple accept={library.join(',')} disabled={disabled} onChange={event => picked(event, library)} />
    {/* Native camera pickers use media-family hints. Admit only exact supported types on return. */}
    {capture && <>
      <input ref={photo} type="file" hidden capture="environment" accept="image/*" disabled={disabled} onChange={event => picked(event, photos)} />
      <input ref={video} type="file" hidden capture="environment" accept="video/*" disabled={disabled} onChange={event => picked(event, videos)} />
    </>}
    <Popover open={open && !disabled} onOpenChange={next => { setError(''); setOpen(next && !disabled); }}>
      <MessagingTooltip label="Attach files" disabled={open || disabled}>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon" animateIcon={false}
            disabled={disabled} className="zero-messaging-add" aria-label="Attach files">
            <Plus aria-hidden="true" className="size-5" />
          </Button>
        </PopoverTrigger>
      </MessagingTooltip>
      <PopoverContent {...contentProps} side="top" align="start"
        className="zero-messaging-attachments" aria-label="Attachments">
        <PopoverViewport className="zero-messaging-attachment-list">
          {error && <p role="alert">{error}</p>}
          <Choice source="library" icon={<Images />} onClick={() => choose(media.current)}>Photos and videos</Choice>
          {capture && <>
            <Choice source="photo" icon={<Camera aria-hidden="true" />} onClick={() => choose(photo.current)}>Take photo</Choice>
            <Choice source="video" icon={<Video />} onClick={() => choose(video.current)}>Record video</Choice>
          </>}
          <Choice source="files" icon={<Paperclip />} onClick={() => choose(files.current)}>Choose files</Choice>
          {onRecord && <Choice source="voice" icon={<Mic aria-hidden="true" />} onClick={() => {
            if (!files.current || files.current.disabled) return;
            setOpen(false);
            onRecord();
          }}>Record voice message</Choice>}
        </PopoverViewport>
      </PopoverContent>
    </Popover>
  </>;
}
