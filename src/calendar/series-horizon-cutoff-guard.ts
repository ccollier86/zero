/** The same private Calendar writer orders accepted human stop versus fresh
 * native work. Historical receipt replay and terminal cleanup bypass this
 * check, but never the existing scoped native owner and COMMIT guards. */
import type { DatabaseWriteCommandContext } from '../databases/database-realm';
import { CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as t } from './realm-series-horizon-cutoff-migration';
import type { CalendarSeriesCompilationBinding } from './series-compilation';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as enrollment } from './realm-series-horizon-enrollment-migration';
import { normalizeCalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as native } from './realm-series-materialization-migration';
import { CALENDAR_SERIES_HORIZON_REDRIVE_STATE_TABLE as redriveState } from './series-horizon-attempt-lineage';

export function assertCalendarSeriesHorizonWritable(context: DatabaseWriteCommandContext,
  source: CalendarSeriesCompilationBinding, runId: string, begin?: Record<string, unknown>): void {
  if (!context.db.hasTable(t.stops)) {
    if (context.db.hasTable(t.state) || context.db.hasTable(t.requests)) throw new CalendarError('CALENDAR_NOT_READY');
    return; // Exact earlier native profiles have no cutoff ledger.
  }
  if (!context.db.hasTable(t.requests) || !context.db.hasTable(t.state)) throw new CalendarError('CALENDAR_NOT_READY');
  const requiresLivePointer = context.db.hasTable(redriveState);
  if (requiresLivePointer && context.db.get(redriveState, 'application')?.version !== 30) {
    throw new CalendarError('CALENDAR_NOT_READY');
  }
  const stop = context.db.get(t.stops, runId);
  if (!stop && begin?.kind !== 'horizon' && (!requiresLivePointer || context.db.get(native.runs, runId)?.kind !== 'horizon')) return;
  try {
    const retained = context.db.get(enrollment.intents, runId);
    const work = normalizeCalendarSeriesHorizonJobInput(JSON.parse(String(retained?.input_json)));
    if (retained?.scope_id !== source.scopeId || retained.series_id !== source.seriesId || work.slice !== 0
      || work.seriesId !== source.seriesId || work.window.runId !== runId || source.preparationId !== runId
      || work.window.sourcePublicationId !== source.basePublicationId || work.expiresAtMs !== source.preparationExpiresAtMs
      || work.frontier.exceptionRevision !== source.exceptionRevision) throw new CalendarError('CALENDAR_NOT_READY');
    // In 027 fresh begin requires the retained enrollment (not just a valid
    // compiler signature). The initial cutover uses a distinct preparation.
    if (begin && (begin.kind !== 'horizon' || begin.sourcePublicationId !== work.window.sourcePublicationId
      || begin.windowFromMs !== work.window.windowFromMs || begin.windowUntilMs !== work.window.windowUntilMs
      || begin.nominalFrom !== work.window.nominalFrom || begin.nominalUntil !== work.window.nominalUntil
      || begin.initialProgressDigest !== work.frontier.progressDigest)) throw new CalendarError('CALENDAR_NOT_READY');
    if (!stop && requiresLivePointer) {
      const due = context.db.get(enrollment.due, source.seriesId);
      if (!due || due.scope_id !== source.scopeId || due.state !== 'enrolled' || due.intent_id !== runId
        || due.head_id !== work.frontier.headId || due.head_revision !== work.frontier.headRevision
        || due.progress_digest !== work.frontier.progressDigest || due.window_until_ms !== work.window.windowFromMs) {
        throw new CalendarError('CALENDAR_NOT_READY');
      }
    }
    if (!stop) return;
    const receipt = context.db.get(t.requests, String(stop.receipt_id));
    if (stop.id !== runId || stop.scope_id !== source.scopeId || stop.series_id !== source.seriesId
      || !receipt || receipt.id !== stop.receipt_id || receipt.scope_id !== source.scopeId || receipt.series_id !== source.seriesId
      || receipt.owner_id !== source.ownerId || receipt.run_id !== runId) throw new CalendarError('CALENDAR_NOT_READY');
  } catch {
    throw new CalendarError('CALENDAR_NOT_READY');
  }
  throw new CalendarError('CALENDAR_POLICY_STALE');
}
