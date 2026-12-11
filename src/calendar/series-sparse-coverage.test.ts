import { expect, test } from 'bun:test';
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import { continuationProvenance } from './recurrence-engine';
import { sparseSeriesOccupancy } from './series-sparse-coverage';
import { calendarHash } from './validation';

test('future slots drain bounded batches and check published engine identity even for warmed proofs', async () => {
  const engine = calendarHash(continuationProvenance());
  const rows = Array.from({ length: 17 }, (_, index) => ({
    series_id: String(index), nominal_until: '2031-02-01', completion: 'nominal-range-complete',
    engine_generation: engine, before_minutes: 0, after_minutes: 0,
    recurrence: JSON.stringify({ kind: 'timed-local-v1', localStart: '2031-01-01T10:' + String(index).padStart(2, '0') + ':00.000',
      timeZone: 'UTC', durationMilliseconds: 60_000, fold: 'earlier', rule: { frequency: 'yearly', interval: 1, end: { kind: 'never' } } }),
  }));
  const context = { database: { query: (sql: string) => sql.includes('sqlite_schema')
    ? { get: () => ({ present: 1 }) } : { all: () => rows } } } as unknown as DatabaseReadQueryContext;
  const check = (date: string, days = 1) => sparseSeriesOccupancy(context, {
    scopeId: 'application', resourceIds: ['office'], nowMs: 1, occupiedStartMs: Date.parse(date),
    occupiedEndMs: Date.parse(date) + days * 86_400_000,
  });
  for (let batch = 0; batch < 3; batch++) {
    expect(check('2031-06-01', 31)).toBe('checking');
    await Promise.resolve();
  }
  expect(check('2031-06-01', 31)).toBe(false);
  rows[0]!.engine_generation = 'unknown';
  expect(() => check('2031-06-01', 31)).toThrow(expect.objectContaining({ code: 'CALENDAR_TIME_RULES_UNAVAILABLE' }));
  expect(check('2031-01-10')).toBe(false);
});
