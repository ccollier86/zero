'use client';
/** Capture only a local voice note. The composer owns review, attachment admission and upload. */
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { WorkspaceContinuity } from './workspace-continuity';
import type { MESSAGING_ATTACHMENT_MIMES } from '../../messaging/attachment-contracts';

export const VOICE_MAX_SECONDS = 300;
const FORMATS: ReadonlyMap<string, string> = new Map<(typeof MESSAGING_ATTACHMENT_MIMES)[number], string>([
  ['audio/webm', 'webm'], ['audio/mp4', 'm4a'], ['audio/ogg', 'ogg'],
]);
const INTERRUPTED = 'Recording was interrupted. Please record again.';
const UNSUPPORTED = 'This browser did not produce a supported voice recording.';

interface VoiceState {
  phase: 'idle' | 'requesting' | 'recording' | 'stopping';
  elapsed: number;
  levels: readonly number[];
  error: string | null;
}
const IDLE: VoiceState = { phase: 'idle', elapsed: 0, levels: [], error: null };

/** Probe browser capabilities after hydration, without requesting microphone permission. */
function recordingFormat(): string | undefined {
  try {
    if (!window.isSecureContext || typeof window.navigator.mediaDevices?.getUserMedia !== 'function'
      || typeof window.AudioContext !== 'function' || typeof window.MediaRecorder !== 'function') return;
    return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg']
      .find(type => window.MediaRecorder.isTypeSupported(type));
  } catch { return; }
}

/** Describe recoverable failures without forwarding browser errors, device names or other private details. */
function recordingError(error: unknown): string {
  switch ((error as DOMException | null)?.name) {
    case 'NotAllowedError': case 'SecurityError': return 'Microphone access was blocked. Allow access and try again.';
    case 'NotFoundError': return 'No microphone was found. Connect one and try again.';
    case 'NotReadableError': case 'AbortError': return 'The microphone is unavailable. Check your device and try again.';
    case 'NotSupportedError': return UNSUPPORTED;
    default: return 'Could not record a voice note. Check your microphone and try again.';
  }
}

/** Map the last audio window's RMS from −60 dB to full scale onto a 0–1 meter. */
function microphoneLevel(samples: Float32Array): number {
  let sum = 0;
  for (const value of samples) sum += value * value;
  return Math.max(0, Math.min(1, 1 + Math.log10(sum / samples.length) / 6));
}

/** Each attempt owns its permission request, recorder, meter and bytes until completion or disposal. */
export class VoiceRecordingSession {
  private readonly lifetime = new AbortController();
  private stream?: MediaStream;
  private context?: AudioContext;
  private recorder?: MediaRecorder;
  private timer?: number;
  private meter?: number;
  private state = IDLE;
  private chunks: Blob[] = [];
  private bytes = 0;
  private mime = '';

  /** Keep device access, capture and clocks in the composer's browser window. */
  constructor(private readonly maxBytes: number, private readonly update: (state: VoiceState, file?: File) => void,
    private readonly browser: typeof window = window) {}

  /** Publish a single immutable snapshot per transition or audio sample. */
  private publish(state: VoiceState) {
    this.state = state;
    this.update(state);
  }

  /** Start inside the user's gesture so the audio context can run while permission is requested. */
  async start(mimeType: string) {
    const { signal } = this.lifetime;
    const { browser } = this, { document } = browser;
    if (signal.aborted || this.state.phase !== 'idle') return;
    if (document.hidden) return this.finish(INTERRUPTED);
    this.publish({ ...IDLE, phase: 'requesting' });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.finish(INTERRUPTED); }, { signal });
    browser.addEventListener('pagehide', () => this.finish(INTERRUPTED), { signal });
    this.timer = browser.setTimeout(() => this.finish('Microphone access timed out. Please try again.'), 60_000);
    try {
      const context = this.context = new browser.AudioContext();
      const [stream] = await Promise.all([
        browser.navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
          // getUserMedia cannot be aborted while a permission prompt is pending.
          if (signal.aborted) stream.getTracks().forEach(track => track.stop());
          else this.stream = stream;
          return stream;
        }),
        context.resume(),
      ]);
      if (signal.aborted) return;
      browser.clearTimeout(this.timer);
      const track = stream.getAudioTracks()[0];
      if (document.hidden || !track || track.readyState !== 'live' || track.muted || context.state !== 'running') return this.finish(INTERRUPTED);
      track.addEventListener('ended', () => this.finish(INTERRUPTED), { signal });
      track.addEventListener('mute', () => this.finish(INTERRUPTED), { signal });
      context.addEventListener('statechange', () => {
        if (this.context && context.state !== 'running') this.finish(INTERRUPTED);
      }, { signal });
      const analyser = context.createAnalyser(), samples = new Float32Array(analyser.fftSize);
      context.createMediaStreamSource(stream).connect(analyser);
      const recorder = this.recorder = new browser.MediaRecorder(stream, { mimeType });
      recorder.addEventListener('error', () => this.finish(INTERRUPTED), { signal });
      recorder.addEventListener('pause', () => this.finish(INTERRUPTED), { signal });
      recorder.addEventListener('dataavailable', event => this.append(event.data), { signal });
      recorder.addEventListener('stop', () => this.finalize(), { signal });
      recorder.start(1000);
      const started = browser.performance.now();
      this.publish({ ...IDLE, phase: 'recording' });
      this.timer = browser.setTimeout(() => this.stop(), VOICE_MAX_SECONDS * 1000);
      this.meter = browser.setInterval(() => {
        if (signal.aborted || this.state.phase !== 'recording') return;
        try {
          analyser.getFloatTimeDomainData(samples);
          const elapsed = Math.floor((browser.performance.now() - started) / 1000);
          if (elapsed >= VOICE_MAX_SECONDS) return this.stop();
          const levels = [...this.state.levels.slice(-39), microphoneLevel(samples)];
          this.publish({ ...this.state, levels, elapsed });
        } catch { this.finish(INTERRUPTED); }
      }, 100);
    } catch (error) { this.finish(recordingError(error)); }
  }

  /** Reject oversized or inconsistent encoder output even when it arrives after Stop. */
  private append(chunk: Blob) {
    if (!chunk.size) return;
    if (this.bytes + chunk.size > this.maxBytes) return this.finish('Voice note exceeds the attachment size limit. Try a shorter recording.');
    for (const reported of [chunk.type, this.recorder?.mimeType]) {
      if (!reported) continue;
      const type = reported.split(';')[0]!.trim().toLowerCase();
      if (!FORMATS.has(type) || (this.mime && type !== this.mime)) return this.finish(UNSUPPORTED);
      this.mime = type;
    }
    this.bytes += chunk.size;
    this.chunks.push(chunk);
  }

  /** Only an explicit stop or the duration limit can promote the note to a local draft. */
  stop() {
    if (this.state.phase !== 'recording' || this.lifetime.signal.aborted) return;
    const track = this.stream?.getAudioTracks()[0];
    if (this.browser.document.hidden || !track || track.readyState !== 'live' || track.muted
      || this.recorder?.state !== 'recording' || this.context?.state !== 'running') return this.finish(INTERRUPTED);
    this.publish({ ...this.state, phase: 'stopping' });
    this.browser.clearTimeout(this.timer);
    this.timer = this.browser.setTimeout(() => this.finish(INTERRUPTED), 5000);
    try { this.recorder.stop(); this.releaseMicrophone(); } catch { this.finish(INTERRUPTED); }
  }

  /** Only give a file extension to nonempty data with a verified browser format. */
  private finalize() {
    if (this.browser.document.hidden || this.state.phase !== 'stopping') return this.finish(INTERRUPTED);
    if (!this.bytes) return this.finish('No audio was recorded. Try a longer recording.');
    const extension = FORMATS.get(this.mime);
    if (!extension) return this.finish(UNSUPPORTED);
    const file = new File(this.chunks, `voice-note-${Date.now()}.${extension}`, { type: this.mime });
    this.finish(null, file);
  }

  /** Stop device access immediately, even while the encoder is flushing its final bytes. */
  private releaseMicrophone() {
    this.browser.clearInterval(this.meter);
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    const context = this.context;
    this.context = undefined;
    void context?.close().catch(() => {});
  }

  /** Retire pending promises and queued media events before releasing the underlying resources. */
  dispose() {
    this.lifetime.abort();
    this.browser.clearTimeout(this.timer);
    this.releaseMicrophone();
    if (this.recorder && this.recorder.state !== 'inactive') {
      try { this.recorder.stop(); } catch { /* Device access is already closed. */ }
    }
    this.chunks = [];
  }

  /** Return to idle once, with either an actionable error or a verified local file. */
  private finish(error: string | null, file?: File) {
    if (this.lifetime.signal.aborted) return;
    this.dispose();
    this.update({ ...IDLE, error }, file);
  }
}

export interface VoiceSlot {
  readonly owner: WorkspaceContinuity;
  readonly id: string;
  readonly key: string;
  readonly visibility: 'conversation' | 'staff';
}
type Review = VoiceState & { readonly file?: File };

/** One local attempt may finish encoding after a host transition. It never owns upload or send. */
export class VoiceDraft {
  private state: Review = IDLE;
  private session?: VoiceRecordingSession;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly slot?: VoiceSlot) {}

  /** React can subscribe again while the previous recorder flushes on a different surface. */
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  snapshot = () => this.state;

  /** Publish only into this draft's original slot. */
  private update(value: Review) {
    this.state = value;
    if (value.phase === 'idle' && !value.file) this.slot?.owner.release(this.slot.key, this);
    for (const notify of this.listeners) notify();
  }

  /** Reserve the destination before opening the microphone, never after recording. */
  start(mimeType: string, maxBytes: number, browser: typeof window = window) {
    if (this.session || this.state.file) return;
    const { slot } = this;
    const reserved = slot ? slot.owner.retain(slot, this, maxBytes) : maxBytes;
    if (!reserved) {
      this.update({ ...IDLE, error: 'Finish or delete an existing voice note or attachment to free space.' });
      return;
    }
    const session = new VoiceRecordingSession(reserved, (state, file) => {
      if (this.session !== session) return;
      if (slot && slot.owner.voice(slot.key) !== this) return this.discard();
      if (state.phase === 'idle') this.session = undefined;
      this.update(file ? { ...state, file } : state);
    }, browser);
    this.session = session;
    return session.start(mimeType);
  }

  /** Stop device access on host transition, preserving only a completed or finishing clip. */
  detach() {
    if (!this.slot || this.state.phase === 'requesting') this.discard();
    else this.session?.stop();
  }

  /** User-initiated stop retains a local preview. */
  stop = () => { this.session?.stop(); };

  /** Retire an attempt and every late encoder event before making this slot reusable. */
  discard = () => {
    this.session?.dispose();
    this.session = undefined;
    this.update(IDLE);
  };
}

/** A floating workspace retains a review per authorized lane. Standalone composers stay mount-local. */
export function useVoiceRecording({ enabled, maxBytes, slot }: {
  enabled: boolean; maxBytes: number; slot?: VoiceSlot;
}) {
  const { owner, key, id, visibility } = slot ?? {};
  const draft = useMemo(() => owner && key && id && visibility
    ? owner.voice(key) ?? new VoiceDraft({ owner, key, id, visibility })
    : new VoiceDraft(), [owner, key, id, visibility]);
  const state = useSyncExternalStore(draft.subscribe, draft.snapshot, draft.snapshot);
  const [available, setAvailable] = useState(false);
  const config = useRef<{ mimeType: string; maxBytes: number } | null>(null);
  useLayoutEffect(() => {
    const mimeType = recordingFormat();
    setAvailable(!!mimeType);
    if (enabled && mimeType && Number.isSafeInteger(maxBytes) && maxBytes > 0) config.current = { mimeType, maxBytes };
    return () => { config.current = null; draft.detach(); };
  }, [enabled, maxBytes, draft]);
  return {
    ...state, available,
    /** Request a microphone only on explicit activation. */
    start() { if (config.current) void draft.start(config.current.mimeType, config.current.maxBytes); },
    stop: draft.stop,
    discard: draft.discard,
  };
}
