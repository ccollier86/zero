import { expect, test } from 'bun:test';
import { notificationSoundOptions } from './notification-audio';
import { isMutedTarget, isQuietHour, parseSoundPreferences, soundFor } from './notification-sound-policy';

test('quiet ranges use local wall time, including overnight, with an exclusive end', () => {
  const night = { start: '22:15', end: '07:00' }, noon = { start: '12:15', end: '13:00' };
  for (const [hour, minute, evening, lunch] of [[22, 14, false, false], [22, 15, true, false], [0, 0, true, false],
    [6, 59, true, false], [7, 0, false, false], [12, 20, false, true], [13, 0, false, false]] as const) {
    const date = new Date(2026, 10, 1, hour, minute);
    expect(isQuietHour(night, date)).toBe(evening);
    expect(isQuietHour(noon, date)).toBe(lunch);
    expect(isQuietHour({ start: '14:00', end: '14:00' }, date)).toBe(false);
  }
});
test('scoped preferences admit only bounded keys, valid tones, hours and deduplicated opaque IDs', () => {
  const settings = parseSoundPreferences({ mutedPeople: ['a', 'a', 'b', 'bad key', null], mutedConversations: ['c'],
    quietHours: { start: '24:15', end: '06:00' }, quietStatuses: ['busy'], tones: { chat: 'off', warning: 'mention',
      invalid: 'chat', error: 'url' }, muted: 'false', volume: 4, ignored: 'other' });
  expect(settings).toEqual({ mutedPeople: ['a', 'b'], mutedConversations: ['c'], quietStatuses: ['busy'], volume: 1,
    tones: { chat: 'off', warning: 'mention' } });
  expect(isMutedTarget(settings, 'c')).toBe(true);
  expect(isMutedTarget(settings, 'b', 'b')).toBe(true);
  expect(isMutedTarget(settings, 'b', 'c')).toBe(false);
  expect(parseSoundPreferences({ mutedPeople: Array.from({ length: 300 }, (_, i) => String(i)) }).mutedPeople).toHaveLength(100);
});
test('per-type choices inherit a category and never re-enable an app-disabled event', () => {
  const options = notificationSoundOptions({ chat: true, notifications: true, tones: { error: 'mention' } });
  expect(soundFor(options, {}, 'mention')).toBe('mention');
  expect(soundFor(options, {}, 'notification', 'error')).toBe('mention');
  expect(soundFor(options, { tones: { error: 'chat' } }, 'notification', 'error')).toBe('chat');
  expect(soundFor(options, { tones: { notification: 'off' } }, 'notification', 'error')).toBe('off');
  expect(soundFor({ ...options, mentions: false }, { tones: { mention: 'chat' } }, 'mention')).toBe('off');
});
