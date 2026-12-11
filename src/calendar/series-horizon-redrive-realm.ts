/** Fixed native issuer. An unreleased private 030 profile, not app config. */
import { defineDatabaseRealm } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarRead, CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, CALENDAR_SERIES_CHILD_EDIT_RECEIPT } from './series-child-edit-wire';
import { preflightCalendarSeriesChildEdit, readCalendarSeriesChildEditReceipt } from './series-child-edit-writer';
import { CALENDAR_SERIES_HORIZON_REDRIVE_MIGRATION, CALENDAR_SERIES_HORIZON_REDRIVE_TABLES as t,
  calendarSeriesHorizonRedriveTables } from './realm-series-horizon-redrive-migration';
import { CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY } from './series-horizon-attempt-lineage';
import { acceptCalendarSeriesHorizonRedrive, CALENDAR_SERIES_HORIZON_REDRIVE_COMMAND, CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_QUERY,
  readCalendarSeriesHorizonAttempt, readCalendarSeriesHorizonRedriveReceipt } from './series-horizon-redrive-store';
import { calendarSeriesHorizonSettlementComposition, calendarSeriesHorizonSettlementRealm as prior } from './series-horizon-settlement-realm';

const tables = calendarSeriesHorizonRedriveTables();
export function calendarSeriesHorizonRedriveComposition(fingerprint: () => string): {
  writerAdmission: DatabaseWriterAdmissionDefinition;
  commands: import('../databases/database-realm').DatabaseWriteCommandRegistry;
  queries: import('../databases/database-realm').DatabaseReadQueryRegistry;
} {
  const settlement = calendarSeriesHorizonSettlementComposition(fingerprint);
  function requireMarker(marker: { readonly version?: unknown } | null | undefined): void {
    if (marker?.version !== 30) throw new CalendarError('CALENDAR_NOT_READY');
  }
  const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
    id: 'zero.calendar.series.horizon.redrive.native.v1',
    normalizeBinding: settlement.writerAdmission.normalizeBinding,
    snapshot(context) {
      requireMarker(context.get(t.state, 'application'));
      return settlement.writerAdmission.snapshot(context);
    },
    validate(context, operation, before) {
      requireMarker(context.get(t.state, 'application'));
      // This registered human command still has the external Guardian commit
      // fence. The writer validates exact scope, actor, source and receipt.
      if (operation.type === 'command' && operation.name === CALENDAR_SERIES_HORIZON_REDRIVE_COMMAND) return;
      return settlement.writerAdmission.validate(context, operation, before);
    },
    project: () => ({ version: 30 }),
  });
  return {
    writerAdmission: admission,
    commands: { ...settlement.commands, [CALENDAR_SERIES_HORIZON_REDRIVE_COMMAND]: (context, input) =>
      acceptCalendarSeriesHorizonRedrive(context, input, fingerprint()) as unknown as DatabaseSerializableValue },
    queries: { ...settlement.queries,
      [CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT]: (context, input) =>
        calendarRead(() => preflightCalendarSeriesChildEdit(context, input, undefined, true, true) as unknown as DatabaseSerializableValue),
      [CALENDAR_SERIES_CHILD_EDIT_RECEIPT]: (context, input) =>
        calendarRead(() => readCalendarSeriesChildEditReceipt(context, input, true, true) as unknown as DatabaseSerializableValue),
      [CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_QUERY]: (context, input) =>
        calendarRead(() => readCalendarSeriesHorizonRedriveReceipt(context, input) as unknown as DatabaseSerializableValue),
      [CALENDAR_SERIES_HORIZON_ATTEMPT_QUERY]: (context, input) =>
        calendarRead(() => readCalendarSeriesHorizonAttempt(context, input, fingerprint()) as unknown as DatabaseSerializableValue),
    },
  };
}
export const calendarSeriesHorizonRedriveRealm = defineDatabaseRealm({
  name: prior.name, version: '30', tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_HORIZON_REDRIVE_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '030', tables }],
  ...calendarSeriesHorizonRedriveComposition((): string => calendarSeriesHorizonRedriveRealm.fingerprint),
});
