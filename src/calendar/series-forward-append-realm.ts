/** Fixed private025 profile. No application configuration selects this realm. */
import { defineDatabaseRealm, type DatabaseReadQueryHandler } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarCommand, calendarRead, CalendarError } from './error';
import { CALENDAR_SERIES_FORWARD_APPEND_MIGRATION, CALENDAR_SERIES_FORWARD_APPEND_TABLES, calendarSeriesForwardAppendTables } from './realm-series-forward-append-migration';
import { calendarSeriesAdoptedEditRealm as prior } from './series-adopted-edit-realm';
import { calendarSeriesChildEditRealm } from './series-child-edit-realm';
import { CALENDAR_SERIES_CHILD_EDIT_COMMAND, CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT } from './series-child-edit-wire';
import { runAdmittedCalendarSeriesChildEdit } from './series-child-edit-writer';
import { verifyCalendarSeriesChildEditEnvelope } from './series-native-transport';
import { beginCalendarSeriesForwardMaterialization, stageCalendarSeriesForwardMaterialization } from './series-materialization-writer';
import { sealCalendarSeriesForwardMaterialization, publishCalendarSeriesForwardMaterialization } from './series-materialization-publication';
import { CALENDAR_SERIES_FORWARD_SOURCE_KIND, CALENDAR_SERIES_FORWARD_SOURCE_QUERY, readCalendarSeriesForwardSourceProjection } from './series-forward-source-projection';
import { calendarRecord } from './validation';

const tables = calendarSeriesForwardAppendTables();
const previousAdmission = prior.writerAdmission!;
const readRun: DatabaseReadQueryHandler = (context, value) => calendarRead(() => {
  if (calendarRecord(value).kind !== CALENDAR_SERIES_FORWARD_SOURCE_KIND) return prior.queries[CALENDAR_SERIES_FORWARD_SOURCE_QUERY]!(context, value);
  return readCalendarSeriesForwardSourceProjection(context, value, calendarSeriesForwardAppendRealm.fingerprint) as unknown as DatabaseSerializableValue;
});
const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
  id: 'zero.calendar.series.children.forward-append.native.v1',
  normalizeBinding: previousAdmission.normalizeBinding,
  snapshot(context) {
    if (context.get(CALENDAR_SERIES_FORWARD_APPEND_TABLES.state, 'application')?.version !== 25) throw new CalendarError('CALENDAR_NOT_READY');
    return previousAdmission.snapshot(context);
  },
  validate(context, operation, before) {
    if (context.get(CALENDAR_SERIES_FORWARD_APPEND_TABLES.state, 'application')?.version !== 25) throw new CalendarError('CALENDAR_NOT_READY');
    return previousAdmission.validate(context, operation, before);
  },
  project: () => ({ version: 25 }),
});

export const calendarSeriesForwardAppendRealm = defineDatabaseRealm({
  name: prior.name,
  version: '25',
  tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_FORWARD_APPEND_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '025', tables }],
  writerAdmission: admission,
  commands: {
    ...prior.commands,
    'calendar.series.run.begin': beginCalendarSeriesForwardMaterialization,
    'calendar.series.run.stage': stageCalendarSeriesForwardMaterialization,
    'calendar.series.run.seal': sealCalendarSeriesForwardMaterialization,
    'calendar.series.run.publish': publishCalendarSeriesForwardMaterialization,
    [CALENDAR_SERIES_CHILD_EDIT_COMMAND]: (context, input) => calendarCommand(() => {
      const frame = verifyCalendarSeriesChildEditEnvelope(context.writerPolicy, input);
      if (frame.ownerTransition || frame.owner.realm_fingerprint !== calendarSeriesForwardAppendRealm.fingerprint) throw new CalendarError('CALENDAR_FORBIDDEN');
      return runAdmittedCalendarSeriesChildEdit(context, frame);
    }) as unknown as DatabaseSerializableValue,
  },
  queries: { ...prior.queries, [CALENDAR_SERIES_FORWARD_SOURCE_QUERY]: readRun,
    [CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT]: calendarSeriesChildEditRealm.queries[CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT]! },
});
