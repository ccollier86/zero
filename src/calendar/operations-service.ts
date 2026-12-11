import type { CalendarIntegrationScopedOperatorRequests } from './integration-operator-request-service';
import type { CalendarOperations, CalendarOperationsInspection } from './operations-contracts';

/** The private projection also contains source IDs and transport accounting.
 * Keep only the budgets a scope manager needs to assess intake capacity. */
export function scopedCalendarOperations(operator: CalendarIntegrationScopedOperatorRequests,
  track: <T>(task: Promise<T>) => Promise<T>): CalendarOperations {
  return Object.freeze<CalendarOperations>({
    inspect: options => track((async (): Promise<CalendarOperationsInspection | null> => {
      const current = await operator.inspect(options);
      if (!current) return null;
      const { inspectedAtMs, retained, dispatch, effects, evidenceOwnerRequired, snapshot } = current;
      const rules = current.rules.map(({ ruleId, selection, state, configured, pendingControl, downstream, capacity }) =>
        Object.freeze({ ruleId, selection, state, configured, pendingControl, downstream,
          capacity: capacity && Object.freeze({ activeSchedules: capacity.working.sourceSchedules,
            retainedSchedules: capacity.retained.file.schedules, retainedOccurrences: capacity.retained.file.occurrences }) }));
      return Object.freeze({ inspectedAtMs, retained, dispatch, effects, evidenceOwnerRequired, snapshot, rules: Object.freeze(rules) });
    })()),
    requests: Object.freeze<CalendarOperations['requests']>({ get: (key, options) => track(operator.requests.get(key, options)) }),
    retire: (ruleId, options) => track(operator.retire(ruleId, options)),
    reactivate: (ruleId, options) => track(operator.reactivate(ruleId, options)),
  });
}
