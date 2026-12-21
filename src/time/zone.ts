import type { UserProfileSnapshot } from '../auth/auth-user-profile-types';

/** Resolve viewer presentation only. Never infer the zone of a stored event or schedule. */
export function validTimeZone(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 100 || /^[+-]/.test(value)) return;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { return; }
}

export function resolveUserTimeZone(input: {
  override?: string | null; profile?: string | null; appDefault?: string | null; device?: string | null;
} = {}): string {
  return validTimeZone(input.override) ?? validTimeZone(input.profile) ?? validTimeZone(input.appDefault)
    ?? validTimeZone(input.device) ?? 'UTC';
}

/** Resolve a snapshot already authorized for the current viewer. Does not fetch or grant access. */
export function resolveProfileTimeZone(snapshot?: UserProfileSnapshot | null, options: {
  override?: string | null; appDefault?: string | null; device?: string | null;
} = {}): string {
  const policy = snapshot?.capabilities;
  const allowed = policy?.state === 'ready' && policy.regional.enabled && policy.regional.fields.includes('timeZone');
  return resolveUserTimeZone({ ...options, profile: allowed ? snapshot?.values.regional.timeZone : null,
    appDefault: allowed ? policy.regional.defaults.timeZone ?? options.appDefault : options.appDefault });
}

export function civilDateFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' });
}
export function civilDay(format: Intl.DateTimeFormat, epoch: number): string {
  const parts = format.formatToParts(epoch);
  return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)!.value.padStart(key === 'year' ? 4 : 2, '0')).join('-');
}

/** First instant of the next civil date, including zones whose midnight is skipped. */
export function nextCivilDay(epoch: number, timeZone: string): number {
  if (!Number.isSafeInteger(epoch) || Math.abs(epoch) > 8.64e15 - 48 * 3600_000) throw new RangeError('Expected an epoch in milliseconds within the supported Date range.');
  const format = civilDateFormatter(timeZone), today = civilDay(format, epoch);
  let low = epoch, high = epoch + 48 * 3600_000;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (civilDay(format, middle) === today) low = middle; else high = middle;
  }
  return high;
}

/** Half-open query boundaries for the viewer's civil day containing an instant, both in epoch milliseconds. */
export function civilDayRange(epoch: number, timeZone: string): { start: number; end: number } {
  const end = nextCivilDay(epoch, timeZone);
  const format = civilDateFormatter(timeZone);
  const day = civilDay(format, epoch);
  let low = epoch - 48 * 3600_000, high = epoch;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (civilDay(format, middle) === day) high = middle; else low = middle;
  }
  return { start: high, end };
}

/** Half-open epoch-ms boundaries for an ISO date filter. A skipped civil date has an empty range. */
export function civilDateRange(day: string, timeZone: string): { start: number; end: number } {
  const nominal = Date.parse(day + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 10) !== day) {
    throw new RangeError('Expected a Gregorian date in YYYY-MM-DD format.');
  }
  const format = civilDateFormatter(timeZone);
  let low = nominal - 48 * 3600_000, high = nominal + 48 * 3600_000;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (civilDay(format, middle) < day) low = middle; else high = middle;
  }
  return { start: high, end: civilDay(format, high) === day ? nextCivilDay(high, timeZone) : high };
}

const zonedFormatters = new Map<string, Intl.DateTimeFormat>();
export function zonedParts(instant: string | number, timeZone: string): { date: string; minute: number; second: number; offset: number } {
  const epoch = typeof instant === 'number' ? instant : Date.parse(instant);
  let formatter = zonedFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, calendar: 'gregory', era: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    if (zonedFormatters.size >= 64) zonedFormatters.clear();
    zonedFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(epoch);
  const value = (kind: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === kind)!.value;
  const year = value('era') === 'BC' ? 1 - Number(value('year')) : Number(value('year'));
  const yearLabel = year < 0 ? '-' + String(-year).padStart(6, '0') : year > 9999 ? '+' + String(year).padStart(6, '0') : String(year).padStart(4, '0');
  const date = `${yearLabel}-${value('month')}-${value('day')}`, minute = Number(value('hour')) * 60 + Number(value('minute')), second = Number(value('second'));
  const wall = Date.parse(`${date}T${value('hour')}:${value('minute')}:${value('second')}.000Z`);
  return { date, minute, second, offset: wall - Math.floor(epoch / 1000) * 1000 };
}
/** All matching instants, not an arbitrary fold preference. Gaps and ambiguous times require an explicit different choice in the core editor. */
export function wallTimeCandidates(date: string, minute: number, timeZone: string): readonly string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z')) || !Number.isInteger(minute) || minute < 0 || minute >= 1440) return [];
  const wall = Date.parse(`${date}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00.000Z`), offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) offsets.add(zonedParts(wall + hours * 3600_000, timeZone).offset);
  return [...offsets].map(offset => wall - offset).filter(epoch => {
    const p = zonedParts(epoch, timeZone); return p.date === date && p.minute === minute && p.second === 0;
  }).sort((a, b) => a - b).map(epoch => new Date(epoch).toISOString());
}

/** HTML wall-time draft, preserving instant precision while exposing the viewer's civil clock. */
export function wallTimeDraft(epoch: number, timeZone: string): string {
  const { date, minute, second } = zonedParts(epoch, timeZone);
  return date + 'T' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0')
    + ':' + String(second).padStart(2, '0') + '.' + new Date(epoch).toISOString().slice(-4, -1);
}

/** Reject nonexistent or ambiguous wall times. Explicitly offset ISO instants can identify either occurrence. */
export function parseWallTime(value: string, timeZone: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!match) throw new RangeError('Choose a valid date and time.');
  const candidates = wallTimeCandidates(match[1]!, Number(match[2]) * 60 + Number(match[3]), timeZone);
  if (candidates.length !== 1) throw new RangeError(candidates.length ? 'This time occurs twice. Choose an unambiguous time or an explicit UTC offset.' : 'This time does not exist in the selected time zone.');
  return new Date(Date.parse(candidates[0]!) + Number(match[4] ?? 0) * 1000 + Number((match[5] ?? '').padEnd(3, '0'))).toISOString();
}
