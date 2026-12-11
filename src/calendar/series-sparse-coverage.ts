/** Actor-local memo of deterministic compiler output, never cached authority
 * or availability. Every attempt first re-reads current resource obligations,
 * publication and frontier, then checks live reservations and exceptions. */
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import { CalendarError } from './error';
import { calendarHash } from './validation';
import { compareCalendarRecurrenceDates as compare, continuationProvenance, calendarRecurrenceTraversal, materializeCalendarRecurrence,
  type CalendarTimedRecurrenceSource } from './recurrence-engine';
import type { CalendarSeriesOccupancyInput } from './series-occupancy';
import { obligations } from './series-sparse-schema';
import { calendarSeriesCoverageNominalEnvelope } from './series-coverage-geometry';

const day = 86_400_000;
const proofs = new Map<string, readonly [number, number][] | null>();
const queued = new Set<string>();
const unavailable = () => { throw new CalendarError('CALENDAR_NOT_READY'); };
type Obligation = {
  series_id: string; generation_id: string; nominal_until: string; completion: string;
  engine_generation: string; recurrence: string; before_minutes: number; after_minutes: number;
};
function intervals(row: Obligation, startMs: number, endMs: number, currentEngine: () => string) {
  // Round outward to reduce repeated work across adjacent search slots.
  const source = JSON.parse(row.recurrence) as CalendarTimedRecurrenceSource;
  const fromMs = Math.floor(startMs / day) * day;
  const untilMs = Math.ceil(endMs / day) * day;
  const range = calendarSeriesCoverageNominalEnvelope({ fromMs, untilMs }, {
    durationMilliseconds: source.durationMilliseconds, bufferBeforeMinutes: row.before_minutes, bufferAfterMinutes: row.after_minutes,
  });
  if (!range || compare(range.until, row.nominal_until) <= 0 || compare(range.until, source.localStart.slice(0, 10)) <= 0) return false;
  const from = compare(range.from, row.nominal_until) < 0 ? row.nominal_until : range.from;
  const engine = row.engine_generation;
  if (currentEngine() !== engine) throw new CalendarError('CALENDAR_TIME_RULES_UNAVAILABLE');
  const key = JSON.stringify([engine, row.recurrence, row.before_minutes, row.after_minutes, from, range.until]);
  const known = proofs.get(key);
  if (known === null) return unavailable();
  if (known) return known.some(([a, b]) => a < endMs && b > startMs);
  if (!queued.has(key)) {
    if (queued.size >= 16) return 'checking' as const;
    queued.add(key);
    // Fabric's synchronous read/command has ended (and rolled back on a miss)
    // before this runs. No SQLite handles or customer detail leave the request.
    const before = row.before_minutes, after = row.after_minutes;
    queueMicrotask(() => {
      let result: readonly [number, number][] | null = null;
      try {
        const traversal = calendarRecurrenceTraversal(source);
        if (calendarHash(traversal.engine) !== engine) return;
        const page = materializeCalendarRecurrence({ ...source, range: { from, until: range.until }, limit: 100 });
        traversal.assertCurrent();
        if (!page.truncated && page.coverage.until === range.until && page.coverage.from === from) {
          result = page.occurrences.map(item => [Date.parse(item.startAt) - before * 60_000, Date.parse(item.endAt) + after * 60_000]);
          if (result.some(([a,b]) => !Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a >= b)) result = null;
        }
      } catch { /* Unsupported time rules never prove absence. */ }
      finally {
        queued.delete(key);
        // A maximal admission can require two slabs for 256 partitions.
        if (proofs.size >= 1024) proofs.delete(proofs.keys().next().value!);
        proofs.set(key, result);
      }
    });
  }
  return 'checking' as const;
}

export function sparseSeriesOccupancy(context: DatabaseReadQueryContext, input: CalendarSeriesOccupancyInput) {
  const db = context.database;
  if (!db.query('SELECT 1 AS present FROM main.sqlite_schema WHERE type=\'table\' AND name=? LIMIT 1').get(obligations)) return false;
  const rows = db.query<Obligation>(`SELECT o.series_id,o.generation_id,r.nominal_until,p.completion,g.engine_generation,
      json_extract(g.authoring_json,'$.recurrence') AS recurrence,
      json_extract(g.authoring_json,'$.template.bufferBeforeMinutes') AS before_minutes,
      json_extract(g.authoring_json,'$.template.bufferAfterMinutes') AS after_minutes
    FROM ${obligations} o
    LEFT JOIN calendar_series s ON s.id=o.series_id AND s.scope_id=o.scope_id AND s.published_generation_id=o.generation_id
    LEFT JOIN _calendar_series_generations g ON g.id=s.published_generation_id AND g.series_id=s.id
    LEFT JOIN _calendar_series_horizon_due d ON d.id=s.id AND d.scope_id=o.scope_id
    LEFT JOIN _calendar_series_continuation_heads h ON h.id=d.head_id AND h.revision=d.head_revision AND h.series_id=s.id
      AND h.source_publication_id=s.published_publication_id AND h.generation_id=g.id AND h.engine_generation=g.engine_generation
    LEFT JOIN _calendar_series_runs r ON r.id=h.run_id AND r.generation_id=g.id AND r.series_id=s.id AND r.engine_generation=g.engine_generation
    LEFT JOIN _calendar_series_run_progress p ON p.id=h.progress_id AND p.run_id=r.id AND p.after_digest=d.progress_digest
    WHERE o.scope_id=? AND o.resource_id IN (${input.resourceIds.map(() => '?').join(',')})
      AND NOT EXISTS (SELECT 1 FROM _calendar_series_successors x WHERE x.id=o.series_id AND x.scope_id=o.scope_id)
      AND NOT EXISTS (SELECT 1 FROM _calendar_series_change_plans x WHERE x.id=? AND x.predecessor=o.series_id AND x.scope_id=o.scope_id)
      AND (p.completion IS NULL OR p.completion<>'nominal-source-complete') LIMIT 513`).all(input.scopeId, ...input.resourceIds, input.projectingSeries ?? null);
  if (rows.length > 512) return unavailable();
  let checking = false;
  let engine: string | undefined;
  const currentEngine = () => engine ??= calendarHash(continuationProvenance());
  const visited = new Set<string>();
  for (const row of rows) {
    if (row.completion !== 'nominal-range-complete' || !row.nominal_until || !row.recurrence) return unavailable();
    if (visited.has(row.series_id) || input.projectingSeries === row.series_id) continue;
    visited.add(row.series_id);
    for (let start = input.occupiedStartMs; start < input.occupiedEndMs; start += 28 * day) {
      const conflict = intervals(row, start, Math.min(start + 28 * day, input.occupiedEndMs), currentEngine);
      if (conflict === true) return true;
      if (conflict === 'checking') checking = true;
    }
  }
  return checking ? 'checking' as const : false;
}
