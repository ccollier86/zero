/** Fixed private028 issuer. Does not open or adopt populated historical series. */
import { defineDatabaseRealm, type DatabaseReadQueryContext, type DatabaseWriteCommandContext } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarCommand, calendarRead, CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_RECOVERY_MIGRATION, CALENDAR_SERIES_HORIZON_RECOVERY_TABLES as t,
  calendarSeriesHorizonRecoveryTables } from './realm-series-horizon-recovery-migration';
import { calendarSeriesHorizonCutoffComposition, calendarSeriesHorizonCutoffRealm as prior } from './series-horizon-cutoff-realm';
import { readCalendarSeriesHorizonStopQueue, settleCalendarSeriesHorizonStopQueueOnWriter } from './series-horizon-stop-queue';
import { CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND, CALENDAR_SERIES_HORIZON_STOP_RECOVERY_QUERY,
  calendarSeriesHorizonControlOwner, verifyCalendarSeriesHorizonControlEnvelope } from './series-native-transport';
import { calendarRecord } from './validation';

const tables = calendarSeriesHorizonRecoveryTables();
function requireMarker(marker: { readonly version?: unknown } | null | undefined): void {
  if (marker?.version !== 28) throw new CalendarError('CALENDAR_NOT_READY');
}
/** Only fixed native successor modules supply the issuer callback. */
export function calendarSeriesHorizonRecoveryComposition(fingerprint: () => string) {
  const cutoff = calendarSeriesHorizonCutoffComposition(fingerprint);
  const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
    id: 'zero.calendar.series.horizon.stop-recovery.native.v1',
    normalizeBinding: cutoff.writerAdmission.normalizeBinding,
    snapshot(context) {
      requireMarker(context.get(t.state, 'application'));
      return cutoff.writerAdmission.snapshot(context);
    },
    validate(context, operation, before) {
      requireMarker(context.get(t.state, 'application'));
      if (operation.type === 'command' && operation.name === CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND) {
        const { owner } = verifyCalendarSeriesHorizonControlEnvelope(context.policy, operation.input, CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND);
        const local = context.get('_calendar_owner', 'application');
        if (owner.realm_fingerprint !== fingerprint() || local?.scope_id !== owner.scope_id || local.owner_id !== owner.owner_id) {
          throw new CalendarError('CALENDAR_FORBIDDEN');
        }
        return;
      }
      return cutoff.writerAdmission.validate(context, operation, before);
    },
    project: () => ({ version: 28 }),
  });
  return {
    writerAdmission: admission,
    commands: { ...cutoff.commands,
      [CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND]: (context: DatabaseWriteCommandContext, input: DatabaseSerializableValue) => calendarCommand(() => context.db.transaction(() => {
        requireMarker(context.db.get(t.state, 'application'));
        const { owner, payload } = verifyCalendarSeriesHorizonControlEnvelope(context.writerPolicy, input, CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND);
        if (owner.realm_fingerprint !== fingerprint()) throw new CalendarError('CALENDAR_FORBIDDEN');
        return settleCalendarSeriesHorizonStopQueueOnWriter(context, owner, payload) as unknown as DatabaseSerializableValue;
      })),
    },
    queries: { ...cutoff.queries,
      [CALENDAR_SERIES_HORIZON_STOP_RECOVERY_QUERY]: (context: DatabaseReadQueryContext, input: DatabaseSerializableValue) => calendarRead(() => {
        requireMarker(context.database.query<{ version: number }>(`SELECT version FROM main.${t.state} WHERE id='application'`).get());
        const r = calendarRecord(input, ['owner', 'request']);
        if (Object.keys(r).length !== 2) throw new CalendarError('CALENDAR_INPUT_INVALID');
        const owner = calendarSeriesHorizonControlOwner(r.owner, fingerprint());
        return readCalendarSeriesHorizonStopQueue(context, owner, r.request) as unknown as DatabaseSerializableValue;
      }),
    },
  };
}

export const calendarSeriesHorizonRecoveryRealm = defineDatabaseRealm({
  name: prior.name,
  version: '28',
  tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_HORIZON_RECOVERY_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '028', tables }],
  ...calendarSeriesHorizonRecoveryComposition((): string => calendarSeriesHorizonRecoveryRealm.fingerprint),
});
