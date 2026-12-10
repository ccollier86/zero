/** Fixed private 029 issuer for durably attesting a stopped attempt. */
import { defineDatabaseRealm, type DatabaseReadQueryContext, type DatabaseWriteCommandContext } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarCommand, calendarRead, CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_SETTLEMENT_MIGRATION, CALENDAR_SERIES_HORIZON_SETTLEMENT_TABLES as t,
  calendarSeriesHorizonSettlementTables } from './realm-series-horizon-settlement-migration';
import { calendarSeriesHorizonRecoveryComposition, calendarSeriesHorizonRecoveryRealm as prior } from './series-horizon-recovery-realm';
import { certifyCalendarSeriesHorizonStopSettlementOnWriter, readCalendarSeriesHorizonStopSettlement } from './series-horizon-stop-settlement-store';
import { CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_COMMAND as command, CALENDAR_SERIES_HORIZON_STOP_SETTLEMENT_QUERY as query,
  calendarSeriesHorizonControlOwner, verifyCalendarSeriesHorizonControlEnvelope } from './series-native-transport';
import { calendarRecord } from './validation';

const tables = calendarSeriesHorizonSettlementTables();
function requireMarker(marker: { readonly version?: unknown } | null | undefined): void {
  if (marker?.version !== 29) throw new CalendarError('CALENDAR_NOT_READY');
}
export function calendarSeriesHorizonSettlementComposition(fingerprint: () => string) {
  const recovery = calendarSeriesHorizonRecoveryComposition(fingerprint);
  const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
    id: 'zero.calendar.series.horizon.stop-settlement.native.v1',
    normalizeBinding: recovery.writerAdmission.normalizeBinding,
    snapshot(context) {
      requireMarker(context.get(t.state, 'application'));
      return recovery.writerAdmission.snapshot(context);
    },
    validate(context, operation, before) {
      requireMarker(context.get(t.state, 'application'));
      if (operation.type === 'command' && operation.name === command) {
        calendarCommand(() => {
          const { owner } = verifyCalendarSeriesHorizonControlEnvelope(context.policy, operation.input, command);
          const local = context.get('_calendar_owner', 'application');
          if (owner.realm_fingerprint !== fingerprint() || local?.scope_id !== owner.scope_id || local.owner_id !== owner.owner_id) {
            throw new CalendarError('CALENDAR_FORBIDDEN');
          }
        });
        return;
      }
      return recovery.writerAdmission.validate(context, operation, before);
    },
    project: () => ({ version: 29 }),
  });

  return {
    writerAdmission: admission,
    commands: { ...recovery.commands,
      [command]: (context: DatabaseWriteCommandContext, input: DatabaseSerializableValue) => calendarCommand(() => context.db.transaction(() => {
        requireMarker(context.db.get(t.state, 'application'));
        const { owner, payload } = verifyCalendarSeriesHorizonControlEnvelope(context.writerPolicy, input, command);
        if (owner.realm_fingerprint !== fingerprint()) throw new CalendarError('CALENDAR_FORBIDDEN');
        return certifyCalendarSeriesHorizonStopSettlementOnWriter(context, owner, payload) as unknown as DatabaseSerializableValue;
      })),
    },
    queries: { ...recovery.queries,
      [query]: (context: DatabaseReadQueryContext, input: DatabaseSerializableValue) => calendarRead(() => {
        requireMarker(context.database.query<{ version: number }>(`SELECT version FROM main.${t.state} WHERE id='application'`).get());
        const r = calendarRecord(input, ['owner', 'request']);
        if (Object.keys(r).length !== 2) throw new CalendarError('CALENDAR_INPUT_INVALID');
        return readCalendarSeriesHorizonStopSettlement(context, calendarSeriesHorizonControlOwner(r.owner, fingerprint()), r.request) as unknown as DatabaseSerializableValue;
      }),
    },
  };
}

export const calendarSeriesHorizonSettlementRealm = defineDatabaseRealm({
  name: prior.name, version: '29', tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_HORIZON_SETTLEMENT_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '029', tables }],
  ...calendarSeriesHorizonSettlementComposition((): string => calendarSeriesHorizonSettlementRealm.fingerprint),
});
