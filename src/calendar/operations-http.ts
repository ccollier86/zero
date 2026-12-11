/** Mounted only under the Guardian-authenticated, attributed Calendar router. */
import { t } from 'elysia';
import { defineEndpoint } from '../frontend/server/server-extensions';
import { CalendarError } from './error';
import type { CalendarOperations, CalendarOperationsSelection } from './operations-contracts';
import { calendarKey, calendarRecord } from './validation';

function admit(operations: CalendarOperations | undefined, request: Request) {
  if (!operations) throw new CalendarError('CALENDAR_NOT_READY');
  if (new URL(request.url).search) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return operations;
}
export const calendarOperationsEndpoints = [
  defineEndpoint({ method: 'GET', path: '/operations', async handler({ zero, request }) {
    const operations = admit(zero.calendar?.operations, request);
    return { inspection: await operations.inspect({ signal: request.signal }) };
  } }),
  defineEndpoint({ method: 'GET', path: '/operations/requests/:requestId',
    params: t.Object({ requestId: t.String({ maxLength: 128 }) }), async handler({ zero, request, params }) {
      const operations = admit(zero.calendar?.operations, request);
      return { receipt: await operations.requests.get(params.requestId, { signal: request.signal }) };
    } }),
  ...(['retire', 'reactivate'] as const).map(action => defineEndpoint({ method: 'POST',
    path: '/operations/rules/:ruleId/' + action, params: t.Object({ ruleId: t.String({ maxLength: 64 }) }), body: t.Unknown(),
    async handler({ zero, request, params, body }) {
      const operations = admit(zero.calendar?.operations, request);
      const row = calendarRecord(body, ['idempotencyKey', 'expected']);
      return operations[action](params.ruleId, { idempotencyKey: calendarKey(row.idempotencyKey),
        expected: row.expected as CalendarOperationsSelection, signal: request.signal });
    } })),
];
