/** Browser-only, opt-in media. No playback backlog and no credentials/remote providers. */
import type { NotificationSoundKind } from './notification-feedback';
import { parseSoundPreferences, type NotificationSoundPreferences } from './notification-sound-policy';
export interface NotificationSoundOptions {
  chat?: boolean;
  notifications?: boolean;
  /** A mention can play while its conversation is visible. Explicit quiet policies still win. */
  mentions?: boolean;
  muted?: boolean;
  /** 0–1, default 0.5. */
  volume?: number;
  tones?: NonNullable<NotificationSoundPreferences['tones']>;
}
export type NotificationSoundStatus = 'disabled' | 'loading' | 'locked' | 'ready' | 'blocked' | 'unsupported';
export function notificationSoundOptions(value: boolean | NotificationSoundOptions | undefined): Required<NotificationSoundOptions> {
  const options: NotificationSoundOptions = typeof value === 'boolean' ? { chat: value, notifications: value, mentions: value } : value ?? {};
  const { volume = 0.5, tones = {} } = parseSoundPreferences(options);
  return { chat: options.chat === true, notifications: options.notifications === true,
    mentions: options.mentions ?? options.chat === true, muted: options.muted === true, volume, tones };
}
export interface NotificationAudio {
  play(kind: NotificationSoundKind, priority?: boolean): void;
  preview(kind: NotificationSoundKind): void;
  setVolume(volume: number): void;
  unlock(): void;
  dispose(): void;
}
export function createNotificationAudio(options: Required<NotificationSoundOptions>, status: (value: NotificationSoundStatus) => void): NotificationAudio {
  let retired = false, unlocked = false, unlocking = false, lastPlay = -Infinity, lastMention = -Infinity;
  let current: HTMLAudioElement | null = null, volume = options.volume, generation = 0;
  const media: Partial<Record<NotificationSoundKind, HTMLAudioElement>> = {};
  const enabled = !options.muted && volume > 0 && (options.chat || options.notifications || options.mentions);
  const stop = (audio: HTMLAudioElement) => { audio.pause(); try { audio.currentTime = 0; } catch { /* Not loaded yet. */ } };
  const unlock = () => {
    if (retired || !enabled || unlocked || unlocking) return;
    const audio = media.chat ?? media.notification; if (!audio) return;
    const attempt = ++generation;
    unlocking = true; audio.volume = 0;
    void audio.play().then(() => {
      if (retired || attempt !== generation) return;
      stop(audio); unlocking = false; audio.volume = volume; unlocked = true; status('ready');
    }).catch(() => { if (!retired && attempt === generation) { unlocking = false; status('blocked'); } });
  };
  const gesture = (event: Event) => { if (event.isTrusted) unlock(); };
  if (!enabled) status('disabled');
  else if (typeof Audio === 'undefined') status('unsupported');
  else {
    status('loading');
    void import('./notification-sound-assets').then(sources => {
      if (retired) return;
      // All three are user-selectable for any enabled event. Reuse them across preference changes.
      for (const kind of ['chat', 'notification', 'mention'] as const) {
        const audio = new Audio(sources.notificationSoundSources[kind]); audio.preload = 'auto'; audio.volume = volume;
        media[kind] = audio;
      }
      status('locked');
    }).catch(() => { if (!retired) status('blocked'); });
    document.addEventListener('pointerdown', gesture, { passive: true }); document.addEventListener('keydown', gesture);
  }
  const start = (kind: NotificationSoundKind, preview: boolean) => {
    const audio = media[kind];
    if (retired || !enabled || !volume || !audio) return;
    const attempt = ++generation;
    if (unlocking) { unlocking = false; if (media.chat) stop(media.chat); }
    if (current) stop(current);
    current = audio; audio.volume = volume;
    void audio.play().then(() => {
      if (preview && !retired && attempt === generation) { unlocked = true; status('ready'); }
    }).catch(() => { if (!retired && attempt === generation) { unlocked = false; status('blocked'); } });
  };
  return {
    unlock,
    setVolume(next) { volume = next; if (current) current.volume = next; },
    preview(kind) { start(kind, true); },
    play(kind, priority = false) {
      const now = performance.now();
      // One direct mention may replace a low-priority burst. Mentions also coalesce with one another.
      if (retired || !enabled || !unlocked || unlocking || now - (priority ? lastMention : lastPlay) < 750) return;
      lastPlay = now;
      if (priority) lastMention = now;
      start(kind, false);
    },
    dispose() {
      retired = true;
      document.removeEventListener('pointerdown', gesture); document.removeEventListener('keydown', gesture);
      for (const audio of Object.values(media)) { stop(audio); audio.removeAttribute('src'); audio.load(); }
      current = null;
    },
  };
}
