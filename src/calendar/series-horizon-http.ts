/** Fixed routes only; caller identity, scope and native execution never travel in a payload. */
import { t } from 'elysia';
import { defineEndpoint } from '../frontend/server/server-extensions';
import { CalendarError } from './error';
import type { CalendarSeriesHorizonRedriveIntent } from './series-api';
import { calendarKey, calendarRecord, calendarInteger } from './validation';

export const calendarHorizonEndpoints = (['get', 'stop', 'status', 'reconcile', 'stopReceipt', 'redrive', 'redriveReceipt'] as const)
  .map(action => defineEndpoint({ method: 'POST', path: '/series/horizons/' + action, body: t.Unknown(),
    async handler({ zero, request, body }) {
      const horizons = zero.calendar?.series.horizons;
      if (!horizons) throw new CalendarError('CALENDAR_NOT_READY');
      if (new URL(request.url).search) throw new CalendarError('CALENDAR_INPUT_INVALID');
      const signal = request.signal;
      if (action === 'redrive') {
        const r = calendarRecord(body, ['intent', 'idempotencyKey']);
        return { result: await horizons.redrive(r.intent as CalendarSeriesHorizonRedriveIntent,
          { signal, idempotencyKey: calendarKey(r.idempotencyKey) }) };
      }
      if (action === 'stopReceipt' || action === 'redriveReceipt') {
        return { result: await horizons[action](calendarKey(calendarRecord(body, ['key']).key), { signal }) };
      }
      const r = calendarRecord(body, ['seriesId', 'runId', ...(action === 'stop' ?
        ['expectedRunRevision', 'expectedEnrollmentRevision', 'idempotencyKey'] : [])]);
      const id = calendarKey(r.seriesId);
      if (action === 'get') return { result: await horizons.get(id, { signal,
        ...(r.runId === undefined ? {} : { runId: calendarKey(r.runId) }) }) };
      const run = calendarKey(r.runId);
      if (action === 'stop') return { result: await horizons.stop(id, run, { signal,
        idempotencyKey: calendarKey(r.idempotencyKey), expectedEnrollmentRevision: calendarInteger(r.expectedEnrollmentRevision, 1),
        expectedRunRevision: r.expectedRunRevision === null ? null : calendarInteger(r.expectedRunRevision, 1) }) };
      return { result: await horizons[action](id, run, { signal }) };
    },
  }));
