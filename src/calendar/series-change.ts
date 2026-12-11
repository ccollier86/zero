import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { Row } from '../sync/types';
import type { CalendarSeriesChangeReview, CalendarSeriesChangeSelection } from './series-change-contracts';
import { CalendarError, calendarRead } from './error';
import { calendarActor } from './realm-model';
import { calendarNow } from './hold-time';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord, calendarScope, calendarText } from './validation';
import { changePlans, successors } from './series-change-schema';

const conflict = (): never => { throw new CalendarError('CALENDAR_REVISION_CONFLICT'); };
const invalid = (): never => { throw new CalendarError('CALENDAR_INPUT_INVALID'); };
const max = 512;
export function normalizeSelection(input: unknown): CalendarSeriesChangeSelection {
  const r = calendarRecord(input, ['seriesId', 'scope', 'appointmentId', 'exceptions']);
  if (r.scope !== 'following' && r.scope !== 'unstarted' || r.exceptions !== 'reject' && r.exceptions !== 'replace'
    || (r.scope === 'following') !== Object.hasOwn(r,'appointmentId')) return invalid();
  return Object.freeze({ seriesId: calendarKey(r.seriesId), scope: r.scope, exceptions: r.exceptions,
    ...(r.scope === 'following' ? { appointmentId: calendarKey(r.appointmentId) } : {}) });
}
export function normalizeSeriesChange(input: unknown): CalendarSeriesChangeReview {
  const r = calendarRecord(input, ['selection','nominalKey','affected','exceptions','manifest']);
  const manifest = calendarText(r.manifest, 64);
  if (!/^[0-9a-f]{64}$/.test(manifest)) return invalid();
  return Object.freeze({ selection: normalizeSelection(r.selection), nominalKey: calendarText(r.nominalKey, 64),
    affected: calendarInteger(r.affected, 1, max), exceptions: calendarInteger(r.exceptions, 0, max), manifest });
}

export function currentSelectionSql(context: DatabaseReadQueryContext) {
  return context.database.query("SELECT 1 AS present FROM main.sqlite_schema WHERE type='table' AND name=? LIMIT 1").get(successors)
    ? ` AND NOT EXISTS(SELECT 1 FROM ${successors} next WHERE next.id=h.series_id AND next.scope_id=h.scope_id AND h.nominal_key>=next.cut)`
    : '';
}

function review(context: DatabaseReadQueryContext, scope: string, selection: CalendarSeriesChangeSelection): CalendarSeriesChangeReview {
  const db = context.database;
  const state = db.query<Row>(`SELECT s.id,s.published_publication_id,p.current_view_id,p.pointer_revision,
    p.content_revision,p.exception_revision,d.head_id,d.head_revision,d.state
    FROM calendar_series s JOIN _calendar_series_child_view_current p ON p.id=s.id AND p.scope_id=s.scope_id
    JOIN _calendar_series_horizon_due d ON d.id=s.id AND d.scope_id=s.scope_id
    WHERE s.scope_id=? AND s.id=? AND s.lifecycle='active' AND s.active_preparation_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM ${successors} WHERE id=s.id)`).get(scope, selection.seriesId);
  if (db.query(`SELECT 1 AS present FROM _calendar_series_runs r JOIN _calendar_series_pending_claims c ON c.run_id=r.id
    WHERE r.scope_id=? AND r.series_id=? LIMIT 1`).get(scope, selection.seriesId)) return conflict();
  if (!state || state.state !== 'exhausted' && state.state !== 'open') return conflict();
  const view = calendarKey(state.current_view_id), now = calendarNow();
  const anchor = selection.appointmentId
    ? db.query<Row>(`SELECT nominal_key FROM _calendar_series_children_current
        WHERE scope_id=? AND view_id=? AND appointment_id=? AND status='confirmed' AND start_ms>?`).get(scope, view, selection.appointmentId, now)
    : db.query<Row>(`SELECT nominal_key FROM _calendar_series_children_current
        WHERE scope_id=? AND view_id=? AND status='confirmed' AND start_ms>? ORDER BY nominal_key LIMIT 1`).get(scope, view, now);
  if (!anchor) return conflict();
  const nominalKey = calendarText(anchor.nominal_key, 64);
  const heads = db.query<Row>(`SELECT appointment_id,nominal_key,version_id,child_revision,selection_revision,
      child_exception_revision,start_ms,status FROM _calendar_series_children_current
    WHERE view_id=? AND scope_id=? AND nominal_key>=? ORDER BY nominal_key LIMIT ?`).all(view,scope,nominalKey,max+1);
  if (heads.length > max) throw new CalendarError('CALENDAR_CAPACITY');
  if (!heads.length || heads.some(head => Number(head.start_ms) <= now)) return conflict();
  const exceptions = heads.filter(head => head.status === 'cancelled' || head.child_exception_revision !== 0).length;
  const parts: string[] = [];
  for (let i = 0; i < heads.length; i += 32) parts.push(calendarHash(heads.slice(i, i + 32)));
  return { selection, nominalKey, affected: heads.length, exceptions,
    manifest: calendarHash(['calendar.series.cut.v1', scope, state, selection, parts]) };
}

export function reviewSeriesChange(context: DatabaseReadQueryContext, input: unknown) {
  return calendarRead(() => {
    const r = calendarRecord(input, ['selection','actor']);
    const actor = calendarActor(r.actor);
    if (!actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
    return review(context, actor.scopeId, normalizeSelection(r.selection)) as unknown as DatabaseSerializableValue;
  });
}
export function checkSeriesChange(context: DatabaseReadQueryContext, input: unknown) {
  const r = calendarRecord(input, ['scopeId', 'change']);
  const change = normalizeSeriesChange(r.change);
  let current: CalendarSeriesChangeReview;
  try { current = review(context, calendarScope(r.scopeId), change.selection); }
  catch (error) {
    if (error instanceof CalendarError && error.code === 'CALENDAR_REVISION_CONFLICT') return false;
    throw error;
  }
  return calendarJson(change) === calendarJson(current) && (current.exceptions === 0 || current.selection.exceptions === 'replace');
}
function requireUnchanged(context: DatabaseWriteCommandContext, scopeId: string, change: CalendarSeriesChangeReview) {
  if (!context.db.hasTable(changePlans) || context.query('calendar.series.checkChange',
    { scopeId, change } as unknown as DatabaseSerializableValue) !== true) return conflict();
}

export function registerSeriesChange(context: DatabaseWriteCommandContext, scopeId: string, seriesId: string,
  change: CalendarSeriesChangeReview, acceptedMs: number) {
  requireUnchanged(context, scopeId, change);
  context.db.createStrict(changePlans, { id: seriesId, scope_id: scopeId, predecessor: change.selection.seriesId,
    cut: change.nominalKey, review_json: calendarJson(change), manifest: change.manifest, accepted_ms: acceptedMs });
}

/** Both the old cut and the new source publication become visible in one writer
 * transaction. A competing edit, new horizon, or just-started visit fences it. */
export function publishSeriesChange(context: DatabaseWriteCommandContext, scopeId: string, seriesId: string, now: number) {
  const db = context.db;
  if (!db.hasTable(changePlans)) return;
  const plan = db.get(changePlans, seriesId);
  if (!plan) return;
  const change = normalizeSeriesChange(JSON.parse(String(plan.review_json)));
  const predecessor = change.selection.seriesId;
  if (plan.scope_id !== scopeId || plan.predecessor !== predecessor || plan.manifest !== change.manifest ||
    plan.cut !== change.nominalKey) return conflict();
  requireUnchanged(context, scopeId, change);
  const due = '_calendar_series_horizon_due';
  const frontier = db.get(due, predecessor);
  if (!frontier || frontier.scope_id !== scopeId || frontier.state !== 'exhausted' &&
    (frontier.state !== 'open' || !db.updateIfCurrent(due, predecessor, { state: 'review', review_code: 'superseded' }, frontier))) return conflict();
  db.createStrict(successors, { id: predecessor, scope_id: scopeId, successor: seriesId, cut: change.nominalKey, switched_ms: now });
}
