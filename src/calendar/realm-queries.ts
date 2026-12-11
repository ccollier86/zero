/** Authorized bounded projections; busy results never carry appointment IDs or titles. */
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import type { CalendarActor, CalendarAppointmentPage, CalendarAppointmentView, CalendarGrant } from './contracts';
import { CalendarError } from './error';
import { appointmentView, calendarActor, calendarSelection, CALENDAR_LIMITS, grantId, hasCalendarRight, parseCalendarReceipt, resourceView,
  type CalendarAppointmentRow, type CalendarReceiptRow, type CalendarResourceRow } from './realm-model';
import { calendarOverlapSearchStart, normalizeCalendarInstant } from './time';
import { calendarHash, calendarInteger, calendarKey, calendarRecord } from './validation';
import { readCalendarBlockTarget } from './blocks-model';
import { readCalendarHoldTarget } from './holds-model';
import { calendarNow } from './hold-time';
import { calendarLocationSelection, calendarRegionSelection, readCalendarLocationTarget, requireCalendarLocationManager } from './locations-model';
import { readCalendarAppointmentTypeSnapshot } from './appointment-type-bindings';
import { requireCalendarTypeManager } from './appointment-types-model';
import { readCalendarAppointmentLifecycle, requireCalendarLifecycleManager } from './lifecycle-model';
import { readCalendarAppointmentVisitSnapshot } from './visit-bindings';
import { readCalendarResourceMembershipTable } from './appointment-resource-bindings';
import { CALENDAR_APPOINTMENT_TIME_CURRENT, CALENDAR_APPOINTMENT_TIME_STATE, readCalendarCurrentAppointmentTime } from './appointment-time-bindings';
import { calendarAppointmentDateWindow } from './appointment-date-query';

function owner(context: DatabaseReadQueryContext, scopeId: string): void {
  const row = context.database.query<{ scope_id: string }>("SELECT scope_id FROM _calendar_owner WHERE id='application'").get();
  if (!row || row.scope_id !== scopeId) throw new CalendarError('CALENDAR_STATE_INVALID');
}
export function readCalendarResourceForRight(context: DatabaseReadQueryContext, actor: CalendarActor, id: string, right: CalendarGrant): CalendarResourceRow {
  const row = context.database.query<CalendarResourceRow>('SELECT * FROM calendar_resources WHERE id=? AND scope_id=?').get(id, actor.scopeId);
  if (!row) throw new CalendarError('CALENDAR_NOT_FOUND');
  const grant = context.database.query<Record<string, string | number | null>>('SELECT * FROM _calendar_grants WHERE id=? AND scope_id=?').get(grantId(actor.scopeId, id, actor.userId), actor.scopeId);
  if (!hasCalendarRight(actor, row, grant, right)) throw new CalendarError('CALENDAR_NOT_FOUND');
  return row;
}
const resource = readCalendarResourceForRight;
export function readCalendarAppointmentResourceIds(context: DatabaseReadQueryContext, scopeId: string, id: string, selectedTable?: ReturnType<typeof readCalendarResourceMembershipTable>): string[] {
  const table = selectedTable ?? readCalendarResourceMembershipTable(context);
  const rows = context.database.query<{ resource_id: string }>(`SELECT resource_id FROM ${table} WHERE scope_id=? AND appointment_id=? ORDER BY resource_id LIMIT ?`).all(scopeId, id, CALENDAR_LIMITS.selection + 1);
  if (!rows.length || rows.length > CALENDAR_LIMITS.selection) throw new CalendarError('CALENDAR_STATE_INVALID');
  return rows.map(row => row.resource_id);
}
const resourceIds = readCalendarAppointmentResourceIds;
export function findCalendarOrdinaryAppointmentTarget(context: DatabaseReadQueryContext, actor: CalendarActor, id: string, right: CalendarGrant) {
  const row = context.database.query<CalendarAppointmentRow>('SELECT * FROM calendar_appointments WHERE id=? AND scope_id=?').get(id, actor.scopeId);
  if (!row) return null;
  const ids = resourceIds(context, actor.scopeId, row.id);
  for (const id of ids) resource(context, actor, id, right);
  return { row, ids };
}
export function readCalendarAppointmentTarget(context: DatabaseReadQueryContext, actor: CalendarActor, id: string, right: CalendarGrant) {
  const target = findCalendarOrdinaryAppointmentTarget(context, actor, id, right);
  if (!target) throw new CalendarError('CALENDAR_NOT_FOUND'); return target;
}
const appointment = readCalendarAppointmentTarget;
function rightSql(actor: CalendarActor, alias: string, right: 'any' | 'details') {
  if (actor.manageAll) return { sql: '1=1', params: [] as string[] };
  const grants = right === 'details' ? 'g.manage=1 OR g.details=1' : 'g.manage=1 OR g.details=1 OR g.busy=1 OR g.book=1';
  return { sql: `(${alias}.owner_id IS ? OR EXISTS(SELECT 1 FROM _calendar_grants g WHERE g.scope_id=${alias}.scope_id AND g.resource_id=${alias}.id AND g.user_id=? AND (${grants})))`, params: [actor.userId, actor.userId] };
}
/** The parent UTC projection and selected017 fact must agree on every detail view. */
export function readCalendarOrdinaryAppointmentView(context: DatabaseReadQueryContext, row: CalendarAppointmentRow, ids: string[]): CalendarAppointmentView {
  const fact = readCalendarCurrentAppointmentTime(context, row);
  const view = appointmentView(row, ids, readCalendarAppointmentTypeSnapshot(context, row.scope_id, row.id),
    readCalendarAppointmentLifecycle(context, row.scope_id, row.id), readCalendarAppointmentVisitSnapshot(context, row.scope_id, row.id));
  if (fact.kind === 'timed-v1') return view;
  return { ...view, interval: { kind: fact.kind, startDate: fact.intent.startDate, endDate: fact.intent.endDate, timeZone: fact.intent.timeZone } };
}
const readAppointmentView = readCalendarOrdinaryAppointmentView;
export function listCalendarResources(context: DatabaseReadQueryContext, input: unknown) {
  if (calendarRecord(input).kind === 'grants') {
    const r = calendarRecord(input, ['actor', 'kind', 'id', 'userId']), actor = calendarActor(r.actor);
    owner(context, actor.scopeId);
    const row = readCalendarResourceForRight(context, actor, calendarKey(r.id), 'manage'), userId = calendarKey(r.userId);
    const selected = context.database.query<Record<CalendarGrant, number>>(
      'SELECT busy,details,book,manage FROM _calendar_grants WHERE id=? AND scope_id=? AND resource_id=? AND user_id=?'
    ).get(grantId(actor.scopeId, row.id, userId), actor.scopeId, row.id, userId);
    const grants = (['busy', 'details', 'book', 'manage'] as const).filter(key => selected?.[key] === 1);
    return { resourceId: row.id, userId, resourceRevision: row.revision, grants };
  }
  const r = calendarRecord(input, ['actor', 'limit', 'after', 'locationIds', 'regions']), actor = calendarActor(r.actor), limit = calendarInteger(r.limit ?? 25, 1, CALENDAR_LIMITS.page);
  const after = r.after === undefined ? '' : calendarKey(r.after); owner(context, actor.scopeId);
  const locationIds = calendarLocationSelection(r.locationIds ?? []), regions = calendarRegionSelection(r.regions ?? []);
  const right = rightSql(actor, 'r', 'any');
  const membership = (predicate: string) => `EXISTS(SELECT 1 FROM _calendar_resource_locations p JOIN _calendar_resource_location_current m ON m.scope_id=p.scope_id AND m.resource_id=p.resource_id AND m.resource_revision=p.resource_revision
    JOIN calendar_locations l ON l.scope_id=m.scope_id AND l.id=m.location_id JOIN _calendar_location_history h ON h.scope_id=l.scope_id AND h.location_id=l.id AND h.location_revision=l.revision
    WHERE p.scope_id=r.scope_id AND p.resource_id=r.id AND ${predicate})`;
  const predicates = [...(locationIds.length ? [`m.location_id IN (${locationIds.map(() => '?').join(',')})`] : []),
    ...(regions.length ? [`h.region IN (${regions.map(() => '?').join(',')})`] : [])];
  const rows = context.database.query<CalendarResourceRow>(`SELECT r.* FROM calendar_resources r WHERE r.scope_id=? AND r.id>? AND ${right.sql}${predicates.length ? ' AND ' + membership(predicates.join(' AND ')) : ''} ORDER BY r.id LIMIT ?`).all(actor.scopeId, after, ...right.params, ...locationIds, ...regions, limit + 1);
  const page = rows.slice(0, limit);
  const delegated = actor.manageAll ? [] : page.filter(row => row.owner_id !== actor.userId);
  const grants = new Map((delegated.length ? context.database.query<Record<string, string | number>>(
    'SELECT * FROM _calendar_grants WHERE scope_id=? AND user_id=? AND resource_id IN (' + delegated.map(() => '?').join(',') + ')'
  ).all(actor.scopeId, actor.userId, ...delegated.map(row => row.id)) : []).map(row => [row.resource_id, row]));
  const items = page.map(row => ({ ...resourceView(row), allowed: (['busy', 'details', 'book', 'manage'] as const)
    .filter(right => hasCalendarRight(actor, row, grants.get(row.id) ?? null, right)) }));
  return { items, truncated: rows.length > limit, nextAfter: rows.length > limit ? rows[limit - 1]!.id : null };
}
export function admitCalendarReadRange(context: DatabaseReadQueryContext, input: unknown, right: 'busy' | 'details') {
  const r = calendarRecord(input, ['actor', 'resourceIds', 'startAt', 'endAt', 'limit']), actor = calendarActor(r.actor), ids = calendarSelection(r.resourceIds);
  if (new Set(ids).size !== ids.length) throw new CalendarError('CALENDAR_INPUT_INVALID');
  const startMs = Date.parse(normalizeCalendarInstant(r.startAt)), endMs = Date.parse(normalizeCalendarInstant(r.endAt));
  calendarInteger(endMs - startMs, 1, CALENDAR_LIMITS.rangeMs);
  const limit = calendarInteger(r.limit ?? 100, 1, CALENDAR_LIMITS.page); owner(context, actor.scopeId);
  for (const id of ids) resource(context, actor, id, right);
  return { actor, ids, startMs, endMs, limit };
}
const range = admitCalendarReadRange;
export interface CalendarBusyReadRow { readonly id: string; readonly resource_id: string; readonly occupied_start_ms: number; readonly occupied_end_ms: number; readonly kind: number }
export function readCalendarOrdinaryBusyRange(context: DatabaseReadQueryContext, r: ReturnType<typeof admitCalendarReadRange>): CalendarBusyReadRow[] {
  type BusyRow = Omit<CalendarBusyReadRow, 'kind'>;
  const rows: CalendarBusyReadRow[] = [], lower = calendarOverlapSearchStart(r.startMs), now = calendarNow();
  for (const resourceId of r.ids) for (const [table, kind] of [['_calendar_reservations', 0], ['_calendar_block_reservations', 1], ['_calendar_hold_reservations', 2]] as const) {
    const selected = context.database.query<BusyRow>(`SELECT resource_id,occupied_start_ms,occupied_end_ms,id FROM ${table}
      WHERE scope_id=? AND resource_id=? AND active=1 AND occupied_start_ms>=? AND occupied_start_ms<? AND occupied_end_ms>?${kind === 2 ? ' AND expires_ms>?' : ''}
      ORDER BY occupied_start_ms,id LIMIT ?`).all(r.actor.scopeId, resourceId, lower, r.endMs, r.startMs, ...(kind === 2 ? [now] : []), r.limit + 1);
    for (const row of selected) rows.push({ ...row, kind });
  }
  return rows;
}
export function queryCalendarBusy(context: DatabaseReadQueryContext, input: unknown) {
  const r = range(context, input, 'busy');
  if (!r.ids.length) return { items: [], truncated: false };
  const rows = readCalendarOrdinaryBusyRange(context, r);
  // The global first L+1 must be contained in the first L+1 of every sorted
  // resource/store partition. Avoid sorting the entire selected date range in
  // SQLite: at most 3 * 16 * (L+1) rows cross this actor-local read boundary.
  // Canonical IDs are ASCII. Relational comparison matches SQLite BINARY;
  // localeCompare would change the existing private tie-break order.
  const compareId = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
  rows.sort((left, right) => left.occupied_start_ms - right.occupied_start_ms || compareId(left.resource_id, right.resource_id)
    || left.kind - right.kind || compareId(left.id, right.id));
  return { items: rows.slice(0, r.limit).map(row => ({ resourceId: row.resource_id, startAt: new Date(row.occupied_start_ms).toISOString(), endAt: new Date(row.occupied_end_ms).toISOString() })), truncated: rows.length > r.limit };
}
export function queryCalendarAppointments(context: DatabaseReadQueryContext, input: unknown) {
  const r = range(context, input, 'details');
  if (!r.ids.length) return { items: [], truncated: false };
  const membership = readCalendarResourceMembershipTable(context), rows = readCalendarOrdinaryAppointmentRange(context, r, membership);
  return { items: rows.slice(0, r.limit).map(row => readAppointmentView(context, row, resourceIds(context, r.actor.scopeId, row.id, membership))), truncated: rows.length > r.limit };
}
export function readCalendarOrdinaryAppointmentRange(context: DatabaseReadQueryContext, r: ReturnType<typeof admitCalendarReadRange>, selectedTable?: ReturnType<typeof readCalendarResourceMembershipTable>): CalendarAppointmentRow[] {
  const placeholders = r.ids.map(() => '?').join(','), right = rightSql(r.actor, 'resource', 'details');
  const membership = selectedTable ?? readCalendarResourceMembershipTable(context);
  // Complete authorization, including unselected co-resources, is filtered before LIMIT/truncation.
  const rows = context.database.query<CalendarAppointmentRow>(`SELECT a.* FROM calendar_appointments a WHERE a.scope_id=? AND a.status='confirmed' AND a.occupied_start_ms>=? AND a.occupied_start_ms<? AND a.occupied_end_ms>?
    AND EXISTS(SELECT 1 FROM ${membership} selected WHERE selected.scope_id=a.scope_id AND selected.appointment_id=a.id AND selected.resource_id IN (${placeholders}))
    AND NOT EXISTS(SELECT 1 FROM ${membership} rr JOIN calendar_resources resource ON resource.id=rr.resource_id AND resource.scope_id=rr.scope_id WHERE rr.scope_id=a.scope_id AND rr.appointment_id=a.id AND NOT ${right.sql})
    ORDER BY a.occupied_start_ms,a.id LIMIT ?`).all(r.actor.scopeId, calendarOverlapSearchStart(r.startMs), r.endMs, r.startMs, ...r.ids, ...right.params, r.limit + 1);
  return rows;
}
/** Half-open authored Gregorian dates across zones; confirmed all-day appointments only. */
export function queryCalendarAppointmentDates(context: DatabaseReadQueryContext, input: unknown): CalendarAppointmentPage {
  const r = calendarRecord(input, ['actor', 'resourceIds', 'startDate', 'endDate', 'limit']), actor = calendarActor(r.actor);
  const ids = calendarSelection(r.resourceIds), dates = calendarAppointmentDateWindow(r.startDate, r.endDate);
  if (new Set(ids).size !== ids.length) throw new CalendarError('CALENDAR_INPUT_INVALID');
  const limit = calendarInteger(r.limit ?? 100, 1, CALENDAR_LIMITS.page); owner(context, actor.scopeId);
  for (const id of ids) resource(context, actor, id, 'details');
  try {
    if (context.database.query<{ version: number }>(`SELECT version FROM ${CALENDAR_APPOINTMENT_TIME_STATE} WHERE id='application'`).get()?.version !== 17) throw new CalendarError('CALENDAR_STATE_INVALID');
  } catch { throw new CalendarError('CALENDAR_STATE_INVALID'); }
  if (!ids.length) return { items: [], truncated: false };
  const membership = readCalendarResourceMembershipTable(context), right = rightSql(actor, 'resource', 'details');
  // Read only the current projection's bounded start-date window, never all
  // retained time bindings. Current membership, including hidden co-resources,
  // is authorized in SQL before LIMIT so truncation cannot disclose them.
  const rows = context.database.query<CalendarAppointmentRow>(`SELECT a.* FROM ${CALENDAR_APPOINTMENT_TIME_CURRENT} t
    JOIN calendar_appointments a ON a.scope_id=t.scope_id AND a.id=t.appointment_id
    WHERE t.scope_id=? AND t.kind='all-day-local-v1' AND t.start_date>=? AND t.start_date<? AND t.end_date>?
      AND a.status='confirmed'
      AND EXISTS(SELECT 1 FROM ${membership} selected WHERE selected.scope_id=a.scope_id AND selected.appointment_id=a.id AND selected.resource_id IN (${ids.map(() => '?').join(',')}))
      AND NOT EXISTS(SELECT 1 FROM ${membership} rr LEFT JOIN calendar_resources resource ON resource.id=rr.resource_id AND resource.scope_id=rr.scope_id
        WHERE rr.scope_id=a.scope_id AND rr.appointment_id=a.id AND (resource.id IS NULL OR NOT ${right.sql}))
    ORDER BY t.start_date,t.appointment_id LIMIT ?`).all(actor.scopeId, dates.lookbackStartDate, dates.endDate, dates.startDate, ...ids, ...right.params, limit + 1);
  return { items: rows.slice(0, limit).map(row => readAppointmentView(context, row, resourceIds(context, actor.scopeId, row.id, membership))), truncated: rows.length > limit };
}
export function readCalendarAppointment(context: DatabaseReadQueryContext, input: unknown) {
  const r = calendarRecord(input, ['actor', 'id']), actor = calendarActor(r.actor); owner(context, actor.scopeId);
  const { row, ids } = appointment(context, actor, calendarKey(r.id), 'details');
  return readAppointmentView(context, row, ids);
}
export function readCalendarReceipt(context: DatabaseReadQueryContext, input: unknown) {
  const r = calendarRecord(input, ['actor', 'requestId']), actor = calendarActor(r.actor), requestId = calendarKey(r.requestId); owner(context, actor.scopeId);
  const id = calendarHash([actor.scopeId, actor.principal, requestId]);
  const rows = context.database.query<CalendarReceiptRow>(`SELECT * FROM _calendar_receipts WHERE id=? AND scope_id=? AND principal=?
    UNION ALL SELECT * FROM _calendar_block_receipts WHERE id=? AND scope_id=? AND principal=?
    UNION ALL SELECT * FROM _calendar_hold_receipts WHERE id=? AND scope_id=? AND principal=?
    UNION ALL SELECT * FROM _calendar_location_receipts WHERE id=? AND scope_id=? AND principal=?
    UNION ALL SELECT * FROM _calendar_type_receipts WHERE id=? AND scope_id=? AND principal=?
    UNION ALL SELECT * FROM _calendar_lifecycle_receipts WHERE id=? AND scope_id=? AND principal=?`).all(id, actor.scopeId, actor.principal, id, actor.scopeId, actor.principal, id, actor.scopeId, actor.principal, id, actor.scopeId, actor.principal, id, actor.scopeId, actor.principal, id, actor.scopeId, actor.principal);
  if (rows.length > 1) throw new CalendarError('CALENDAR_STATE_INVALID');
  const row = rows[0];
  if (!row) return null;
  if (parseCalendarReceipt(row).operation === 'appointment.participants-changed' && !actor.manageAll) throw new CalendarError('CALENDAR_FORBIDDEN');
  if (row.target_kind === 'lifecycle') requireCalendarLifecycleManager(actor);
  else if (row.target_kind === 'resource') { if (parseCalendarReceipt(row).operation === 'resource.types-changed') requireCalendarTypeManager(actor); resource(context, actor, row.target_id, row.required_right); }
  else if (row.target_kind === 'block') readCalendarBlockTarget(context, actor, row.target_id, row.required_right);
  else if (row.target_kind === 'hold') readCalendarHoldTarget(context, actor, row.target_id, row.required_right);
  else if (row.target_kind === 'location') { requireCalendarLocationManager(actor); readCalendarLocationTarget(context, actor, row.target_id); }
  else if (row.target_kind === 'type') {
    requireCalendarTypeManager(actor);
    if (!context.database.query<{ id: string }>('SELECT id FROM calendar_types WHERE scope_id=? AND id=?').get(actor.scopeId, row.target_id)) throw new CalendarError('CALENDAR_NOT_FOUND');
  }
  else appointment(context, actor, row.target_id, row.required_right);
  const result = parseCalendarReceipt(row);
  if (row.target_kind === 'appointment' && result.operation === 'appointment.created') {
    const holds = context.database.query<{ id: string; principal: string; created_by: string }>(
      'SELECT id,principal,created_by FROM calendar_holds WHERE scope_id=? AND appointment_id=? LIMIT 2').all(actor.scopeId, row.target_id);
    if (holds.length > 1) throw new CalendarError('CALENDAR_STATE_INVALID');
    if (holds[0]) {
      if (holds[0].principal !== actor.principal || holds[0].created_by !== actor.userId) throw new CalendarError('CALENDAR_NOT_FOUND');
      readCalendarHoldTarget(context, actor, holds[0].id, 'book');
    }
  }
  return result;
}
