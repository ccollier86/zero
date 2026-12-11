import type { DatabaseReadQueryHandler, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { Migration } from '../migrations/migrator';
import type { CalendarClinicalView } from './clinical-contracts';
import { calendarVisitStages, calendarWaitingRooms, calendarAttention } from './clinical-contracts';
import { calendarCommand, CalendarError } from './error';
import { calendarNow } from './hold-time';
import { currentCalendarLifecyclePolicy, effectiveCalendarAppointmentStatus, calendarLifecycleReason } from './lifecycle-model';
import { assertCalendarOwner, calendarActor, calendarAppointment, calendarIntent, calendarRevision, nextCalendarRevision } from './realm-model';
import { appendCalendarSemanticAudit } from './semantic-audit';
import { calendarCurrentAppointmentVisit, readCalendarAppointmentVisitSnapshot } from './visit-bindings';
import { calendarInteger, calendarRecord } from './validation';

const table = '_calendar_clinical';
export const clinicalTables = Object.freeze({ [table]: Object.freeze({
  id: 'TEXT PRIMARY KEY NOT NULL REFERENCES calendar_appointments(id)', scope_id: 'TEXT NOT NULL',
  stage: "TEXT NOT NULL CHECK(stage IN ('scheduled','checked-in','waiting','triage','in-session'))",
  waiting_room: "TEXT NOT NULL CHECK(waiting_room IN ('none','office','virtual') AND (stage='waiting')=(waiting_room<>'none'))",
  attention: "TEXT NOT NULL CHECK(attention IN ('none','needs-review','missing-details','running-late'))",
  arrived_at: "TEXT CHECK((stage='scheduled')=(arrived_at IS NULL))", reason: 'TEXT CHECK(length(reason) BETWEEN 1 AND 1024)',
}) });
export const CALENDAR_CLINICAL_MIGRATION: Migration = {
  version: '033', description: 'Calendar visit progress, waiting rooms and attention',
  up(database) {
    database.run('CREATE TABLE _calendar_clinical (' + Object.entries(clinicalTables[table]).map(([name, type]) => name + ' ' + type).join(',') + ')');
  },
};
/** These are live signals, not historical chart data. Only run from inside
 * the accepting visit mutation; a receipt replay must not clear a later arrival. */
export function clearCalendarArrival(context: DatabaseWriteCommandContext, id: string) {
  if (context.db.hasTable(table) && context.db.get(table, id)) {
    context.db.update(table, id, { stage: 'scheduled', waiting_room: 'none', arrived_at: null, attention: 'none', reason: null });
  }
}

const terminal = (status: unknown) => status === 'cancelled' || status === 'completed' || status === 'no-show';
const roomFor = (mode: unknown) => mode === 'in-person' ? 'office' : mode === 'video' ? 'virtual' : null;
function choice<T extends string>(value: unknown, list: readonly T[]): T {
  if (typeof value !== 'string' || !list.includes(value as T)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return value as T;
}
export function setCalendarClinical(context: DatabaseWriteCommandContext, input: unknown) {
  return calendarCommand(() => {
    const r = calendarRecord(input, ['actor', 'id', 'requestId', 'expectedRevision', 'policyRevision', 'stage', 'waitingRoom', 'attention', 'reason']);
    const actor = calendarActor(r.actor);
    assertCalendarOwner(context, actor.scopeId);
    const { row } = calendarAppointment(context, actor, r.id, 'manage');
    const expected = calendarInteger(r.expectedRevision, 1), policyRevision = calendarInteger(r.policyRevision, 1);
    const stage = choice(r.stage, calendarVisitStages), waitingRoom = choice(r.waitingRoom, calendarWaitingRooms);
    const attention = choice(r.attention, calendarAttention), reason = calendarLifecycleReason(r.reason);
    if ((stage === 'waiting') !== (waitingRoom !== 'none')) throw new CalendarError('CALENDAR_INPUT_INVALID');
    return calendarIntent(context, actor, r.requestId, ['appointment.clinical.v1', row.id, expected, policyRevision,
      stage, waitingRoom, attention, reason], 'appointment', 'manage', requestId => {
      if (currentCalendarLifecyclePolicy(context, actor.scopeId).revision !== policyRevision) throw new CalendarError('CALENDAR_POLICY_STALE');
      calendarRevision(row, expected);
      if (terminal(effectiveCalendarAppointmentStatus(context, row))) throw new CalendarError('CALENDAR_TRANSITION_INVALID');
      if (stage === 'waiting' && waitingRoom !== roomFor(calendarCurrentAppointmentVisit(context, actor.scopeId, row.id)?.mode)) {
        throw new CalendarError('CALENDAR_TRANSITION_INVALID');
      }
      const prior = context.db.get(table, row.id);
      const result = { requestId, operation: 'appointment.clinical-changed' as const, id: row.id };
      if (prior && prior.scope_id !== actor.scopeId) throw new CalendarError('CALENDAR_STATE_INVALID');
      if ((prior?.stage ?? 'scheduled') === stage && (prior?.waiting_room ?? 'none') === waitingRoom
        && (prior?.attention ?? 'none') === attention && (prior?.reason ?? null) === reason) {
        return { ...result, revision: expected, changed: false };
      }
      const revision = nextCalendarRevision(row.revision);
      const change = context.db.update('calendar_appointments', row.id, { revision });
      const fields = { stage, waiting_room: waitingRoom, attention, reason,
        arrived_at: stage === 'scheduled' ? null : prior?.arrived_at ?? new Date(calendarNow()).toISOString() };
      if (prior) context.db.update(table, row.id, fields);
      else context.db.createStrict(table, { ...fields, scope_id: actor.scopeId, id: row.id });
      appendCalendarSemanticAudit(context, result.operation, change, { revision, policyRevision, reasonPresent: reason !== null });
      return { ...result, revision, changed: true };
    });
  }) as unknown as DatabaseSerializableValue;
}

/** Project only after the existing detail query admitted the exact rows.
 * Busy-only views never touch this table. One bounded indexed join per page. */
export function withClinicalProjection(read: DatabaseReadQueryHandler, transitions = false): DatabaseReadQueryHandler {
  return (context, input) => {
    const result = read(context, input);
    if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
    const view = result as Record<string, DatabaseSerializableValue>;
    const actor = calendarActor(calendarRecord(input).actor);
    if (transitions) {
      if (terminal(view.status)) return result;
      const room = roomFor(readCalendarAppointmentVisitSnapshot(context, actor.scopeId, String(view.id))?.mode);
      return { ...view, clinical: {
        stages: calendarVisitStages.filter(stage => stage !== 'waiting' || !!room),
        waitingRooms: room ? ['none', room] : ['none'], attention: [...calendarAttention], requiresReason: false,
      } };
    }
    const page = Array.isArray(view.items);
    const items = (page ? view.items : [view]) as Record<string, DatabaseSerializableValue>[];
    if (!items.length) return result;
    const rows = context.database.query<CalendarClinicalView & { id: string }>(
      'SELECT id, stage, waiting_room AS waitingRoom, attention, arrived_at AS arrivedAt, reason FROM _calendar_clinical WHERE scope_id=? AND id IN ('
      + items.map(() => '?').join(',') + ')').all(actor.scopeId, ...items.map(item => String(item.id)));
    const byId = new Map(rows.map(({ id, ...data }) => [id, data]));
    const parsed = items.map(item => {
      const clinical = byId.get(String(item.id));
      return clinical && !terminal(item.status) ? { ...item, clinical } : item;
    });
    return (page ? { ...view, items: parsed } : parsed[0]) as DatabaseSerializableValue;
  };
}
