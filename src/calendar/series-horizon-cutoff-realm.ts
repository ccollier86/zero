/** Fixed private027 writer. No historical issuer adoption or public mount. */
import { defineDatabaseRealm, type DatabaseReadQueryContext, type DatabaseWriteCommandContext } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarRead, CalendarError } from './error';
import {
  CALENDAR_SERIES_HORIZON_CUTOFF_MIGRATION, CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as t, calendarSeriesHorizonCutoffTables,
} from './realm-series-horizon-cutoff-migration';
import { acceptCalendarSeriesHorizonStop, CALENDAR_SERIES_HORIZON_STOP_COMMAND, CALENDAR_SERIES_HORIZON_STOP_RECEIPT_QUERY,
  readCalendarSeriesHorizonStopReceipt } from './series-horizon-cutoff';
import { calendarSeriesHorizonEnrollmentComposition, calendarSeriesHorizonEnrollmentRealm as prior } from './series-horizon-enrollment-realm';
import { calendarRecord } from './validation';
import { CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, CALENDAR_SERIES_CHILD_EDIT_RECEIPT } from './series-child-edit-wire';
import { preflightCalendarSeriesChildEdit, readCalendarSeriesChildEditReceipt } from './series-child-edit-writer';

const tables = calendarSeriesHorizonCutoffTables();
function requireMarker(marker: { readonly version?: unknown } | null | undefined): void {
  if (marker?.version !== 27) throw new CalendarError('CALENDAR_NOT_READY');
}
export function calendarSeriesHorizonCutoffComposition(fingerprint: () => string) {
  const enrollment = calendarSeriesHorizonEnrollmentComposition(fingerprint, true);
  const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
    id: 'zero.calendar.series.horizon.cutoff.native.v1',
    normalizeBinding(value) {
      const bound = enrollment.writerAdmission.normalizeBinding(value);
      if (calendarRecord(bound).realmFingerprint !== fingerprint()) throw new CalendarError('CALENDAR_FORBIDDEN');
      return bound;
    },
    snapshot(context) {
      requireMarker(context.get(t.state, 'application'));
      return enrollment.writerAdmission.snapshot(context);
    },
    validate(context, operation, before) {
      requireMarker(context.get(t.state, 'application'));
      // The registered human command checks owner and actor inside the
      // transaction and still uses the external Guardian COMMIT fence.
      if (operation.type === 'command' && operation.name === CALENDAR_SERIES_HORIZON_STOP_COMMAND) return;
      return enrollment.writerAdmission.validate(context, operation, before);
    },
    project: () => ({ version: 27 }),
  });
  return {
    writerAdmission: admission,
    commands: { ...enrollment.commands,
      [CALENDAR_SERIES_HORIZON_STOP_COMMAND]: (context: DatabaseWriteCommandContext, input: DatabaseSerializableValue) =>
        acceptCalendarSeriesHorizonStop(context, input, fingerprint()) as unknown as DatabaseSerializableValue,
    },
    queries: { ...enrollment.queries,
      [CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT]: (context: DatabaseReadQueryContext, input: DatabaseSerializableValue) => calendarRead(() =>
        preflightCalendarSeriesChildEdit(context, input, undefined, true) as unknown as DatabaseSerializableValue),
      [CALENDAR_SERIES_CHILD_EDIT_RECEIPT]: (context: DatabaseReadQueryContext, input: DatabaseSerializableValue) => calendarRead(() =>
        readCalendarSeriesChildEditReceipt(context, input, true) as unknown as DatabaseSerializableValue),
      [CALENDAR_SERIES_HORIZON_STOP_RECEIPT_QUERY]: (context: DatabaseReadQueryContext, input: DatabaseSerializableValue) => calendarRead(() => {
        requireMarker(context.database.query<{ version: number }>(`SELECT version FROM main.${t.state} WHERE id='application'`).get());
        return readCalendarSeriesHorizonStopReceipt(context, input) as unknown as DatabaseSerializableValue;
      }),
    },
  };
}

export const calendarSeriesHorizonCutoffRealm = defineDatabaseRealm({
  name: prior.name,
  version: '27',
  tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_HORIZON_CUTOFF_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '027', tables }],
  ...calendarSeriesHorizonCutoffComposition((): string => calendarSeriesHorizonCutoffRealm.fingerprint),
});
