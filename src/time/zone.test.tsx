import { expect, test } from 'bun:test';
import { renderToString } from 'react-dom/server';
import { TimeZoneProvider, useUserTimeZone, subscribeProfileUpdates } from '@zero/framework/react/time-zone';
import { civilDateRange, civilDayRange, nextCivilDay, parseWallTime, resolveUserTimeZone, validTimeZone, wallTimeCandidates, wallTimeDraft } from '@zero/framework/time-zone';
import { isQuietHour } from '../frontend/client/notification-sound-policy';
import { parseDataStudioTemporalDraft } from '../components/data-studio/data-studio-temporal-value';
import { createWorkspaceTimeline } from '../components/messaging/workspace-timeline';
import { initialScheduleDue, normalizeScheduleTiming } from '../jobs/schedule-time';

const east = 'America/New_York', t = Date.parse;
test('resolution retains a valid preferred zone when an override is invalid and falls back for old clients', () => {
  expect(resolveUserTimeZone({ override: 'Asia/Tokyo', profile: east })).toBe('Asia/Tokyo');
  expect(resolveUserTimeZone({ override: 'invalid', profile: east, device: 'Pacific/Honolulu' })).toBe(east);
  expect(resolveUserTimeZone({ profile: '+05:00', appDefault: 'UTC', device: east })).toBe('UTC');
  expect(resolveUserTimeZone({ device: east })).toBe(east);
  expect(resolveUserTimeZone()).toBe('UTC');
  expect(validTimeZone('invalid')).toBeUndefined();
});
test('request-local SSR renders nested overrides, preserves inheritance and subscribes safely without a DOM', () => {
  function Zone() { return <span>{useUserTimeZone()}</span>; }
  expect(renderToString(<TimeZoneProvider timeZone={east}><TimeZoneProvider timeZone="invalid"><Zone /></TimeZoneProvider></TimeZoneProvider>)).toBe('<span>America/New_York</span>');
  expect(renderToString(<Zone />)).toBe('<span>UTC</span>');
  expect(() => subscribeProfileUpdates(() => { throw Error(); })()).not.toThrow();
});
test('local day filters and midnight wakes include both folds, exclude next midnight and survive a skipped civil date', () => {
  for (const [date, start, end] of [
    ['2026-03-08T15:00Z', '2026-03-08T05:00Z', '2026-03-09T04:00Z'],
    ['2026-11-01T15:00Z', '2026-11-01T04:00Z', '2026-11-02T05:00Z'],
  ]) expect(civilDayRange(t(date), east)).toEqual({ start: t(start), end: t(end) });
  expect(civilDateRange('2026-03-08', east)).toEqual(civilDayRange(t('2026-03-08T13:00Z'), east));
  expect(civilDateRange('2011-12-30', 'Pacific/Apia')).toEqual({ start: t('2011-12-30T10:00Z'), end: t('2011-12-30T10:00Z') });
  expect(() => civilDateRange('2026-02-30', east)).toThrow();
  expect(nextCivilDay(t('2011-12-29T22:00Z'), 'Pacific/Apia')).toBe(t('2011-12-30T10:00Z'));
  expect(wallTimeDraft(0, east)).toBe('1969-12-31T19:00:00.000');
  expect(createWorkspaceTimeline(new Date('2026-03-09T04:01Z'), 'en-US', east)
    .dayLabel(t('2026-03-08T05:01Z'))).toBe('Yesterday');
});
test('pickers preserve precision, reject spring gaps and ask which occurrence during folds', () => {
  expect(wallTimeCandidates('2026-11-01', 90, east)).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z']);
  expect(() => parseWallTime('2026-11-01T01:30', east)).toThrow('twice');
  expect(() => parseWallTime('2026-03-08T02:30', east)).toThrow('does not exist');
  expect(wallTimeCandidates('2026-04-05', 105, 'Australia/Lord_Howe')).toHaveLength(2);
  expect(parseWallTime('2026-03-08T03:17:55.045', east)).toBe('2026-03-08T07:17:55.045Z');
  expect(parseDataStudioTemporalDraft('2026-03-08', 'date', east)).toBe('2026-03-08');
});
test('quiet hours follow both occurrences and an authored recurring job retains its zone when the viewer travels', () => {
  const hours = { start: '22:00', end: '01:45' };
  for (const instant of ['2026-11-01T05:30Z', '2026-11-01T06:30Z']) {
    expect(isQuietHour(hours, new Date(instant), east)).toBe(true);
    expect(isQuietHour(hours, new Date(instant), 'Asia/Tokyo')).toBe(false);
  }
  expect(isQuietHour(hours, new Date('2026-11-01T06:45Z'), east)).toBe(false);
  const timing = normalizeScheduleTiming({ kind: 'cron', pattern: '0 9 * * *', timezone: resolveUserTimeZone({ profile: east }) });
  expect(initialScheduleDue(timing, t('2026-03-08T01:00Z'))).toBe(t('2026-03-08T13:00Z'));
});
