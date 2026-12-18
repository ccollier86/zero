'use client';
/** Let the sender listen to a local recording before it enters the existing private upload flow. */
import { useLayoutEffect, useRef, useState } from 'react';
import { Check } from '../animate-ui/icons/check';
import { Trash } from '../animate-ui/icons/trash';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import { MessagingComposer, type MessagingComposerProps } from './messaging-composer';
import { useVoiceRecording, VOICE_MAX_SECONDS } from './use-voice-recording';
import { VoicePlayer } from './voice-player';
import { formatMediaTime } from '../blog/blog-media-controller';
import './voice-composer.css';

interface Props {
  composer: MessagingComposerProps;
  active: boolean;
  maxBytes: number;
  stage: (file: File) => boolean;
}

/** Keep the meter independent of changes to the controlled text or file list. */
function RecordingMeter({ levels, elapsed }: { levels: readonly number[]; elapsed: number }) {
  return <div className="zero-messaging-capture">
    <div className="zero-messaging-meter" aria-hidden="true">
      {Array.from({ length: 40 }, (_, index) => {
        const level = levels[levels.length - 40 + index];
        return <i key={index} style={{ height: (level === undefined ? 2 : 3 + level * 27) + 'px', opacity: level === undefined ? .3 : 1 }} />;
      })}
    </div>
    <span role="timer" aria-label="Recorded time">{formatMediaTime(elapsed)}</span>
  </div>;
}

/** Each instance belongs to one keyed conversation and visibility lane. Only Attach stages bytes. */
export function VoiceComposer({ composer, active, maxBytes, stage }: Props) {
  const [draft, setDraft] = useState<File | null>(null);
  const enabled = active && !!composer.onAttach && !composer.disabled && !composer.sending && maxBytes > 0 && (composer.files?.length ?? 0) < 10;
  const voice = useVoiceRecording({ enabled, maxBytes, onRecorded: setDraft });
  const busy = voice.phase !== 'idle';
  const panel = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLElement | null>(null);
  const fromMenu = useRef(false);
  useLayoutEffect(() => { if (!enabled) setDraft(null); }, [enabled]);
  useLayoutEffect(() => {
    const node = panel.current;
    if (node) {
      const entering = !host.current;
      host.current = node.parentElement;
      // Keep Escape available during permission and encoder waits. Never focus Attach automatically.
      if (entering || node.contains(document.activeElement) || document.activeElement === document.body) {
        const target = draft ? '.zero-voice-play' : '.zero-messaging-stop:enabled';
        (node.querySelector<HTMLButtonElement>(target) ?? node).focus({ preventScroll: true });
      }
    } else if (host.current) {
      // Return to the originating button without reopening the software keyboard or leaving this composer.
      if (enabled && document.activeElement === document.body && !document.hidden) {
        const mic = !fromMenu.current && host.current.querySelector<HTMLButtonElement>('.zero-messaging-mic');
        (mic || host.current.querySelector<HTMLButtonElement>('.zero-messaging-add'))?.focus({ preventScroll: true });
      }
      host.current = null;
    }
  }, [draft, voice.phase, enabled]);

  /** Stop publishing typing before requesting permission. Never send or upload on microphone activation. */
  function start() {
    fromMenu.current = !!document.activeElement?.closest('[data-source=voice]');
    composer.onStopTyping?.();
    voice.start();
  }
  /** Release capture or local playback without touching the text and previously staged attachments. */
  function discard() {
    voice.discard();
    setDraft(null);
  }

  if (!enabled || !busy && !draft) return <>
    {voice.error && <p className="zero-messaging-workspace-notice" role="alert">{voice.error}</p>}
    <MessagingComposer {...composer} onRecord={enabled && voice.available ? start : undefined} />
  </>;
  return <div className="zero-messaging-voice-draft" ref={panel} tabIndex={-1} role="group" aria-label="Voice message"
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); discard(); } }}>
    <div className="zero-messaging-voice-caption" role="status">
      {draft ? 'Review before attaching' : voice.phase === 'recording' ? `Recording · ${VOICE_MAX_SECONDS / 60} min limit`
        : voice.phase === 'requesting' ? 'Waiting for microphone access…' : 'Finishing recording…'}
    </div>
    <div className="zero-messaging-voice-row">
      <MessagingTooltip label="Delete recording">
        <Button type="button" size="icon" variant="ghost" aria-label="Delete recording" onClick={discard}><Trash aria-hidden="true" /></Button>
      </MessagingTooltip>
      {draft ? <>
        <VoicePlayer source={draft} name="Voice preview" />
        <MessagingTooltip label="Attach voice message">
          <Button type="button" size="icon" aria-label="Attach voice message" onClick={() => { if (stage(draft)) setDraft(null); }}>
            <Check aria-hidden="true" />
          </Button>
        </MessagingTooltip>
      </> : <>
        <RecordingMeter levels={voice.levels} elapsed={voice.elapsed} />
        <MessagingTooltip label="Stop recording" disabled={voice.phase !== 'recording'}>
          <Button type="button" size="icon" aria-label="Stop recording" className="zero-messaging-stop"
            disabled={voice.phase !== 'recording'} onClick={voice.stop}><span aria-hidden="true" /></Button>
        </MessagingTooltip>
      </>}
    </div>
  </div>;
}
