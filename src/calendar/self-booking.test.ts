/** Real session admission, service, signed writer and managed schema. Memory-only
 * lease/IPC and recipient directory; no listener, account, mail or disk fixture. */
import { expect, spyOn, test } from 'bun:test';
import { Elysia } from 'elysia';
import { createAuthPlugin } from '../auth/auth.plugin';
import { ZERO_CALENDAR_SERVICE, ZERO_OBSERVABILITY_RUNTIME } from '../runtime/service-keys';
import { MemoryEventStore } from '../observability/memory-event-store';
import { ZeroAppRuntime } from '../runtime/zero-app-runtime';
import { createCalendarHttp } from './http';
import { createCalendarPublicBookingClient } from '../frontend/client/self-booking-client';
import { CalendarError } from './error';
import { managedCalendarRealm } from './managed-realm';
import { memoryCalendarServiceFixture } from './test-support/memory-service-fixture';
import { calendarHash } from './validation';
import type { CalendarBookingIntake } from './self-booking-config';
import type { CalendarBookingMode } from './self-booking-contracts';

const options = (idempotencyKey: string) => ({ idempotencyKey });
const principal = calendarHash(['staff', 'session', null, 'web', null]);
const id = (key: string) => calendarHash(['application', principal, key]);
const origin = 'https://booking.example.test';
function policy(mode: CalendarBookingMode): CalendarBookingIntake {
  return { id: mode, revision: 1, label: 'Initial consultation', appointmentType: { id: id('type'), revision: 1 },
    providers: [{ alias: 'a', label: 'Provider A', resourceId: id('a') }, { alias: 'b', label: 'Provider B', resourceId: id('b') }],
    requiredResourceIds: [id('room')], stepMinutes: 30, noticeMinutes: 10, horizonDays: 2, identities: ['member', 'invitation', 'approved-guest'],
    mode, ...(mode === 'instant' ? {} : { reviewSeconds: 300 }) };
}
const recipient = { kind: 'guardian-user' as const, userId: 'member' };
const search = (intakeId = 'instant', offset = 3600000) => ({ intakeId, from: new Date(Date.now() + offset).toISOString() });
const invitation = { intakeId: 'instant', ttlSeconds: 3600, recipient, verifiedContact: true as const };
const selection = (slot: string, intakeId = 'instant') => ({ intakeId, slot, consent: true as const });
async function fixture() {
  let allowed = true;
  const f = memoryCalendarServiceFixture({ realm: managedCalendarRealm, tenancy: 'single',
    participantDirectory: {
      list() { throw new Error(); }, resolve(_, refs) { return refs.map(ref => ({ ref, availability: 'available', name: 'Synthetic' })); }, subscribe() { return () => {}; },
      assertBindable(scope, refs) {
        if (!allowed || scope.scopeId !== 'application' || refs.some(ref => !['member', 'other', 'third'].includes(ref.userId)))
          throw new CalendarError('CALENDAR_NOT_FOUND');
      },
    },
    config: { participants: { userEligibility: 'user' }, selfBooking: { kind: 'calendar-self-booking-v1', publicOrigin: origin,
      intakes: [policy('instant'), policy('review-reserved'), policy('review-unreserved'),
        { ...policy('instant'), id: 'race', requiredResourceIds: [] }] } } });
  try {
    const staff = f.session('staff', { manager: true }), member = f.session('member');
    for (const key of ['a', 'b', 'room']) {
      const resource = await staff.api.resources.create({ kind: key === 'room' ? 'room' : 'person', label: 'private-' + key, timeZone: 'UTC' }, options(key));
      expect(resource.id).toBe(id(key));
    }
    const type = await staff.api.types.create({ label: 'Private appointment', durationMinutes: 30,
      bufferBeforeMinutes: 5, bufferAfterMinutes: 5, colorKey: null }, options('type'));
    expect(type.id).toBe(id('type'));
    return { ...f, staff, member, manager: staff.api.selfBooking!, booking: member.api.selfBooking!,
      allow(value: boolean) { allowed = value; }, visitor: f.service.publicBooking()!, rows: (table: string) => f.sourceRows(staff.scope, table) };
  } catch (err) { await f.close(); throw err; }
}

test('member offers admit actual free provider + room and pin subject, consent, capacity, policy and receipt', async () => {
  const f = await fixture();
  try {
    const { booking, manager } = f;
    await expect(booking.pending()).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    const offers = await booking.offers(search());
    expect(offers.items.length).toBeGreaterThan(1);
    expect(JSON.stringify(offers)).not.toContain('private');
    expect(JSON.stringify(offers)).not.toContain(id('a'));
    const item = offers.items[0]!;
    await f.staff.api.blocks.create({ title: 'private reason', resourceIds: [id('a')], timeZone: 'UTC',
      startAt: item.startAt, endAt: item.endAt }, options('block'));
    const submit = selection(item.slot);
    await expect(booking.confirm({ ...submit, consent: false } as never, options('test'))).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
    await expect(booking.confirm({ ...submit, intakeId: 'review-reserved' }, options('bad'))).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    const receipt = await booking.confirm(submit, options('first'));
    expect(receipt).toMatchObject({ requestId: 'first', status: 'confirmed', provider: { alias: 'b' } });
    expect(await booking.confirm(submit, options('first'))).toEqual(receipt);
    expect(await booking.status({ intakeId: 'instant', requestId: 'first' })).toEqual(receipt);
    await expect(booking.confirm(selection(offers.items[1]!.slot), options('first'))).rejects.toMatchObject({ code: 'CALENDAR_INTENT_CONFLICT' });
    await expect(booking.confirm(submit, options('second'))).rejects.toMatchObject({ code: 'CALENDAR_BOOKING_CONFLICT' });
    expect(f.rows('_calendar_reservations').map(r => r.resource_id).sort()).toEqual([id('b'), id('room')].sort());
    expect(f.rows('calendar_appointments')).toHaveLength(1);
    expect(await manager.pending()).toHaveLength(0);
  } finally { await f.close(); }
}, 45000);

test('three concurrent any-provider selections bind two distinct people; the third cannot overbook', async () => {
  const f = await fixture();
  try {
    const visitors = [f.booking, f.session('other').api.selfBooking!, f.session('third').api.selfBooking!];
    const input = search('race');
    const offers = await Promise.all(visitors.map(async visitor => (await visitor.offers(input)).items[0]!));
    expect(new Set(offers.map(o => o.startAt)).size).toBe(1);
    await expect(visitors[1]!.confirm(selection(offers[0]!.slot, 'race'), options('swapped')))
      .rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    const submit = (index: number) => visitors[index]!.confirm(selection(offers[index]!.slot, 'race'), options('same-key'));
    const results = await Promise.allSettled(visitors.map((_, index) => submit(index)));
    const winners = results.flatMap((result, index) => result.status === 'fulfilled' ? [{ index, receipt: result.value }] : []);
    expect(winners.map(w => w.receipt.provider.alias).sort()).toEqual(['a', 'b']);
    expect(results.filter(r => r.status === 'rejected')).toMatchObject([{ reason: { code: 'CALENDAR_BOOKING_CONFLICT' } }]);
    for (const { index, receipt } of winners) expect(await submit(index)).toEqual(receipt);
    expect(f.rows('_calendar_reservations').map(r => r.resource_id).sort()).toEqual([id('a'), id('b')].sort());
    expect(f.rows('calendar_appointments')).toHaveLength(2);
  } finally { await f.close(); }
}, 45000);

test('an expired slot cannot consume a live invitation, a receipt or any capacity', async () => {
  const f = await fixture();
  try {
    const { token } = await f.manager.issue(invitation, options('offer-expiry'));
    const offers = () => f.visitor.submit('offers', token, search(), {}) as ReturnType<typeof f.booking.offers>;
    const first = (await offers()).items[0]!;
    const submit = (slot: string) => f.visitor.submit('confirm', token, selection(slot), options('same-key'));
    const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(first.expiresAt));
    try {
      await expect(submit(first.slot)).rejects.toMatchObject({ code: 'CALENDAR_HOLD_EXPIRED' });
      expect(f.rows('_calendar_reservations')).toHaveLength(0);
      expect(f.rows('calendar_appointments')).toHaveLength(0);
      expect(await f.visitor.submit('status', token, { intakeId: 'instant', requestId: 'same-key' }, {})).toBeNull();
      const next = (await offers()).items[0]!;
      expect(next.slot).not.toBe(first.slot);
      expect(await submit(next.slot)).toMatchObject({ status: 'confirmed' });
      expect(f.rows('calendar_appointments')).toHaveLength(1);
    } finally { clock.mockRestore(); }
  } finally { await f.close(); }
}, 45000);

test('native visitor POST and public SDK omit credentials and exchange only a scoped approved-guest proof', async () => {
  const f = await fixture(), runtime = new ZeroAppRuntime('synthetic-booking-memory');
  try {
    runtime.set(ZERO_CALENDAR_SERVICE, f.service);
    const events = new MemoryEventStore({ maxEvents: 10 });
    runtime.set(ZERO_OBSERVABILITY_RUNTIME, { config: { console: false, store: events }, sink: events, store: events });
    const app = new Elysia().use(createAuthPlugin({ db: f.system, runtime, bootstrap: 'public', registration: { mode: 'public' }, tenancy: 'single' }))
      .use(await createCalendarHttp(runtime)).compile();
    const { token } = await f.manager.issue({ ...invitation, recipient: { kind: 'approved-guest', reference: calendarHash('synthetic-handle') } }, options('guest'));
    const body = { token, input: search(), options: {} };
    const post = (path: string, extra: Record<string, string> = {}) => app.handle(new Request(origin + path, {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'X-Zero-Booking': 'v1', Origin: origin, ...extra } }));
    expect((await post('/api/calendar/booking/offers')).status).toBe(401);
    expect((await post('/api/calendar-public/booking/offers', { Origin: 'https://other.example.test' })).status).toBe(404);
    expect((await post('/api/calendar-public/booking/offers?proof=forged')).status).toBe(404);
    const network = spyOn(globalThis, 'fetch').mockImplementation((async (path: string, init: RequestInit) => {
      expect(init.credentials).toBe('omit');
      expect(init.redirect).toBe('error');
      expect(path).not.toContain(token!);
      const response = await app.handle(new Request(origin + path, { ...init, headers: { ...init.headers, Origin: origin } }));
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('cache-control')).toContain('no-store');
      return response;
    }) as typeof fetch);
    try {
      const client = createCalendarPublicBookingClient(token!);
      const offers = await client.offers(search());
      const booked = await client.confirm(selection(offers.items[0]!.slot), options('book'));
      expect(booked.status).toBe('confirmed');
      expect(await client.status({ intakeId: 'instant', requestId: 'book' })).toEqual(booked);
      expect(f.rows('_calendar_appointment_participant_bindings')).toHaveLength(0);
      await expect(client.offers(search())).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    } finally { network.mockRestore(); }
  } finally { try { await runtime.dispose(); } finally { await f.close(); } }
}, 45000);

test('reserved review blocks canonical competitors; rejection frees capacity and unreserved review rechecks it', async () => {
  const f = await fixture();
  try {
    const { booking, manager } = f;
    const reserved = 'review-reserved', unreserved = 'review-unreserved';
    const offer = (await booking.offers(search(reserved))).items[0]!;
    const request = selection(offer.slot, reserved);
    const result = await booking.confirm(request, options('pending'));
    expect(result).toMatchObject({ status: 'pending-review', capacity: 'reserved' });
    expect(f.rows('calendar_appointments')).toHaveLength(0);
    const block = () => f.staff.api.blocks.create({ title: 'meeting', resourceIds: [id('room')], timeZone: 'UTC',
      startAt: offer.startAt, endAt: offer.endAt }, options('room-block'));
    await expect(block()).rejects.toMatchObject({ code: 'CALENDAR_BOOKING_CONFLICT' });
    const hold = f.rows('calendar_holds')[0]!;
    await expect(f.staff.api.holds.release(String(hold.id), { expectedRevision: 1, idempotencyKey: 'release-without-review' }))
      .rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    expect(await booking.status({ intakeId: reserved, requestId: 'pending' })).toMatchObject({ status: 'pending-review', capacity: 'reserved' });
    const [review] = await manager.pending();
    const decision = { reviewId: review!.reviewId, decision: 'reject' as const };
    expect(await manager.decide(decision, options('decline'))).toMatchObject({ status: 'rejected', capacity: 'released' });
    expect(await manager.decide(decision, options('decline'))).toMatchObject({ status: 'rejected' });
    const next = (await booking.offers({ intakeId: unreserved, from: offer.startAt })).items[0]!;
    expect(next.startAt).toBe(offer.startAt);
    expect(await booking.confirm(selection(next.slot, unreserved), options('another')))
      .toMatchObject({ status: 'pending-review', capacity: 'unreserved' });
    await block();
    const [latest] = await manager.pending();
    await expect(manager.decide({ reviewId: latest!.reviewId, decision: 'approve' }, options('approve')))
      .rejects.toMatchObject({ code: 'CALENDAR_BOOKING_CONFLICT' });
    const clock = spyOn(Date, 'now').mockReturnValue(Date.now() + 300001);
    try {
      expect(await booking.status({ intakeId: unreserved, requestId: 'another' })).toMatchObject({ status: 'expired' });
      expect(await manager.pending()).toHaveLength(0);
    } finally { clock.mockRestore(); }
    const fresh = (await booking.offers(search(reserved, 10800000))).items[0]!;
    await booking.confirm(selection(fresh.slot, reserved), options('fresh'));
    const current = (await manager.pending()).find(item => item.requestId === 'fresh')!;
    f.allow(false);
    await expect(manager.decide({ reviewId: current.reviewId, decision: 'approve' }, options('latest')))
      .rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    f.allow(true);
    expect(await manager.decide({ reviewId: current.reviewId, decision: 'approve' }, options('latest'))).toMatchObject({ status: 'confirmed' });
    expect(f.rows('calendar_appointments')).toHaveLength(1);
  } finally { await f.close(); }
}, 45000);

test('verified invitations are scoped, revocable and single-use. Responses never grant calendar rights', async () => {
  const f = await fixture();
  try {
    const { booking, manager, visitor } = f;
    await expect(booking.issue(invitation, options('user-issue'))).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    const first = await manager.issue(invitation, options('first'));
    expect(first.token).toBeString();
    expect((await manager.issue(invitation, options('first'))).token).toBeNull();
    const second = await manager.issue(invitation, options('second'));
    await expect(visitor.submit('offers', first.token, search(), {})).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    expect(await manager.revoke({ invitationId: second.invitationId }, options('revoke'))).toMatchObject({ state: 'revoked' });
    await expect(visitor.submit('offers', second.token, search(), {})).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    const { token } = await manager.issue(invitation, options('valid'));
    await expect(visitor.submit('offers', token, search('review-reserved'), {})).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    const response = await visitor.submit('offers', token, search(), {}) as Awaited<ReturnType<typeof booking.offers>>;
    const submit = selection(response.items[0]!.slot);
    f.allow(false);
    await expect(visitor.submit('confirm', token, submit, options('submit'))).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    f.allow(true);
    const result = await visitor.submit('confirm', token, submit, options('submit'));
    expect(result).toMatchObject({ status: 'confirmed' });
    expect(await visitor.submit('confirm', token, submit, options('submit'))).toEqual(result);
    await expect(visitor.submit('confirm', token, submit, options('other'))).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    expect(JSON.stringify(f.rows('_calendar_booking_invitation_ledger'))).not.toContain(token!);
    const appointmentId = String(f.rows('calendar_appointments')[0]!.id);
    const rsvp = await manager.issue({ ...invitation, appointment: { id: appointmentId, revision: 1 } }, options('rsvp'));
    await expect(visitor.submit('offers', rsvp.token, search(), {})).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    expect(await visitor.submit('rsvp', rsvp.token, { intakeId: 'instant', answer: 'accepted' }, options('respond')))
      .toEqual({ requestId: 'respond', answer: 'accepted' });
    expect(await manager.responses({ appointmentId })).toEqual([{ revision: 1, userId: 'member', answer: 'accepted' }]);
    await expect(f.member.api.appointments.get(appointmentId)).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
  } finally { await f.close(); }
}, 45000);
