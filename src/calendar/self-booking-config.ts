import { CalendarError } from './error';
import type { CalendarBookingMode } from './self-booking-contracts';
import { calendarHash, calendarInteger, calendarKey, calendarRecord, calendarText, calendarValue } from './validation';

export interface CalendarBookingIntake {
  /** Public alias mapped to a fixed server-owned scope. */
  readonly id: string;
  readonly tenantId?: string;
  readonly revision: number;
  readonly label: string;
  readonly appointmentType: { readonly id: string; readonly revision: number };
  readonly providers: readonly { readonly alias: string; readonly label: string; readonly resourceId: string }[];
  readonly requiredResourceIds: readonly string[];
  readonly stepMinutes: number;
  readonly noticeMinutes: number;
  readonly horizonDays: number;
  readonly identities: readonly ('member' | 'invitation' | 'approved-guest')[];
  readonly mode: CalendarBookingMode;
  readonly reviewSeconds?: number;
}
export interface CalendarSelfBookingConfig {
  readonly kind: 'calendar-self-booking-v1';
  /** Exact same-origin HTTPS public deployment. No anonymous route when omitted. */
  readonly publicOrigin?: string;
  readonly intakes: readonly CalendarBookingIntake[];
}
export interface CalendarBookingPolicy extends CalendarBookingIntake { readonly policyDigest: string }
export interface ResolvedCalendarSelfBookingConfig extends CalendarSelfBookingConfig {
  readonly intakes: readonly CalendarBookingPolicy[];
}
function invalid(): never { throw new CalendarError('CALENDAR_CONFIG_INVALID'); }
function list(input: unknown, min: number, max: number): unknown[] {
  if (!Array.isArray(input) || input.length < min || input.length > max) return invalid();
  return input;
}
function unique(values: readonly string[]) { if (new Set(values).size !== values.length) invalid(); }
function label(input: unknown) { const value = calendarText(input, 100); return value.trim() === value ? value : invalid(); }

export function resolveCalendarSelfBooking(input: unknown, limits: { maxResources: number; participants: unknown; tenancy: string }): false | ResolvedCalendarSelfBookingConfig {
  if (input === undefined || input === false) return false;
  if (input === true) throw new CalendarError('CALENDAR_NOT_READY');
  const record = calendarRecord(calendarValue(input));
  if (record.kind === undefined) throw new CalendarError('CALENDAR_NOT_READY');
  const r = calendarRecord(record, ['kind', 'intakes', 'publicOrigin']);
  if (r.kind !== 'calendar-self-booking-v1' || !limits.participants) invalid();
  const publicOrigin = r.publicOrigin === undefined ? undefined : calendarText(r.publicOrigin);
  if (publicOrigin !== undefined) {
    const url = new URL(publicOrigin);
    if (url.origin !== publicOrigin || url.protocol !== 'https:') invalid();
  }
  const intakes = list(r.intakes, 1, 32).map(value => {
    const row = calendarRecord(value, ['id', 'tenantId', 'revision', 'label', 'appointmentType', 'providers', 'requiredResourceIds',
      'stepMinutes', 'noticeMinutes', 'horizonDays', 'identities', 'mode', 'reviewSeconds']);
    if ((limits.tenancy === 'multi') !== (row.tenantId !== undefined)) invalid();
    const type = calendarRecord(row.appointmentType, ['id', 'revision']);
    const providers = list(row.providers, 1, 8).map(value => {
      const p = calendarRecord(value, ['alias', 'label', 'resourceId']);
      return Object.freeze({ alias: calendarKey(p.alias, 48), label: label(p.label), resourceId: calendarKey(p.resourceId) });
    });
    const requiredResourceIds = list(row.requiredResourceIds, 0, Math.min(limits.maxResources - 1, 7)).map(value => calendarKey(value)).sort();
    unique(providers.map(p => p.alias));
    unique([...providers.map(p => p.resourceId), ...requiredResourceIds]);
    const identities = list(row.identities, 1, 3).map(value => {
      if (value !== 'member' && (publicOrigin === undefined || value !== 'invitation' && value !== 'approved-guest')) return invalid();
      return value;
    });
    unique(identities);
    const mode = row.mode;
    if (mode !== 'instant' && mode !== 'review-reserved' && mode !== 'review-unreserved') invalid();
    if (mode === 'instant' && row.reviewSeconds !== undefined) invalid();
    const policy: CalendarBookingIntake = { id: calendarKey(row.id, 64), label: label(row.label), revision: calendarInteger(row.revision, 1),
      ...(row.tenantId !== undefined ? { tenantId: calendarKey(row.tenantId) } : {}),
      appointmentType: Object.freeze({ id: calendarKey(type.id), revision: calendarInteger(type.revision, 1) }),
      providers: Object.freeze(providers), requiredResourceIds: Object.freeze(requiredResourceIds),
      stepMinutes: calendarInteger(row.stepMinutes, 5, 1440), noticeMinutes: calendarInteger(row.noticeMinutes, 0, 525600),
      horizonDays: calendarInteger(row.horizonDays, 1, 366), identities: Object.freeze(identities), mode,
      ...(mode === 'instant' ? {} : { reviewSeconds: calendarInteger(row.reviewSeconds, 60, mode === 'review-reserved' ? 900 : 604800) }) };
    if (policy.noticeMinutes >= policy.horizonDays * 1440) invalid();
    return Object.freeze({ ...policy, policyDigest: calendarHash(['calendar.booking.policy.v1', publicOrigin ?? null, policy]) });
  });
  unique(intakes.map(p => p.id));
  return Object.freeze({ kind: r.kind, ...(publicOrigin ? { publicOrigin } : {}), intakes: Object.freeze(intakes) });
}
