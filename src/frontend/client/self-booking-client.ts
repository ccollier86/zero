/** Two deliberately disjoint transports: normal scoped session vs. one anonymous
 * proof. Neither a token nor a slot ever appears in a URL or error message. */
import type { CalendarReadOptions, CalendarRequestOptions } from '../../calendar/contracts';
import type { CalendarBookingOffers, CalendarBookingOutcome, CalendarBookingReview, CalendarBookingVisitor,
  CalendarPublicBooking, CalendarSelfBooking } from '../../calendar/self-booking-contracts';
import { calendarFailureDetails, calendarMutationFailure, CalendarReadError } from './calendar-mutation';

type Method = keyof CalendarSelfBooking | 'rsvp';
type Options = CalendarRequestOptions | CalendarReadOptions;
type Call = (path: string, method?: string, body?: unknown, signal?: AbortSignal, dispatched?: () => void) => Promise<unknown>;
function invalid(): never { throw new TypeError('Invalid booking data.'); }
function record(value: unknown, fields: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length
    || fields.some(field => !Object.hasOwn(value, field))) return invalid();
  return value as Record<string, unknown>;
}
function entries(value: unknown, max: number): unknown[] { return Array.isArray(value) && value.length <= max ? value : invalid(); }
function label(value: unknown, limit = 128) { return typeof value === 'string' && value && value.length <= limit ? value : invalid(); }
function key(value: unknown) { return /^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/.test(label(value)) ? value as string : invalid(); }
function instant(value: unknown) { return new Date(label(value)).toISOString() === value ? value as string : invalid(); }
function provider(value: unknown) {
  const row = record(value, ['alias', 'label']);
  return { alias: key(row.alias), label: label(row.label) };
}
function offers(value: unknown): CalendarBookingOffers {
  const r = record(value, ['label', 'timeZone', 'mode', 'items', 'providers', 'nextFrom']);
  if (r.mode !== 'instant' && r.mode !== 'review-reserved' && r.mode !== 'review-unreserved') return invalid();
  return { label: label(r.label), timeZone: label(r.timeZone), mode: r.mode, nextFrom: r.nextFrom === null ? null : instant(r.nextFrom),
    providers: entries(r.providers, 8).map(provider), items: entries(r.items, 12).map(item => {
      const v = record(item, ['slot', 'startAt', 'endAt', 'expiresAt']);
      if (instant(v.startAt) >= instant(v.endAt) || !/^s1\.\d+\.\d+\.[0-8]\.[a-zA-Z0-9_-]{43}$/.test(label(v.slot))) return invalid();
      return { slot: label(v.slot), startAt: instant(v.startAt), endAt: instant(v.endAt), expiresAt: instant(v.expiresAt) };
    }) };
}
function outcome(value: unknown, expected?: string): CalendarBookingOutcome {
  const r = record(value, ['requestId', 'status', 'capacity', 'provider', 'startAt', 'endAt', 'expiresAt']);
  const { status, capacity } = r;
  if (expected && r.requestId !== expected || status !== 'confirmed' && status !== 'pending-review' && status !== 'expired' && status !== 'rejected'
    || capacity !== 'reserved' && capacity !== 'unreserved' && capacity !== 'released'
    || (status === 'pending-review') !== (r.expiresAt !== null) || status === 'confirmed' && capacity !== 'reserved'
    || (status === 'expired' || status === 'rejected') !== (capacity === 'released') || instant(r.startAt) >= instant(r.endAt)) return invalid();
  return { requestId: key(r.requestId), status, capacity, provider: provider(r.provider), startAt: instant(r.startAt),
    endAt: instant(r.endAt), expiresAt: r.expiresAt === null ? null : instant(r.expiresAt) };
}
function pending(value: unknown): CalendarBookingReview[] {
  return entries(value, 50).map(item => {
    const { reviewId, recipient, intakeId, recipientLabel, ...rest } = item as Record<string, unknown>;
    const result = outcome(rest);
    if (result.status !== 'pending-review') return invalid();
    const subject = recipient as Record<string, unknown>;
    // Match Guardian's bounded first-name + separator + last-name presentation.
    return { ...result, reviewId: key(reviewId), intakeId: key(intakeId), recipientLabel: label(recipientLabel, 241),
      recipient: subject.kind === 'guardian-user' ? { kind: subject.kind, userId: key(record(subject, ['kind', 'userId']).userId) }
        : subject.kind === 'approved-guest' ? { kind: subject.kind, reference: key(record(subject, ['kind', 'reference']).reference) } : invalid() };
  });
}
function answer(value: unknown) { return value === 'accepted' || value === 'declined' ? value : invalid(); }
function bearer(value: unknown) {
  return typeof value === 'string' && /^zcbi1_[a-zA-Z0-9_-]{43}$/.test(value) ? value : invalid();
}
function transport(call: Call) {
  return async function submit<T>(method: Method, input: unknown, opts: Options | undefined, parse: (value: unknown, id: string) => T): Promise<T> {
    const mutation = ['confirm', 'issue', 'revoke', 'decide', 'rsvp'].includes(method);
    const id = mutation ? key((opts as CalendarRequestOptions)?.idempotencyKey) : '';
    let dispatched = false;
    try {
      const raw = await call('/booking/' + method, 'POST', { input, options: mutation ? { idempotencyKey: id } : {} }, opts?.signal, () => { dispatched = true; });
      return parse(record(raw, ['result']).result, id);
    } catch (error) {
      if (mutation && dispatched) throw calendarMutationFailure(error, id);
      if (error instanceof Error && error.name === 'AbortError') throw error;
      const { code, status } = calendarFailureDetails(error); throw new CalendarReadError(code, status);
    }
  };
}
function visitor(submit: ReturnType<typeof transport>): CalendarBookingVisitor {
  return {
    offers: (input, opts) => submit('offers', input, opts, offers),
    confirm: (input, opts) => submit('confirm', input, opts, outcome),
    status: (input, opts) => {
      const expected = key(input.requestId);
      return submit('status', input, opts, value => value === null ? null : outcome(value, expected));
    },
  };
}
export function createCalendarSelfBookingClient(call: Call) {
  const submit = transport(call);
  return Object.freeze<CalendarSelfBooking>({
    ...visitor(submit),
    issue: (input, opts) => submit('issue', input, opts, (value, requestId) => {
      const r = record(value, ['requestId', 'invitationId', 'expiresAt', 'token']);
      if (requestId !== r.requestId) return invalid();
      return { requestId, invitationId: key(r.invitationId), expiresAt: instant(r.expiresAt), token: r.token === null ? null : bearer(r.token) };
    }),
    revoke: (input, opts) => {
      const invitationId = key(input.invitationId);
      return submit('revoke', input, opts, (value, requestId) => {
        const r = record(value, ['requestId', 'invitationId', 'state']);
        if (requestId !== r.requestId || invitationId !== r.invitationId || r.state !== 'revoked') return invalid();
        return { requestId, invitationId, state: 'revoked' as const };
      });
    },
    pending: opts => submit('pending', {}, opts, pending),
    decide: (input, opts) => submit('decide', input, opts, outcome),
    responses: (input, opts) => submit('responses', input, opts, value => entries(value, 100).map(entry => {
      const r = record(entry, ['userId', 'revision', 'answer']);
      if (!Number.isSafeInteger(r.revision) || Number(r.revision) < 1) return invalid();
      return { userId: key(r.userId), revision: Number(r.revision), answer: answer(r.answer) };
    })),
  });
}
/** Relative URL only. Do not attach the authenticated SDK, retry middleware or an alternate server. */
export function createCalendarPublicBookingClient(token: string): CalendarPublicBooking {
  const proof = bearer(token);
  const submit = transport(async (path, method, body, signal, dispatched) => {
    const json = JSON.stringify({ ...body as object, token: proof });
    signal?.throwIfAborted(); dispatched?.();
    const response = await fetch('/api/calendar-public' + path, { method, credentials: 'omit', cache: 'no-store',
      mode: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json', 'X-Zero-Booking': 'v1' },
      body: json, signal });
    const result = await response.json();
    if (!response.ok) throw { status: response.status, body: result };
    return result;
  });
  return Object.freeze<CalendarPublicBooking>({
    ...visitor(submit),
    rsvp: (input, opts) => {
      const expected = answer(input.answer);
      return submit('rsvp', input, opts, (value, requestId) => {
        const r = record(value, ['requestId', 'answer']);
        if (r.requestId !== requestId || r.answer !== expected) return invalid();
        return { requestId, answer: expected };
      });
    },
  });
}
