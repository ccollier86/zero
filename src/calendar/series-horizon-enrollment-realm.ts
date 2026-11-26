/** Fixed private026 profile for fresh established owners only. It inherits
 * 025's writer family without changing that issuer, registry or migrations. */
import { defineDatabaseRealm, type DatabaseReadQueryHandler, type DatabaseWriteCommandContext } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarCommand, calendarRead, CalendarError } from './error';
import {
  CALENDAR_SERIES_HORIZON_ENROLLMENT_MIGRATION, CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as t, calendarSeriesHorizonEnrollmentTables,
} from './realm-series-horizon-enrollment-migration';
import { calendarSeriesForwardAppendRealm as prior } from './series-forward-append-realm';
import { CALENDAR_SERIES_FORWARD_SOURCE_KIND, CALENDAR_SERIES_FORWARD_SOURCE_QUERY, readCalendarSeriesForwardSourceProjection } from './series-forward-source-projection';
import { CALENDAR_SERIES_CHILD_EDIT_COMMAND } from './series-child-edit-wire';
import { runAdmittedCalendarSeriesChildEdit } from './series-child-edit-writer';
import { enrollCalendarSeriesHorizonOnWriter, readCalendarSeriesHorizonEnrollment, settleCalendarSeriesHorizonDispatchOnWriter } from './series-horizon-enrollment-store';
import {
  CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, CALENDAR_SERIES_HORIZON_DISPATCH_COMMAND,
  calendarSeriesHorizonControlOwner, verifyCalendarSeriesChildEditEnvelope, verifyCalendarSeriesHorizonControlEnvelope,
  type CalendarSeriesHorizonControlCommand,
} from './series-native-transport';
import { calendarRecord } from './validation';

const tables = calendarSeriesHorizonEnrollmentTables();
const previousAdmission = prior.writerAdmission!;
const enrollmentCommand = (name: string): name is CalendarSeriesHorizonControlCommand =>
  name === CALENDAR_SERIES_HORIZON_ENROLL_COMMAND || name === CALENDAR_SERIES_HORIZON_DISPATCH_COMMAND;
function requireMarker(marker: { readonly version?: unknown } | null | undefined): void {
  if (marker?.version !== 26) throw new CalendarError('CALENDAR_NOT_READY');
}
function verify(writerPolicy: unknown, value: unknown, name: CalendarSeriesHorizonControlCommand) {
  const packet = verifyCalendarSeriesHorizonControlEnvelope(writerPolicy, value, name);
  if (packet.owner.realm_fingerprint !== calendarSeriesHorizonEnrollmentRealm.fingerprint) throw new CalendarError('CALENDAR_FORBIDDEN');
  return packet;
}

const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
  id: 'zero.calendar.series.horizon.enrollment.native.v1', normalizeBinding: previousAdmission.normalizeBinding,
  snapshot(context) {
    requireMarker(context.get(t.state, 'application'));
    return previousAdmission.snapshot(context);
  },
  validate(context, operation, before) {
    if (operation.type !== 'command' || !enrollmentCommand(operation.name)) {
      requireMarker(context.get(t.state, 'application'));
      return previousAdmission.validate(context, operation, before);
    }
    calendarCommand(() => {
      requireMarker(context.get(t.state, 'application'));
      const { owner } = verify(context.policy, operation.input, operation.name as CalendarSeriesHorizonControlCommand);
      const local = context.get('_calendar_owner', 'application');
      if (local?.scope_id !== owner.scope_id || local.owner_id !== owner.owner_id) throw new CalendarError('CALENDAR_FORBIDDEN');
    });
    return undefined;
  },
  project: () => ({ version: 26 }),
});
const readRun: DatabaseReadQueryHandler = (context, value) => calendarRead(() => {
  if (calendarRecord(value).kind !== CALENDAR_SERIES_FORWARD_SOURCE_KIND) return prior.queries[CALENDAR_SERIES_FORWARD_SOURCE_QUERY]!(context, value);
  return readCalendarSeriesForwardSourceProjection(context, value, calendarSeriesHorizonEnrollmentRealm.fingerprint) as unknown as DatabaseSerializableValue;
});
const readEnrollment: DatabaseReadQueryHandler = (context, value) => calendarRead(() => {
  const r = calendarRecord(value, ['owner', 'request']);
  if (Object.keys(r).length !== 2) throw new CalendarError('CALENDAR_INPUT_INVALID');
  const owner = calendarSeriesHorizonControlOwner(r.owner, calendarSeriesHorizonEnrollmentRealm.fingerprint);
  requireMarker(context.database.query<{ version: number }>(`SELECT version FROM main.${t.state} WHERE id='application'`).get());
  const local = context.database.query<{ owner_id: string; scope_id: string }>("SELECT owner_id,scope_id FROM main._calendar_owner WHERE id='application'").get();
  if (local?.scope_id !== owner.scope_id || local.owner_id !== owner.owner_id) throw new CalendarError('CALENDAR_FORBIDDEN');
  return readCalendarSeriesHorizonEnrollment(context, owner, r.request) as unknown as DatabaseSerializableValue;
});
const command = (name: CalendarSeriesHorizonControlCommand) => (context: DatabaseWriteCommandContext, input: DatabaseSerializableValue) =>
  calendarCommand(() => context.db.transaction(() => {
    requireMarker(context.db.get(t.state, 'application'));
    const { owner, payload } = verify(context.writerPolicy, input, name);
    const local = context.db.get('_calendar_owner', 'application');
    if (local?.scope_id !== owner.scope_id || local.owner_id !== owner.owner_id) throw new CalendarError('CALENDAR_FORBIDDEN');
    return name === CALENDAR_SERIES_HORIZON_ENROLL_COMMAND ? enrollCalendarSeriesHorizonOnWriter(context, owner, payload)
      : settleCalendarSeriesHorizonDispatchOnWriter(context, owner, payload);
  })) as unknown as DatabaseSerializableValue;

export const calendarSeriesHorizonEnrollmentRealm = defineDatabaseRealm({
  name: prior.name,
  version: '26',
  tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_HORIZON_ENROLLMENT_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '026', tables }],
  writerAdmission: admission,
  commands: { ...prior.commands,
    [CALENDAR_SERIES_HORIZON_ENROLL_COMMAND]: command(CALENDAR_SERIES_HORIZON_ENROLL_COMMAND),
    [CALENDAR_SERIES_HORIZON_DISPATCH_COMMAND]: command(CALENDAR_SERIES_HORIZON_DISPATCH_COMMAND),
    [CALENDAR_SERIES_CHILD_EDIT_COMMAND]: (context, input) => calendarCommand(() => {
      const frame = verifyCalendarSeriesChildEditEnvelope(context.writerPolicy, input);
      if (frame.ownerTransition || frame.owner.realm_fingerprint !== calendarSeriesHorizonEnrollmentRealm.fingerprint) throw new CalendarError('CALENDAR_FORBIDDEN');
      return runAdmittedCalendarSeriesChildEdit(context, frame);
    }) as unknown as DatabaseSerializableValue,
  },
  queries: { ...prior.queries, [CALENDAR_SERIES_FORWARD_SOURCE_QUERY]: readRun, [CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY]: readEnrollment },
});
