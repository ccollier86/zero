/** Private planner for sparse UTC occupancy. This does not reserve capacity
 * or certify availability. A selected source and all effective exception/
 * split obligations still have to be resolved by the Calendar writer. */
import { types as utilTypes } from 'node:util';
import { CalendarError } from './error';
import type { CalendarRecurrenceDateRange } from './recurrence-engine';
import { calendarInteger, calendarRecord, calendarValue } from './validation';

const DAY_MS = 86_400_000, MINUTE_MS = 60_000, DATE_LIMIT = 8_640_000_000_000_000;
const FIRST_LOCAL = Date.parse('0000-01-01T00:00:00.000Z');
const AFTER_LAST_LOCAL = Date.parse('+010000-01-01T00:00:00.000Z');
// Temporal ISO offset magnitudes are strictly below 24 hours. Reserve the
// full day in both directions so a date-line/transition cannot create a false
// gap. Never multiply a zoned civil day by 24h to infer actual occupancy.
const OFFSET_ENVELOPE = DAY_MS;
export const CALENDAR_SERIES_COVERAGE_SLAB_MAX_MS = 31 * DAY_MS;
export interface CalendarSeriesUtcSlab {
  readonly fromMs: number;
  readonly untilMs: number;
}
export interface CalendarSeriesCoverageTiming {
  readonly durationMilliseconds: number;
  readonly bufferBeforeMinutes: number;
  readonly bufferAfterMinutes: number;
}
export function normalizeCalendarSeriesUtcSlab(value: unknown): CalendarSeriesUtcSlab {
  const r = calendarRecord(value, ['fromMs', 'untilMs']);
  const fromMs = calendarInteger(r.fromMs, -DATE_LIMIT, DATE_LIMIT - 1);
  return Object.freeze({ fromMs, untilMs: calendarInteger(r.untilMs, fromMs + 1,
    Math.min(DATE_LIMIT, fromMs + CALENDAR_SERIES_COVERAGE_SLAB_MAX_MS)) });
}
function timingOf(value: unknown): CalendarSeriesCoverageTiming {
  const r = calendarRecord(value, ['durationMilliseconds', 'bufferBeforeMinutes', 'bufferAfterMinutes']);
  return { durationMilliseconds: calendarInteger(r.durationMilliseconds, 1, 31 * DAY_MS),
    bufferBeforeMinutes: calendarInteger(r.bufferBeforeMinutes, 0, 1440), bufferAfterMinutes: calendarInteger(r.bufferAfterMinutes, 0, 1440) };
}
const civilOrdinal = (ms: number): string => ms === AFTER_LAST_LOCAL ? '+010000-01-01' : new Date(ms).toISOString().slice(0, 10);

/** Eligible base RRULE starts for a sparse slab. Null means no four-digit
 * authored nominal start can contribute; it makes no assertion about moved
 * overrides or the resource's other blocking/booking authorities. */
export function calendarSeriesCoverageNominalEnvelope(slab: CalendarSeriesUtcSlab,
  timing: CalendarSeriesCoverageTiming): CalendarRecurrenceDateRange | null {
  const { fromMs, untilMs } = normalizeCalendarSeriesUtcSlab(slab), t = timingOf(timing);
  // Occupancy is half open: start+duration+after>from and
  // start-before<until. Expand those start bounds by the offset envelope.
  const earliest = fromMs - t.durationMilliseconds - t.bufferAfterMinutes * MINUTE_MS - OFFSET_ENVELOPE;
  const end = untilMs + t.bufferBeforeMinutes * MINUTE_MS + OFFSET_ENVELOPE;
  const from = Math.max(FIRST_LOCAL, Math.floor(earliest / DAY_MS) * DAY_MS);
  const until = Math.min(AFTER_LAST_LOCAL, Math.ceil(end / DAY_MS) * DAY_MS);
  return from >= until ? null : Object.freeze({ from: civilOrdinal(from), until: civilOrdinal(until) });
}

/** Use exact normalized UTC effective bounds for both base and override
 * candidates. A moved exception must supply its effective, not nominal, bounds. */
export function calendarSeriesOccupiesSlab(slab: CalendarSeriesUtcSlab, occupiedFromMs: number, occupiedUntilMs: number): boolean {
  const { fromMs, untilMs } = normalizeCalendarSeriesUtcSlab(slab);
  const occupiedFrom = calendarInteger(occupiedFromMs, -DATE_LIMIT, DATE_LIMIT - 1);
  const occupiedUntil = calendarInteger(occupiedUntilMs, occupiedFrom + 1, DATE_LIMIT);
  return occupiedFrom < untilMs && occupiedUntil > fromMs;
}

/** Slab sets passed to the eventual writer must be disjoint; otherwise an
 * accepted row could be attributed to two independent proof epochs. */
export function normalizeCalendarSeriesCoverageSlabs(values: readonly CalendarSeriesUtcSlab[]): readonly CalendarSeriesUtcSlab[] {
  if (utilTypes.isProxy(values) || !Array.isArray(values) || values.length === 0 || values.length > 32) {
    throw new CalendarError('CALENDAR_INPUT_INVALID');
  }
  const input = calendarValue(values) as unknown[];
  const slabs = input.map(normalizeCalendarSeriesUtcSlab).sort((a, b) => a.fromMs - b.fromMs || a.untilMs - b.untilMs);
  if (slabs.some((slab, i) => i > 0 && slabs[i - 1]!.untilMs > slab.fromMs)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return Object.freeze(slabs);
}
