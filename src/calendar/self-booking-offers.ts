/** Search and confirmation share exactly the same typed, whole-resource admission. */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { admitCalendarBookingCandidate } from './booking-admission';
import type { CalendarBookingInvitationOwner } from './booking-invitation-proof';
import type { CalendarReadContext } from './calendar-read-store';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import { eq } from './realm-model';
import type { CalendarBookingPolicy } from './self-booking-config';
import type { CalendarBookingOffer, CalendarBookingOffers, CalendarBookingSearch } from './self-booking-contracts';
import { normalizeCalendarTimedInterval } from './time';
import { calendarHash, calendarInteger, calendarJson } from './validation';

interface SearchContext {
  readonly owner: CalendarBookingInvitationOwner;
  readonly policy: CalendarBookingPolicy;
  readonly timeZone: string;
  readonly principal: string;
  readonly slotKey: string;
  readonly expiresMs?: number;
}
export function bookingUnavailable(): never { throw new CalendarError('CALENDAR_NOT_FOUND'); }
function conflict(): never { throw new CalendarError('CALENDAR_BOOKING_CONFLICT'); }
const iso = (at: number) => new Date(at).toISOString();
const minute = 60_000;
const day = 1440 * minute;
const pageSize = 12;
function typeTiming(context: CalendarReadContext, { owner, policy }: SearchContext) {
  const { id, revision } = policy.appointmentType;
  const current = context.db.get('calendar_types', id);
  if (current?.scope_id !== owner.scopeId || current.revision !== revision) return bookingUnavailable();
  const [row] = context.db.find('_calendar_type_history', { filters: [eq('scope_id', owner.scopeId), eq('type_id', id), eq('type_revision', revision)], limit: 1 });
  if (!row || row.active !== 1) return bookingUnavailable();
  return { duration: calendarInteger(row.duration_minutes, 1, 44640) * minute,
    bufferBeforeMinutes: calendarInteger(row.buffer_before, 0, 1440), bufferAfterMinutes: calendarInteger(row.buffer_after, 0, 1440) };
}
function sign(ctx: SearchContext, start: number, expiry: number, provider: number) {
  const message = calendarJson(['slot.v1', ctx.owner, ctx.policy.policyDigest, ctx.timeZone, ctx.principal, start, expiry, provider]);
  const digest = createHmac('sha256', Buffer.from(ctx.slotKey, 'hex')).update(message).digest('base64url');
  return ['s1', start, expiry, provider, digest].join('.');
}
const blocked = new Set(['CALENDAR_BOOKING_CONFLICT', 'CALENDAR_AVAILABILITY_CONFLICT', 'CALENDAR_TYPE_CONFLICT', 'CALENDAR_VISIT_CONFLICT',
  'CALENDAR_AVAILABILITY_COVERAGE_REQUIRED', 'CALENDAR_SERIES_ACTION_REQUIRED']);

function candidate(context: CalendarReadContext, ctx: SearchContext, type: ReturnType<typeof typeTiming>, now: number, start: number,
  provider: number, exceptHoldId?: string) {
  const { owner, policy, timeZone } = ctx, end = start + type.duration;
  if (start <= now + policy.noticeMinutes * minute || end > now + policy.horizonDays * day || start % (policy.stepMinutes * minute)) return null;
  const interval = normalizeCalendarTimedInterval({ startAt: iso(start), endAt: iso(end), timeZone,
    bufferBeforeMinutes: type.bufferBeforeMinutes, bufferAfterMinutes: type.bufferAfterMinutes });
  // Rotate the any-provider starting point, then try every eligible candidate.
  const offset = parseInt(calendarHash([ctx.principal, start]).slice(0, 8), 16) % policy.providers.length;
  for (let i = 0; i < (provider ? 1 : policy.providers.length); i++) {
    const selected = policy.providers[provider ? provider - 1 : (offset + i) % policy.providers.length];
    if (!selected) return null;
    const resourceIds = [...policy.requiredResourceIds, selected.resourceId].sort();
    const resources = resourceIds.map(id => context.db.get('calendar_resources', id));
    if (resources.some(r => !r || r.scope_id !== owner.scopeId || r.active !== 1)
      || resources.find(r => r?.id === selected.resourceId)?.kind !== 'person') continue;
    try {
      const admitted = admitCalendarBookingCandidate(context, owner.scopeId, { resourceIds, interval, appointmentType: policy.appointmentType },
        { type: true, visit: true, availabilityResourceIds: resourceIds, occupancy: { now,
          ...(exceptHoldId ? { except: { kind: 'hold', id: exceptHoldId } } : {}) } });
      return { resourceIds, revisions: resources.map(r => calendarInteger(r!.revision, 1)), interval,
        appointmentType: admitted.appointmentType!, provider: { alias: selected.alias, label: selected.label } };
    } catch (error) {
      if (!(error instanceof CalendarError && blocked.has(error.code))) throw error;
    }
  }
  return null;
}
export function bookingOffers(context: CalendarReadContext, ctx: SearchContext, search: CalendarBookingSearch): CalendarBookingOffers {
  const { policy } = ctx, now = calendarNow(), step = policy.stepMinutes * minute, type = typeTiming(context, ctx);
  const lower = Math.max(Date.parse(search.from), now + policy.noticeMinutes * minute + 1);
  const upper = now + policy.horizonDays * day - type.duration;
  let start = Math.ceil(lower / step) * step;
  const provider = search.provider === undefined ? 0 : 1 + policy.providers.findIndex(p => p.alias === search.provider);
  if (search.provider !== undefined && !provider) return bookingUnavailable();
  const items: CalendarBookingOffer[] = [];
  // Hard bound the *attempts*, not only the number of results after filtering.
  const max = Math.min(96, Math.floor(192 / (provider ? 1 : policy.providers.length)));
  for (let n = 0; start <= upper && n < max && items.length < pageSize; n++, start += step) {
    let choice: ReturnType<typeof candidate>;
    try { choice = candidate(context, ctx, type, now, start, provider); }
    catch (error) {
      // Sparse recurrence can require a detached compiler turn for each new
      // UTC slab. Return just the already-qualified prefix, never skip the
      // unproved slot. At page start let native admission perform its guarded
      // retry instead of returning a cursor that cannot advance.
      if (n > 0 && error instanceof CalendarError && error.code === 'CALENDAR_SERIES_CHECKING') break;
      throw error;
    }
    if (!choice) continue;
    const expiry = Math.min(ctx.expiresMs ?? Infinity, now + 300_000, start - policy.noticeMinutes * minute);
    if (expiry <= calendarNow()) continue;
    items.push({ slot: sign(ctx, start, expiry, provider), startAt: choice.interval.startAt, endAt: choice.interval.endAt, expiresAt: iso(expiry) });
  }
  return { label: policy.label, timeZone: ctx.timeZone, mode: policy.mode, providers: policy.providers.map(({ alias, label }) => ({ alias, label })),
    items, nextFrom: start <= upper ? iso(start) : null };
}
export function bookingSelection(context: CalendarReadContext, ctx: SearchContext, slot: string) {
  const [, at, until, selected] = slot.split('.');
  const start = calendarInteger(Number(at), 1), expiry = calendarInteger(Number(until), 1), provider = calendarInteger(Number(selected), 0, 8);
  const expected = sign(ctx, start, expiry, provider);
  if (Buffer.byteLength(slot) !== expected.length || !timingSafeEqual(Buffer.from(slot), Buffer.from(expected))) return bookingUnavailable();
  const now = calendarNow();
  if (expiry <= now) throw new CalendarError('CALENDAR_HOLD_EXPIRED');
  return candidate(context, ctx, typeTiming(context, ctx), now, start, provider) ?? conflict();
}
export type BookingChoice = ReturnType<typeof bookingSelection>;
export function reviewSelection(context: CalendarReadContext, ctx: SearchContext, choice: BookingChoice, holdId?: string) {
  const provider = 1 + ctx.policy.providers.findIndex(p => p.alias === choice.provider.alias);
  if (!provider) return conflict();
  const current = candidate(context, ctx, typeTiming(context, ctx), calendarNow(), choice.interval.startMs, provider, holdId);
  if (!current && !holdId) return conflict();
  if (!current || calendarHash(current) !== calendarHash(choice)) throw new CalendarError('CALENDAR_HOLD_STALE');
  return current;
}
