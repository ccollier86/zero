import { t } from 'elysia';
import { defineEndpoint, defineRouter } from '../frontend/server/server-extensions';
import { CalendarError } from './error';
import type { CalendarSelfBooking } from './self-booking-contracts';
import type { PublicBookingService } from './self-booking-service';
import { calendarRecord } from './validation';

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
function envelope(request: Request, body: unknown, anonymous: boolean) {
  if (new URL(request.url).search || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
    || Number(request.headers.get('content-length')) > 8192) throw new CalendarError('CALENDAR_INPUT_INVALID');
  const row = calendarRecord(body, anonymous ? ['token', 'input', 'options'] : ['input', 'options']);
  const options = calendarRecord(row.options ?? {}, ['idempotencyKey']);
  return { input: row.input, token: row.token, options: { ...options, signal: request.signal } };
}
export const calendarSelfBookingEndpoints = (['offers', 'status', 'confirm', 'issue', 'revoke', 'pending', 'decide', 'responses'] as const)
  .map(method => defineEndpoint({ method: 'POST', path: '/booking/' + method, body: t.Unknown(), async handler({ zero, body, request }) {
    const booking = zero.calendar?.selfBooking;
    if (!booking) throw new CalendarError('CALENDAR_NOT_READY');
    const input = envelope(request, body, false);
    const result = await dispatch(booking, method, input);
    return Response.json({ result }, { headers });
  } }));

function dispatch(booking: CalendarSelfBooking, method: keyof CalendarSelfBooking, { input, options }: ReturnType<typeof envelope>) {
  if (method === 'pending') {
    calendarRecord(input, []);
    return booking.pending(options);
  }
  // Method and argument positions are selected by this fixed route list;
  // the shared service parses each individual DTO before its first await.
  return booking[method](input as never, options as never);
}
export function calendarPublicBookingRouters(resolve: () => PublicBookingService | undefined) {
  return [defineRouter({ name: 'zero.calendar.booking', prefix: '/api/calendar-public/booking', auth: false,
    endpoints: (['offers', 'confirm', 'status', 'rsvp'] as const).map(method =>
      defineEndpoint({ method: 'POST', path: '/' + method, auth: false, body: t.Unknown(),
        async handler({ body, request }) {
          try {
            const service = resolve();
            if (!service || request.headers.get('origin') !== service.origin
              || request.headers.has('authorization') || request.headers.has('cookie')
              || request.headers.get('x-zero-booking') !== 'v1') throw new CalendarError('CALENDAR_FORBIDDEN');
            const { input, options, token } = envelope(request, body, true);
            const result = await service.submit(method, token, input, options);
            return Response.json({ result }, { headers });
          } catch (error) {
            // No token reflection or differentiation between wrong, expired,
            // superseded, consumed, revoked and no-longer-bindable invitations.
            const code = !(error instanceof CalendarError) || error.outcome === 'unknown' ? 'CALENDAR_OUTCOME_UNKNOWN'
              : ['CALENDAR_BOOKING_CONFLICT', 'CALENDAR_HOLD_EXPIRED', 'CALENDAR_INTENT_CONFLICT', 'CALENDAR_CAPACITY'].includes(error.code)
                ? error.code : 'CALENDAR_NOT_FOUND';
            const status = code === 'CALENDAR_OUTCOME_UNKNOWN' ? 503 : code === 'CALENDAR_NOT_FOUND' ? 404 : code === 'CALENDAR_CAPACITY' ? 429 : 409;
            return Response.json({ code, outcome: error instanceof CalendarError ? error.outcome : 'unknown' }, { status, headers });
          }
        },
      })),
  })];
}
