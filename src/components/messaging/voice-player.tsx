'use client';
/** Play an authorized voice note or a local draft using only this player's temporary media resources. */
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Download } from '../animate-ui/icons/download';
import { X } from '../animate-ui/icons/x';
import { Button } from '../ui/button';
import { MessagingTooltip } from './messaging-tooltip';
import { BlogMediaContext, useMediaController } from '../blog/blog-media-controller';
import { AudioPlayerPlayButton, AudioPlayerProgress, AudioPlayerTimeDisplay, AudioPlayerWaveform } from '../blog/blog-media-controls';
import './voice-player.css';

interface VoicePlayerProps {
  source: File | ((signal: AbortSignal) => Promise<Blob>);
  name: string;
  onDownload?: () => void;
}

const BARS = 36;
const EMPTY_WAVE: readonly number[] = [];
type Phase = 'ready' | 'loading' | 'blocked' | 'failed';

/** Sample only the audible stream. A fixed window avoids decoding an entire untrusted file into memory. */
function observeWave(audio: HTMLAudioElement, peaks: number[], draw: (values: number[]) => void) {
  const media = audio as HTMLAudioElement & { captureStream?: () => MediaStream };
  if (!media.captureStream || typeof AudioContext === 'undefined') return;
  let stream: MediaStream | undefined, context: AudioContext | undefined;
  /** Stop only the optional analysis branch, leaving native playback independent. */
  function close() {
    stream?.getTracks().forEach(track => track.stop());
    void context?.close().catch(() => {});
  }
  try {
    stream = media.captureStream();
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 16_384;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize), rate = context.sampleRate;
    let start = audio.currentTime;
    /** Exclude samples left in the analyser from before a seek. */
    function reposition() { start = audio.currentTime; }
    /** Bin recently heard samples into the timeline on native media events, including after seeking. */
    function sample() {
      const duration = audio.duration;
      if (!Number.isFinite(duration) || duration <= 0 || audio.seeking || audio.paused || context?.state !== 'running') return;
      analyser.getByteTimeDomainData(samples);
      const end = audio.currentTime * rate, width = duration * rate / BARS;
      const first = Math.max(0, Math.ceil(samples.length + start * rate - end));
      for (let i = first; i < samples.length; i++) {
        const index = Math.floor((end - samples.length + i) / width);
        if (index >= 0 && index < BARS) peaks[index] = Math.max(peaks[index]!, Math.abs(samples[i]! - 128));
      }
      draw(peaks.map(peak => Math.max(.09, Math.sqrt(peak / 128) * .92)));
    }
    audio.addEventListener('seeked', reposition);
    audio.addEventListener('timeupdate', sample);
    return () => {
      audio.removeEventListener('seeked', reposition);
      audio.removeEventListener('timeupdate', sample);
      close();
    };
  } catch {
    // Capture is optional. Keep the ordinary seek bar on unsupported browsers.
    close();
  }
}

/** Bind private bytes to a keyed file and scope. The blog URL wrapper excludes temporary blob URLs. */
function useVoiceNote(source: VoicePlayerProps['source'], name: string) {
  const audio = useRef<HTMLAudioElement>(null);
  const beforePlay = useRef<(event: MouseEvent<HTMLButtonElement>) => void>(undefined);
  const [phase, setPhase] = useState<Phase>('ready');
  const [wave, setWave] = useState(EMPTY_WAVE);
  const media = useMediaController('audio', {
    /** Some browsers require another gesture after a private read outlasts the first tap. */
    onError() {
      if (audio.current?.hasAttribute('src') && !audio.current.error) setPhase('blocked');
    },
  }, wave);
  const latest = useRef({ source, media });
  const attach = media.attach;
  /** Share the same audio element with Zero's media controls and the temporary URL owner. */
  const bind = useCallback((node: HTMLAudioElement | null) => {
    audio.current = node;
    attach(node);
  }, [attach]);
  const local = typeof source === 'function' ? undefined : source;
  useLayoutEffect(() => { latest.current = { source, media }; }, [source, media]);
  useLayoutEffect(() => {
    const element = audio.current!, root = element.parentElement!;
    const peaks = new Array<number>(BARS).fill(0);
    let url: string | undefined, request: AbortController | undefined;
    let observer: ResizeObserver | undefined, stopWave: (() => void) | undefined;

    /** Retire pending reads and temporary bytes before leaving the current scope or reporting failure. */
    function release() {
      request?.abort(); request = undefined;
      observer?.disconnect(); observer = undefined;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      stopWave?.(); stopWave = undefined;
      if (url) {
        element.pause();
        element.removeAttribute('src');
        element.load();
        URL.revokeObjectURL(url);
        url = undefined;
      }
    }
    /** Return the controls to a fresh, unloaded state for a retry or a different file. */
    function reset(next: Phase = 'ready') {
      if (url) latest.current.media.pause();
      release();
      peaks.fill(0);
      setWave(EMPTY_WAVE); setPhase(next);
    }
    /** A local draft can pause. A private note must obtain a fresh read before playing again. */
    function hide() {
      if (local) latest.current.media.pause();
      else reset();
    }
    /** Ignore visibility events on return so playback remains an explicit action. */
    function visibility() { if (document.hidden) hide(); }
    /** Watch only active players, including mobile panes hidden without being unmounted. */
    function watch() {
      document.addEventListener('visibilitychange', visibility);
      window.addEventListener('pagehide', hide);
      if (typeof ResizeObserver === 'undefined') return;
      observer = new ResizeObserver(() => {
        if (!root.getClientRects().length) hide();
      });
      observer.observe(root);
    }
    /** Start analysis only after genuine playback, and release it on interruptions or completion. */
    function playback() {
      if (!url) return;
      if (element.paused || element.ended) {
        stopWave?.(); stopWave = undefined;
      } else {
        stopWave ??= observeWave(element, peaks, setWave);
      }
    }
    /** Offer a clean retry for unsupported media and failed reads without exposing transport details. */
    function fail() { if (url && element.error) reset('failed'); }
    /** Intercept only the first click to authorize playback, or a second tap to cancel a pending read. */
    async function load(event: MouseEvent<HTMLButtonElement>) {
      setPhase('ready');
      if (url) return;
      event.preventDefault();
      if (request) return reset();
      const controller = new AbortController();
      request = controller;
      setPhase('loading');
      watch();
      try {
        const current = latest.current.source;
        const blob = typeof current === 'function' ? await current(controller.signal) : current;
        if (controller.signal.aborted) return;
        if (document.hidden || !root.getClientRects().length) return reset();
        element.src = url = URL.createObjectURL(blob);
        request = undefined;
        setPhase('ready');
        void latest.current.media.play();
      } catch {
        if (!controller.signal.aborted) reset('failed');
      }
    }
    beforePlay.current = load;
    reset();
    const playEvents = ['playing', 'pause', 'ended'];
    playEvents.forEach(event => element.addEventListener(event, playback));
    element.addEventListener('error', fail);
    if (local) {
      try { watch(); element.src = url = URL.createObjectURL(local); }
      catch { reset('failed'); }
    }
    return () => {
      beforePlay.current = undefined;
      playEvents.forEach(event => element.removeEventListener(event, playback));
      element.removeEventListener('error', fail);
      release();
    };
  }, [local, name]);

  return { bind, phase, media, beforePlay };
}

/** Present one compact keyboard-seekable note with an optional separately authorized download action. */
export function VoicePlayer({ source, name, onDownload }: VoicePlayerProps) {
  const { bind, phase, media, beforePlay } = useVoiceNote(source, name);
  const { playing, duration, time } = media;
  const loading = phase === 'loading';
  const label = loading ? 'Cancel loading voice note' : playing ? 'Pause voice note' : 'Play voice note';
  const hint = loading ? 'Loading…' : phase === 'failed' ? 'Can’t play' : phase === 'blocked' ? 'Tap play' : '';
  const fraction = duration ? Math.min(1, time / duration) : 0;
  const clock = duration > 0 && duration < 1 ? '<1s' : duration || playing || time
    ? <AudioPlayerTimeDisplay format={duration ? 'both' : 'elapsed'} aria-live="off" /> : 'Voice note';
  return <BlogMediaContext.Provider value={media}>
    <div className="zero-voice" role="group" aria-label={`Voice note, ${name}`}>
      <audio hidden ref={bind} preload="metadata" />
      <MessagingTooltip label={label}>
        <AudioPlayerPlayButton variant="default" size="icon" animateIcon={false} className="zero-voice-play"
          aria-label={label} onClick={event => beforePlay.current?.(event)}>
          {loading ? <X aria-hidden="true" /> : undefined}
        </AudioPlayerPlayButton>
      </MessagingTooltip>
      <div className="zero-voice-body" dir="ltr" style={{ '--voice-progress': `${fraction * 100}%` } as CSSProperties}>
        <div className="zero-voice-track" aria-hidden="true"><AudioPlayerWaveform interactive={false} /></div>
        <AudioPlayerProgress aria-label="Seek voice note" step="0.1" />
        <span className="zero-voice-time"><span role="status">{hint}</span>{!hint && clock}</span>
      </div>
      {onDownload && <MessagingTooltip label="Download voice note">
        <Button type="button" variant="ghost" size="icon-sm" animateIcon={false}
          className="zero-voice-download" aria-label="Download voice note" onClick={onDownload}>
          <Download aria-hidden="true" size={17} />
        </Button>
      </MessagingTooltip>}
    </div>
  </BlogMediaContext.Provider>;
}
