/** Retained private Jobs data, not a Calendar grant or a live frontier check. */
import { CalendarError } from './error';
import type { CalendarSeriesMaterializationWindow } from './series-materialization-controller';
import type { CalendarSeriesPublishedWindow } from './series-native-source';
import type { CalendarOwnerRecord } from './owner-schema';
import { calendarHash, calendarInteger, calendarKey, calendarRecord } from './validation';

export const CALENDAR_SERIES_HORIZON_JOB_KIND = 'calendar-series-horizon-v1';
export const CALENDAR_SERIES_HORIZON_SOURCE_DOMAIN = 'calendar.series-horizon';
export const CALENDAR_SERIES_HORIZON_MAX_SLICES = 32;
export const CALENDAR_SERIES_HORIZON_COMMANDS_PER_SLICE = 8;

export function calendarSeriesHorizonSourceIdentity(owner: CalendarOwnerRecord) {
  return { domain: CALENDAR_SERIES_HORIZON_SOURCE_DOMAIN, databaseId: owner.id, ownerId: owner.owner_id, rootHash: owner.root_hash, scopeId: owner.scope_id };
}

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 31;
const MAX_DATE_MS = 8_640_000_000_000_000;
// Jobs one-shot scheduling admits only four-digit UTC years. Native window
// geometry uses the wider Date range and is still checked by the compiler.
const MAX_JOB_DATE_MS = Date.parse('9999-12-31T23:59:59.999Z');
const EXCLUSIVE_NOMINAL_CEILING = '+010000-01-01';

export interface CalendarSeriesHorizonFrontier {
  readonly headId: string;
  readonly headRevision: number;
  readonly progressDigest: string;
  readonly viewId: string;
  readonly pointerRevision: number;
  readonly contentRevision: number;
  readonly exceptionRevision: number;
}

export interface CalendarSeriesHorizonJobInput {
  readonly kind: typeof CALENDAR_SERIES_HORIZON_JOB_KIND;
  readonly seriesId: string;
  readonly window: CalendarSeriesMaterializationWindow;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly dueAtMs: number;
  readonly frontier: CalendarSeriesHorizonFrontier;
  readonly slice: number;
}

function invalid(): never { throw new CalendarError('CALENDAR_INPUT_INVALID'); }
function integer(value: unknown, min: number, max?: number): number {
  // Canonical portable JSON normalizes signed zero too.
  const result = calendarInteger(value, min, max);
  return result === 0 ? 0 : result;
}
function nominal(value: unknown, exclusive = false): readonly [date: string, ordinalMs: number] {
  if (exclusive && value === EXCLUSIVE_NOMINAL_CEILING) return [value, Date.parse(value + 'T00:00:00.000Z')];
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return invalid();
  // Parse only strict ISO and round-trip to reject normalized overflow such as
  // February 30. UTC here is just a civil-day ordinal, not series wall time.
  const time = Date.parse(value + 'T00:00:00.000Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) return invalid();
  return [value, time];
}

export function normalizeCalendarSeriesHorizonJobInput(input: unknown): CalendarSeriesHorizonJobInput {
  const r = calendarRecord(input, ['kind', 'seriesId', 'window', 'createdAtMs', 'expiresAtMs', 'dueAtMs', 'frontier', 'slice']);
  if (r.kind !== CALENDAR_SERIES_HORIZON_JOB_KIND) return invalid();
  const createdAtMs = integer(r.createdAtMs, 0, MAX_JOB_DATE_MS), dueAtMs = integer(r.dueAtMs, createdAtMs, MAX_JOB_DATE_MS);
  const expiresAtMs = integer(r.expiresAtMs, dueAtMs + 1, MAX_JOB_DATE_MS);
  if (expiresAtMs - createdAtMs > DAY_MS) return invalid();

  const w = calendarRecord(r.window, ['runId', 'sourcePublicationId', 'windowFromMs', 'windowUntilMs', 'nominalFrom', 'nominalUntil']);
  const [nominalFrom, from] = nominal(w.nominalFrom), [nominalUntil, until] = nominal(w.nominalUntil, true);
  if (until <= from || until - from > MAX_WINDOW_DAYS * DAY_MS) return invalid();
  const windowFromMs = integer(w.windowFromMs, -MAX_DATE_MS, MAX_DATE_MS);
  const window: CalendarSeriesMaterializationWindow = Object.freeze({ runId: calendarKey(w.runId),
    sourcePublicationId: calendarKey(w.sourcePublicationId), windowFromMs, windowUntilMs: integer(w.windowUntilMs, windowFromMs + 1, MAX_DATE_MS),
    nominalFrom, nominalUntil });

  const f = calendarRecord(r.frontier, ['headId', 'headRevision', 'progressDigest', 'viewId', 'pointerRevision', 'contentRevision', 'exceptionRevision']);
  const progressDigest = f.progressDigest;
  if (typeof progressDigest !== 'string' || progressDigest.length !== 64 || !/^[a-f0-9]{64}$/.test(progressDigest)) return invalid();
  const contentRevision = integer(f.contentRevision, 1);
  const frontier: CalendarSeriesHorizonFrontier = Object.freeze({ headId: calendarKey(f.headId), headRevision: integer(f.headRevision, 1),
    progressDigest, viewId: calendarKey(f.viewId), pointerRevision: integer(f.pointerRevision, 1, contentRevision),
    contentRevision, exceptionRevision: integer(f.exceptionRevision, 0, contentRevision - 1) });

  return Object.freeze({ kind: CALENDAR_SERIES_HORIZON_JOB_KIND, seriesId: calendarKey(r.seriesId), window,
    createdAtMs, expiresAtMs, dueAtMs, frontier, slice: integer(r.slice, 0, CALENDAR_SERIES_HORIZON_MAX_SLICES - 1) });
}

/** Same run + slice must address the same Jobs operation, even on conflicting
 * input. Jobs independently scopes the key and rejects a changed intent. */
export function calendarSeriesHorizonCreateKey(input: CalendarSeriesHorizonJobInput): string {
  const { window, slice } = normalizeCalendarSeriesHorizonJobInput(input);
  return calendarHash([CALENDAR_SERIES_HORIZON_JOB_KIND, window.runId, slice]);
}

/** Project the exact original deadline; this does not assert it is still live. */
export function calendarSeriesHorizonPublishedWindow(input: CalendarSeriesHorizonJobInput): CalendarSeriesPublishedWindow {
  const { seriesId, window, createdAtMs, expiresAtMs } = normalizeCalendarSeriesHorizonJobInput(input);
  return Object.freeze({ runId: window.runId, seriesId, sourcePublicationId: window.sourcePublicationId, createdAtMs, expiresAtMs });
}
