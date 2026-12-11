/** Native private transport over the same service facade; no caller-provided scope, actor or command name. */
import { t } from 'elysia';
import { createServerExtensionApp, defineEndpoint, defineRouter, type AnyZeroEndpointDefinition } from '../frontend/server/server-extensions';
import type { ZeroAppRuntime } from '../runtime/zero-app-runtime';
import type { CalendarAppointmentCreateInput, CalendarAppointmentUpdateInput, CalendarDateRangeQuery, CalendarAvailabilityInput, CalendarBlockInput, CalendarBlockRescheduleInput,
  CalendarAppointmentTypeInput, CalendarAppointmentTypeReplacement, CalendarAppointmentTypePageQuery, CalendarResourceTypesInput,
  CalendarLifecyclePolicyInput, CalendarAppointmentTransitionInput, CalendarCancellationOptions,
  CalendarControlOptions, CalendarGrant, CalendarHoldInput, CalendarHoldConfirmationInput, CalendarLocationInput, CalendarLocationPageQuery, CalendarLocationReplacement,
  CalendarRangeQuery, CalendarRequestOptions, CalendarRescheduleInput, CalendarResourcePageQuery, CalendarVisitLocationQuery, CalendarParticipantReference, CalendarAvailabilityPolicyInput,
  CalendarResourceLocationPolicyInput, CalendarOverrideGrantInput, CalendarAppointmentRequestOptions, CalendarAppointmentControlOptions } from './contracts';
import { CalendarError } from './error';
import { ZERO_CALENDAR_SERVICE } from '../runtime/service-keys';
import { calendarPublicBookingRouters, calendarSelfBookingEndpoints } from './self-booking-http';
import { calendarOperationsEndpoints } from './operations-http';
import { calendarHorizonEndpoints } from './series-horizon-http';
import type { CalendarSeriesChangeReview, CalendarSeriesChangeSelection, CalendarTimedSeriesAuthoring } from './series-api';
import { calendarRecord } from './validation';
import { calendarAppointmentStream, calendarAvailabilityStream, calendarBlockStream, calendarHoldStream, calendarLocationStream, calendarResourceStream,
  calendarLocationDetailStream, calendarResourceLocationsStream, calendarTypeStream, calendarTypeDetailStream, calendarResourceTypesStream,
  calendarLifecycleStream, calendarAppointmentTransitionsStream, calendarVisitLocationStream, calendarParticipantDirectoryStream, calendarParticipantsStream, calendarCapabilitiesStream, calendarAvailabilityPolicyStream,
  calendarAppointmentDateStream, calendarResourceLocationPolicyStream, calendarOverrideGrantStream, calendarResourceGrantsStream } from './stream';

const key = t.String({ minLength: 1, maxLength: 128 });
// Query strings stay wire strings through composed native validators; convert
// only after admission instead of relying on a repeated numeric transform.
const pageQuery = { limit: t.Optional(t.String({ pattern: '^(?:[1-9][0-9]?|100)$', maxLength: 3 })), after: t.Optional(key) };
const resourceQuery = { ...pageQuery, locationIds: t.Optional(t.String({ maxLength: 2063 })), regions: t.Optional(t.String({ maxLength: 1039 })) };
const typeQuery = { ...pageQuery, resourceIds: t.Optional(t.String({ maxLength: 2063 })) };
// Optional only in the framework schema so omission reaches our safe calendar
// admission error instead of a framework validation body. The facade requires it.
const visitQuery = { ...pageQuery, resourceIds: t.Optional(t.String({ maxLength: 2063 })),
  startAt: t.Optional(t.String({ maxLength: 32 })), endAt: t.Optional(t.String({ maxLength: 32 })) };
function visitFilters(query: { limit?: string; after?: string; resourceIds?: string; startAt?: string; endAt?: string }): CalendarVisitLocationQuery {
  if (typeof query.resourceIds !== 'string') throw new CalendarError('CALENDAR_INPUT_INVALID');
  if ((query.startAt === undefined) !== (query.endAt === undefined)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return { ...pageFilters(query), resourceIds: query.resourceIds === '' ? [] : query.resourceIds.split(','),
    ...(query.startAt === undefined ? {} : { interval: { startAt: query.startAt, endAt: query.endAt! } }) };
}
function typeFilters(query: { limit?: string; after?: string; resourceIds?: string }): CalendarAppointmentTypePageQuery {
  const { resourceIds, ...page } = query;
  return { ...pageFilters(page), ...(resourceIds === undefined ? {} : { resourceIds: resourceIds === '' ? [] : resourceIds.split(',') }) };
}
function pageFilters(query: { limit?: string; after?: string }): CalendarLocationPageQuery {
  return { ...(query.limit === undefined ? {} : { limit: Number(query.limit) }), ...(query.after === undefined ? {} : { after: query.after }) };
}
function resourceFilters(query: { limit?: string; after?: string; locationIds?: string; regions?: string }): CalendarResourcePageQuery {
  const { locationIds, regions, ...page } = query;
  return { ...pageFilters(page), ...(locationIds === undefined ? {} : { locationIds: locationIds === '' ? [] : locationIds.split(',') }),
    ...(regions === undefined ? {} : { regions: regions === '' ? [] : regions.split(',') }) };
}
function admitPageQuery(request: Request, resource = false): void {
  admitQueryKeys(request, resource ? ['limit', 'after', 'locationIds', 'regions'] : ['limit', 'after']);
}
function admitQueryKeys(request: Request, allowed: readonly string[]): void {
  const seen = new Set<string>();
  // Elysia may normalize away unknown query fields before our handler. Inspect
  // the original key set too, never accepting authored authority or duplicates.
  for (const [name] of new URL(request.url).searchParams) {
    if (!allowed.includes(name) || seen.has(name)) throw new CalendarError('CALENDAR_INPUT_INVALID'); seen.add(name);
  }
}
function attributed(endpoint: AnyZeroEndpointDefinition): AnyZeroEndpointDefinition {
  return { ...endpoint, handler(context) {
    const run = () => endpoint.handler(context);
    return context.zero.logging ? context.zero.logging.run(run) : run();
  } };
}
export async function createCalendarHttp(runtime: ZeroAppRuntime) {
  return createServerExtensionApp({ runtime, name: 'zero.calendar.http', extensions: [defineRouter({ name: 'zero.calendar', prefix: '/api/calendar',
    auth: { user: 'required', credentials: ['session'] }, endpoints: [
      ...calendarSelfBookingEndpoints,
      ...calendarOperationsEndpoints,
      ...calendarHorizonEndpoints,
      defineEndpoint({ method: 'POST', path: '/series', body: t.Unknown(), async handler({ zero, request, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const r = calendarRecord(body, ['series', 'options']);
        const options = calendarRecord(r.options, ['idempotencyKey']);
        return zero.calendar.series.create(r.series as CalendarTimedSeriesAuthoring,
          { idempotencyKey: options.idempotencyKey as string, signal: request.signal });
      } }),
      defineEndpoint({ method: 'POST', path: '/series/reviewChange', body: t.Unknown(), async handler({ zero, request, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const r = calendarRecord(body, ['selection']);
        return zero.calendar.series.reviewChange(r.selection as CalendarSeriesChangeSelection, { signal: request.signal });
      } }),
      defineEndpoint({ method: 'POST', path: '/series/change', body: t.Unknown(), async handler({ zero, request, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const r = calendarRecord(body, ['series', 'review', 'options']);
        if (r.review == null) throw new CalendarError('CALENDAR_INPUT_INVALID');
        const options = calendarRecord(r.options, ['idempotencyKey']);
        return zero.calendar.series.change(r.review as CalendarSeriesChangeReview, r.series as CalendarTimedSeriesAuthoring,
          { idempotencyKey: options.idempotencyKey as string, signal: request.signal });
      } }),
      defineEndpoint({ method: 'GET', path: '/series/receipts/:key', params: t.Object({ key }), async handler({ zero, request, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        return { receipt: await zero.calendar.series.receipt(params.key) };
      } }),
      defineEndpoint({ method: 'GET', path: '/series/:id', params: t.Object({ id: key }), async handler({ zero, request, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        return zero.calendar.series.get(params.id);
      } }),
      ...(['editOne', 'reconcile'] as const).map(action => defineEndpoint({ method: 'POST', path: '/series/children/' + action,
        body: t.Unknown(), async handler({ zero, request, body }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
          const r = calendarRecord(body, ['intent', 'options']);
          const options = calendarRecord(r.options, ['idempotencyKey']);
          return { receipt: await zero.calendar.series[action](r.intent as import('./series-api').CalendarSeriesChildEditIntent,
            { idempotencyKey: options.idempotencyKey as string }) };
        } })),
      ...([false, true] as const).map(live => defineEndpoint({ method: 'GET', path: '/capabilities' + (live ? '/live' : ''), async handler({ zero, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const value = await zero.calendar.capabilities.get();
        return live ? new Response(calendarCapabilitiesStream(zero.calendar, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        }) : value;
      } })),
      ...([false, true] as const).map(live => defineEndpoint({ method: 'GET', path: '/participants' + (live ? '/live' : ''),
        query: t.Object({ ...pageQuery, search: t.Optional(t.String({ maxLength: 100 })) }, { additionalProperties: false }),
        async handler({ zero, query, request }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, ['search', 'limit', 'after']);
          const filters = { ...pageFilters(query), ...(query.search === undefined ? {} : { search: query.search }) };
          const page = await zero.calendar.participants.directory(filters);
          return live ? new Response(calendarParticipantDirectoryStream(zero.calendar, filters, request.signal), {
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
          }) : page;
        },
      })),
      ...(['appointment', 'hold'] as const).flatMap(kind => ([false, true] as const).map(live => defineEndpoint({
        method: 'GET', path: '/' + kind + 's/:id/participants' + (live ? '/live' : ''), params: t.Object({ id: key }),
        async handler({ zero, params, request }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
          const page = await (kind === 'appointment' ? zero.calendar.participants.forAppointment(params.id) : zero.calendar.participants.forHold(params.id));
          return live ? new Response(calendarParticipantsStream(zero.calendar, kind, params.id, request.signal), {
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
          }) : page;
        },
      }))),
      defineEndpoint({ method: 'PUT', path: '/appointments/:id/participants', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const value = calendarRecord(body, ['references', 'options']);
        return zero.calendar.participants.replace(params.id, value.references as CalendarParticipantReference[], value.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/lifecycle', async handler({ zero, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        return zero.calendar.lifecycle.get();
      } }),
      defineEndpoint({ method: 'PUT', path: '/lifecycle', body: t.Unknown(), async handler({ zero, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const r = calendarRecord(body, ['policy', 'options']);
        return zero.calendar.lifecycle.replace(r.policy as CalendarLifecyclePolicyInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/lifecycle/live', async handler({ zero, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); await zero.calendar.lifecycle.get();
        return new Response(calendarLifecycleStream(zero.calendar, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'GET', path: '/types', query: t.Object(typeQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, ['limit', 'after', 'resourceIds']);
        return zero.calendar.types.list(typeFilters(query));
      } }),
      defineEndpoint({ method: 'GET', path: '/types/live', query: t.Object(typeQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, ['limit', 'after', 'resourceIds']);
        const filters = typeFilters(query); await zero.calendar.types.list(filters);
        return new Response(calendarTypeStream(zero.calendar, filters, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'GET', path: '/types/:id', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); return zero.calendar.types.get(params.id);
      } }),
      defineEndpoint({ method: 'GET', path: '/types/:id/live', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); await zero.calendar.types.get(params.id);
        return new Response(calendarTypeDetailStream(zero.calendar, params.id, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'POST', path: '/types', body: t.Unknown(), async handler({ zero, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['type', 'options']);
        return zero.calendar.types.create(r.type as CalendarAppointmentTypeInput, r.options as CalendarRequestOptions);
      } }),
      defineEndpoint({ method: 'PUT', path: '/types/:id', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['type', 'options']);
        return zero.calendar.types.replace(params.id, r.type as CalendarAppointmentTypeReplacement, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/resources/:id/types', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); return zero.calendar.types.forResource(params.id);
      } }),
      defineEndpoint({ method: 'GET', path: '/resources/:id/types/live', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); await zero.calendar.types.forResource(params.id);
        return new Response(calendarResourceTypesStream(zero.calendar, params.id, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'PUT', path: '/resources/:id/types', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['mode', 'typeIds', 'options']);
        return zero.calendar.resources.setAppointmentTypes(params.id, { mode: r.mode, typeIds: r.typeIds } as CalendarResourceTypesInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/visit-locations', query: t.Object(visitQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, ['limit', 'after', 'resourceIds', 'startAt', 'endAt']);
        return zero.calendar.locations.forVisit(visitFilters(query));
      } }),
      defineEndpoint({ method: 'GET', path: '/visit-locations/live', query: t.Object(visitQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, ['limit', 'after', 'resourceIds', 'startAt', 'endAt']);
        const filters = visitFilters(query); await zero.calendar.locations.forVisit(filters);
        return new Response(calendarVisitLocationStream(zero.calendar, filters, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'GET', path: '/locations', query: t.Object(pageQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitPageQuery(request); return zero.calendar.locations.list(pageFilters(query));
      } }),
      defineEndpoint({ method: 'GET', path: '/locations/live', query: t.Object(pageQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitPageQuery(request); const filters = pageFilters(query); await zero.calendar.locations.list(filters);
        return new Response(calendarLocationStream(zero.calendar, filters, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'GET', path: '/locations/:id', params: t.Object({ id: key }), async handler({ zero, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); return zero.calendar.locations.get(params.id);
      } }),
      defineEndpoint({ method: 'GET', path: '/locations/:id/live', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); await zero.calendar.locations.get(params.id);
        return new Response(calendarLocationDetailStream(zero.calendar, params.id, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'POST', path: '/locations', body: t.Unknown(), async handler({ zero, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['location', 'options']);
        return zero.calendar.locations.create(r.location as CalendarLocationInput, r.options as CalendarRequestOptions);
      } }),
      defineEndpoint({ method: 'PUT', path: '/locations/:id', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['location', 'options']);
        return zero.calendar.locations.replace(params.id, r.location as CalendarLocationReplacement, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/resources', query: t.Object(resourceQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitPageQuery(request, true); return zero.calendar.resources.list(resourceFilters(query));
      } }),
      defineEndpoint({ method: 'GET', path: '/resources/live', query: t.Object(resourceQuery, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitPageQuery(request, true); const filters = resourceFilters(query); await zero.calendar.resources.list(filters);
        return new Response(calendarResourceStream(zero.calendar, filters, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'GET', path: '/resources/:id/locations', params: t.Object({ id: key }), async handler({ zero, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); return zero.calendar.locations.forResource(params.id);
      } }),
      ...([false, true] as const).map(live => defineEndpoint({ method: 'GET', path: '/resources/:id/location-policy' + (live ? '/live' : ''),
        params: t.Object({ id: key }), async handler({ zero, params, request }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
          const policy = await zero.calendar.locations.policy.get(params.id);
          return live ? new Response(calendarResourceLocationPolicyStream(zero.calendar, params.id, request.signal), {
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
          }) : policy;
        },
      })),
      defineEndpoint({ method: 'PUT', path: '/resources/:id/location-policy', params: t.Object({ id: key }), body: t.Unknown(),
        async handler({ zero, params, body, request }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
          const value = calendarRecord(body, ['policy', 'options']);
          return zero.calendar.locations.policy.replace(params.id, value.policy as CalendarResourceLocationPolicyInput, value.options as CalendarControlOptions);
        },
      }),
      defineEndpoint({ method: 'GET', path: '/resources/:id/locations/live', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); await zero.calendar.locations.forResource(params.id);
        return new Response(calendarResourceLocationsStream(zero.calendar, params.id, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'PUT', path: '/resources/:id/locations', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['locationIds', 'options']);
        return zero.calendar.resources.setLocations(params.id, r.locationIds as string[], r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/resources', body: t.Unknown(), async handler({ zero, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['resource', 'options']);
        return zero.calendar.resources.create(r.resource as never, r.options as CalendarRequestOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/resources/:id/grants', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['userId', 'grants', 'options']);
        return zero.calendar.resources.setGrants(params.id, r.userId as string, r.grants as CalendarGrant[], r.options as CalendarControlOptions);
      } }),
      ...([false, true] as const).map(live => defineEndpoint({ method: 'GET',
        path: '/resources/:id/grants/:userId' + (live ? '/live' : ''), params: t.Object({ id: key, userId: key }),
        async handler({ zero, params, request }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
          const value = await zero.calendar.resources.getGrants(params.id, params.userId);
          return live ? new Response(calendarResourceGrantsStream(zero.calendar, params.id, params.userId, request.signal), {
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
          }) : value;
        },
      })),
      ...([false, true] as const).map(live => defineEndpoint({ method: 'GET',
        path: '/resources/:id/override-grants/:userId' + (live ? '/live' : ''), params: t.Object({ id: key, userId: key }),
        async handler({ zero, params, request }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
          const value = await zero.calendar.overrides.grants.get(params.id, params.userId);
          return live ? new Response(calendarOverrideGrantStream(zero.calendar, params.id, params.userId, request.signal), {
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
          }) : value;
        },
      })),
      defineEndpoint({ method: 'PUT', path: '/resources/:id/override-grants/:userId', params: t.Object({ id: key, userId: key }), body: t.Unknown(),
        async handler({ zero, params, body, request }) {
          if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
          const value = calendarRecord(body, ['grants', 'options']);
          return zero.calendar.overrides.grants.replace(params.id, params.userId, value.grants as CalendarOverrideGrantInput, value.options as CalendarControlOptions);
        },
      }),
      ...([false, true] as const).map(live => defineEndpoint({ method: 'GET', path: '/availability/:id/policy' + (live ? '/live' : ''), params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const value = await zero.calendar.availability.policy.get(params.id);
        return live ? new Response(calendarAvailabilityPolicyStream(zero.calendar, params.id, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        }) : value;
      } })),
      defineEndpoint({ method: 'PUT', path: '/availability/:id/policy', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); const r = calendarRecord(body, ['policy', 'options']);
        return zero.calendar.availability.policy.replace(params.id, r.policy as CalendarAvailabilityPolicyInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/availability/:id', params: t.Object({ id: key }), async handler({ zero, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); return zero.calendar.availability.get(params.id);
      } }),
      defineEndpoint({ method: 'GET', path: '/availability/:id/live', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY');
        await zero.calendar.availability.get(params.id);
        return new Response(calendarAvailabilityStream(zero.calendar, params.id, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'POST', path: '/availability/:id', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['availability', 'options']);
        return zero.calendar.availability.replace(params.id, r.availability as CalendarAvailabilityInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments/query-dates', body: t.Unknown(), async handler({ zero, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const r = calendarRecord(body, ['query']);
        return zero.calendar.appointments.queryDates(r.query as CalendarDateRangeQuery);
      } }),
      defineEndpoint({ method: 'GET', path: '/appointments/dates/live', query: t.Object({
        resourceIds: t.String({ maxLength: 2063 }), startDate: t.String({ minLength: 10, maxLength: 10 }),
        endDate: t.String({ minLength: 10, maxLength: 10 }), limit: pageQuery.limit,
      }, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, ['resourceIds', 'startDate', 'endDate', 'limit']);
        const filters: CalendarDateRangeQuery = { resourceIds: query.resourceIds === '' ? [] : query.resourceIds.split(','),
          startDate: query.startDate, endDate: query.endDate, ...(query.limit === undefined ? {} : { limit: Number(query.limit) }) };
        await zero.calendar.appointments.queryDates(filters);
        return new Response(calendarAppointmentDateStream(zero.calendar, filters, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      ...(['appointments', 'busy', 'blocks', 'holds'] as const).map(kind => defineEndpoint({ method: 'POST', path: '/' + kind + '/query', body: t.Unknown(), async handler({ zero, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['query']);
        return zero.calendar[kind].query(r.query as CalendarRangeQuery);
      } })),
      ...(['appointments', 'blocks', 'holds'] as const).map(kind => defineEndpoint({ method: 'GET', path: '/' + kind + '/live', query: t.Object({
        resourceIds: t.String({ maxLength: 2063 }), startAt: t.String({ maxLength: 27 }), endAt: t.String({ maxLength: 27 }),
        limit: pageQuery.limit,
      }, { additionalProperties: false }), async handler({ zero, query, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY');
        admitQueryKeys(request, ['resourceIds', 'startAt', 'endAt', 'limit']);
        const range: CalendarRangeQuery = { resourceIds: query.resourceIds === '' ? [] : query.resourceIds.split(','),
          startAt: query.startAt, endAt: query.endAt, ...(query.limit === undefined ? {} : { limit: Number(query.limit) }) };
        await zero.calendar[kind].query(range);
        return new Response((kind === 'appointments' ? calendarAppointmentStream : kind === 'blocks' ? calendarBlockStream : calendarHoldStream)(zero.calendar, range, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } })),
      defineEndpoint({ method: 'GET', path: '/holds/:id', params: t.Object({ id: key }), async handler({ zero, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); return zero.calendar.holds.get(params.id);
      } }),
      defineEndpoint({ method: 'POST', path: '/holds', body: t.Unknown(), async handler({ zero, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['hold', 'options']);
        return zero.calendar.holds.acquire(r.hold as CalendarHoldInput, r.options as CalendarRequestOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/holds/:id/release', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['options']);
        return zero.calendar.holds.release(params.id, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/holds/:id/confirm', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['appointment', 'options']);
        return zero.calendar.holds.confirm(params.id, r.appointment as CalendarHoldConfirmationInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/appointments/:id', params: t.Object({ id: key }), async handler({ zero, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); return zero.calendar.appointments.get(params.id);
      } }),
      defineEndpoint({ method: 'PUT', path: '/appointments/:id', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const value = calendarRecord(body, ['appointment', 'options']);
        return zero.calendar.appointments.update(params.id, value.appointment as CalendarAppointmentUpdateInput, value.options as CalendarAppointmentControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments/review-create', body: t.Unknown(), async handler({ zero, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const value = calendarRecord(body, ['appointment', 'options']);
        return zero.calendar.appointments.reviewCreate(value.appointment as CalendarAppointmentCreateInput, value.options as CalendarRequestOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments/:id/review', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const value = calendarRecord(body, ['patch', 'options']);
        return zero.calendar.appointments.reviewUpdate(params.id, value.patch as CalendarAppointmentUpdateInput, value.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/appointments/:id/transitions', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        return zero.calendar.appointments.transitions(params.id);
      } }),
      defineEndpoint({ method: 'GET', path: '/appointments/:id/transitions/live', params: t.Object({ id: key }), async handler({ zero, params, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); await zero.calendar.appointments.transitions(params.id);
        return new Response(calendarAppointmentTransitionsStream(zero.calendar, params.id, request.signal), {
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' },
        });
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments/:id/clinical', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const r = calendarRecord(body, ['clinical', 'options']);
        return zero.calendar.appointments.setClinical(params.id, r.clinical as import('./clinical-contracts').CalendarClinicalInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments/:id/transition', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []);
        const r = calendarRecord(body, ['transition', 'options']);
        return zero.calendar.appointments.transition(params.id, r.transition as CalendarAppointmentTransitionInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments', body: t.Unknown(), async handler({ zero, body, request }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); admitQueryKeys(request, []); const r = calendarRecord(body, ['appointment', 'options']);
        return zero.calendar.appointments.create(r.appointment as CalendarAppointmentCreateInput, r.options as CalendarAppointmentRequestOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments/:id/reschedule', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['appointment', 'options']);
        return zero.calendar.appointments.reschedule(params.id, r.appointment as CalendarRescheduleInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/appointments/:id/cancel', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['options', 'reason']);
        const options = calendarRecord(r.options, ['idempotencyKey', 'expectedRevision', 'signal']);
        return zero.calendar.appointments.cancel(params.id, { ...options, ...(Object.hasOwn(r, 'reason') ? { reason: r.reason } : {}) } as unknown as CalendarCancellationOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/blocks/:id', params: t.Object({ id: key }), async handler({ zero, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); return zero.calendar.blocks.get(params.id);
      } }),
      defineEndpoint({ method: 'POST', path: '/blocks', body: t.Unknown(), async handler({ zero, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['block', 'options']);
        return zero.calendar.blocks.create(r.block as CalendarBlockInput, r.options as CalendarRequestOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/blocks/:id/reschedule', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['block', 'options']);
        return zero.calendar.blocks.reschedule(params.id, r.block as CalendarBlockRescheduleInput, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'POST', path: '/blocks/:id/cancel', params: t.Object({ id: key }), body: t.Unknown(), async handler({ zero, params, body }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); const r = calendarRecord(body, ['options']);
        return zero.calendar.blocks.cancel(params.id, r.options as CalendarControlOptions);
      } }),
      defineEndpoint({ method: 'GET', path: '/receipts/:key', params: t.Object({ key }), async handler({ zero, params }) {
        if (!zero.calendar) throw new CalendarError('CALENDAR_NOT_READY'); return { receipt: await zero.calendar.receipts.get(params.key) };
      } }),
    ].map(attributed),
  }), ...(runtime.get(ZERO_CALENDAR_SERVICE)?.publicBooking()
    ? calendarPublicBookingRouters(() => runtime.get(ZERO_CALENDAR_SERVICE)?.publicBooking()) : [])] });
}
