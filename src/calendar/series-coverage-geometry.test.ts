import { expect, test } from 'bun:test';
import { materializeCalendarRecurrence, type CalendarTimedRecurrenceSource } from './recurrence-engine';
import { calendarSeriesCoverageNominalEnvelope, calendarSeriesOccupiesSlab, normalizeCalendarSeriesCoverageSlabs,
  normalizeCalendarSeriesUtcSlab } from './series-coverage-geometry';

const hour = 3_600_000, day = 24 * hour, minute = 60_000;
const ms = (date: string) => Date.parse(date);
const exact = (from: string, until: string) => ({ fromMs: ms(from), untilMs: ms(until) });

test('sparse UTC planning keeps every effective base contribution across offsets, gaps, folds and long elapsed reservations', () => {
  const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Pacific/Apia', 'Asia/Kathmandu', 'America/New_York', 'Australia/Lord_Howe'];
  const seasons = [
    { start: '2011-11-01', from: '2011-12-30T01:00:00Z', until: '2012-01-02T01:00:00Z', horizon: '2012-02-10' },
    { start: '2026-02-01', from: '2026-03-07T01:00:00Z', until: '2026-03-10T01:00:00Z', horizon: '2026-04-15' },
    { start: '2026-10-01', from: '2026-11-01T01:00:00Z', until: '2026-11-04T01:00:00Z', horizon: '2026-12-10' },
  ];
  for (const timeZone of zones) for (const fold of ['earlier', 'later'] as const) for (const season of seasons) {
    for (const durationMilliseconds of [37 * minute, 31 * day]) {
      const source: CalendarTimedRecurrenceSource = { kind: 'timed-local-v1', localStart: season.start + 'T01:30:00.000', timeZone,
        fold, durationMilliseconds, rule: { frequency: 'daily', interval: 1, end: { kind: 'never' } } };
      const slab = exact(season.from, season.until), t = { durationMilliseconds, bufferBeforeMinutes: 1440, bufferAfterMinutes: 17 };
      const envelope = calendarSeriesCoverageNominalEnvelope(slab, t)!;
      expect(envelope).not.toBeNull();
      const intersects = ({ startAt, endAt }: { startAt: string; endAt: string }) =>
        calendarSeriesOccupiesSlab(slab, ms(startAt) - t.bufferBeforeMinutes * minute, ms(endAt) + t.bufferAfterMinutes * minute);
      const all = materializeCalendarRecurrence({ ...source, range: { from: season.start, until: season.horizon } }).occurrences.filter(intersects);
      const selected = materializeCalendarRecurrence({ ...source, range: envelope }).occurrences.filter(intersects);
      expect(all.length).toBeGreaterThan(0);
      expect(selected).toEqual(all);
    }
  }
});

test('half-open UTC check keeps adjacency free without discarding a crossing occurrence', () => {
  const slab = exact('2040-08-05T00:00:00Z', '2040-08-06T00:00:00Z');
  expect(calendarSeriesOccupiesSlab(slab, slab.fromMs - hour, slab.fromMs)).toBe(false);
  expect(calendarSeriesOccupiesSlab(slab, slab.untilMs, slab.untilMs + hour)).toBe(false);
  expect(calendarSeriesOccupiesSlab(slab, slab.fromMs - hour, slab.fromMs + 1)).toBe(true);
  expect(calendarSeriesOccupiesSlab(slab, slab.untilMs - 1, slab.untilMs + hour)).toBe(true);
});

test('query dates remain bounded, including first and last supported nominal years', () => {
  const t = { durationMilliseconds: 31 * day, bufferBeforeMinutes: 1440, bufferAfterMinutes: 1440 };
  expect(calendarSeriesCoverageNominalEnvelope(exact('0000-01-01T00:00:00Z', '0000-01-02T00:00:00Z'), t))
    .toEqual({ from: '0000-01-01', until: '0000-01-04' });
  expect(calendarSeriesCoverageNominalEnvelope(exact('9999-12-31T00:00:00Z', '+010000-01-01T00:00:00Z'), t)?.until).toBe('+010000-01-01');
  expect(calendarSeriesCoverageNominalEnvelope(exact('9998-12-31T00:00:00Z', '9999-01-30T00:00:00Z'), t))
    .toEqual({ from: '9998-11-28', until: '9999-02-01' });
  expect(calendarSeriesCoverageNominalEnvelope(exact('+010000-05-01T00:00:00Z', '+010000-05-02T00:00:00Z'), t)).toBeNull();
  expect(() => normalizeCalendarSeriesUtcSlab({ fromMs: 0, untilMs: 32 * day })).toThrow();
  expect(() => normalizeCalendarSeriesCoverageSlabs([{ fromMs: 0, untilMs: 2 }, { fromMs: 1, untilMs: 3 }])).toThrow();
  expect(normalizeCalendarSeriesCoverageSlabs([{ fromMs: 2, untilMs: 3 }, { fromMs: 0, untilMs: 2 }]))
    .toEqual([{ fromMs: 0, untilMs: 2 }, { fromMs: 2, untilMs: 3 }]);
});
