/** User choices can narrow app policy. No filenames, credentials or display names in saved preferences. */
import type { NotificationType } from '../../notifications/types';
import type { NotificationSoundKind } from './notification-feedback';
import type { NotificationSoundOptions } from './notification-audio';

export const SOUND_TYPES = ['info', 'success', 'warning', 'error', 'system'] as const;
export type NotificationTone = NotificationSoundKind | 'off';
export type NotificationSoundEvent = NotificationSoundKind | NotificationType;
export type NotificationSoundPreferences = {
  muted?: boolean;
  doNotDisturb?: boolean;
  volume?: number;
  tones?: Partial<Record<NotificationSoundEvent, NotificationTone>>;
  quietHours?: { start: string; end: string } | null;
  quietStatuses?: string[];
  mutedConversations?: string[];
  mutedPeople?: string[];
};
export const MUTE_LIMIT = 100;
const validId = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const list = (value: unknown, max: number) => Array.isArray(value)
  ? [...new Set(value.slice(0, max).filter((item): item is string => typeof item === 'string' && validId.test(item)))] : [];

/** Reconstruct from a bounded set of allowed keys, including for remote StateSync updates. */
export function parseSoundPreferences(value: unknown): NotificationSoundPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as NotificationSoundPreferences;
  const result: NotificationSoundPreferences = {};
  if (typeof input.muted === 'boolean') result.muted = input.muted;
  if (typeof input.doNotDisturb === 'boolean') result.doNotDisturb = input.doNotDisturb;
  if (typeof input.volume === 'number' && Number.isFinite(input.volume)) result.volume = Math.max(0, Math.min(1, input.volume));
  const hours = input.quietHours;
  if (hours === null) result.quietHours = null;
  else if (hours && typeof hours.start === 'string' && typeof hours.end === 'string' && clock.test(hours.start) && clock.test(hours.end)) {
    result.quietHours = { start: hours.start, end: hours.end };
  }
  if (input.tones) {
    result.tones = {};
    for (const key of ['chat', 'mention', 'notification', ...SOUND_TYPES] as const) {
      const tone = input.tones[key];
      if (tone === 'off' || tone === 'chat' || tone === 'mention' || tone === 'notification') result.tones[key] = tone;
    }
  }
  if (input.quietStatuses) result.quietStatuses = list(input.quietStatuses, 24);
  if (input.mutedPeople) result.mutedPeople = list(input.mutedPeople, MUTE_LIMIT);
  if (input.mutedConversations) result.mutedConversations = list(input.mutedConversations, MUTE_LIMIT);
  return result;
}

/** Local wall time. An overnight range crosses midnight and ends on the first non-quiet minute. */
export function isQuietHour(hours: NotificationSoundPreferences['quietHours'], date: Date, timeZone?: string): boolean {
  if (!hours || hours.start === hours.end) return false;
  const time = timeZone ? new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(date)
    : String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  return hours.start < hours.end ? time >= hours.start && time < hours.end : time >= hours.start || time < hours.end;
}
export function isMutedTarget(settings: NotificationSoundPreferences, conversationId?: string, senderId?: string | null) {
  return Boolean((conversationId && settings.mutedConversations?.includes(conversationId))
    || (senderId && settings.mutedPeople?.includes(senderId)));
}
/** Resolve a notification subtype first. The muted category is an upper bound on subtype overrides. */
export function soundFor(options: Required<NotificationSoundOptions>, settings: NotificationSoundPreferences,
  kind: NotificationSoundKind, type?: string): NotificationTone {
  if (!options[kind === 'notification' ? 'notifications' : kind === 'mention' ? 'mentions' : 'chat']) return 'off';
  const category = settings.tones?.[kind] ?? options.tones[kind] ?? kind;
  if (category === 'off' || kind !== 'notification' || !SOUND_TYPES.some(name => name === type)) return category;
  return settings.tones?.[type as NotificationType] ?? options.tones[type as NotificationType] ?? category;
}
