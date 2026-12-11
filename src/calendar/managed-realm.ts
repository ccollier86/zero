/** Production scheduling profile. Fabric admits only this fixed registry and
 * the pinned, cumulative schema at each step of the private calendar ledger. */
import { defineDatabaseRealm } from '../databases/database-realm';
import { calendarSeriesHorizonRedriveRealm as prior, calendarSeriesHorizonRedriveComposition } from './series-horizon-redrive-realm';
import { calendarBookingTables, CALENDAR_BOOKING_MIGRATION, calendarBookingCommands, calendarBookingQueries } from './self-booking-realm';
import { calendarReminderTables, CALENDAR_REMINDER_MIGRATION, calendarReminderCommands, calendarReminderQueries } from './reminder-realm';
import { clinicalTables, CALENDAR_CLINICAL_MIGRATION, setCalendarClinical, withClinicalProjection } from './clinical';
import { guardCalendarLegacySeriesAction } from './series-legacy-action-guard';
import { preparationQuery } from './series-preparation-query';
import { installSparseDirectory, sparseTables } from './series-sparse-schema';

import { changeTables, installSeriesChanges } from './series-change-schema';
import { reviewSeriesChange, checkSeriesChange } from './series-change';

const native = calendarSeriesHorizonRedriveComposition((): string => managedCalendarRealm.fingerprint);
const booking = calendarBookingTables(), reminders = calendarReminderTables();
const tables = Object.freeze({ ...reminders, ...clinicalTables, ...sparseTables, ...changeTables });
const scheduling = {
  ...CALENDAR_CLINICAL_MIGRATION,
  description: 'Calendar visit progress and recurring resource obligations',
  up(database: Parameters<typeof installSparseDirectory>[0]) {
    CALENDAR_CLINICAL_MIGRATION.up(database);
    installSparseDirectory(database);
    installSeriesChanges(database);
  },
};
const features = Object.freeze({ ...calendarBookingCommands, ...calendarReminderCommands,
  'calendar.appointment.clinical': guardCalendarLegacySeriesAction(setCalendarClinical) });
export const managedCalendarRealm = defineDatabaseRealm({
  name: prior.name, version: '33', tables,
  migrations: [...prior.migrations, CALENDAR_BOOKING_MIGRATION, CALENDAR_REMINDER_MIGRATION, scheduling],
  migrationTableStages: [...prior.migrationTableStages!, { version: '031', tables: booking }, { version: '032', tables: reminders }, { version: '033', tables }],
  writerAdmission: {
    ...native.writerAdmission,
    id: 'zero.calendar.managed.v1',
    validate(context, operation, before) {
      if (operation.type === 'command' && Object.hasOwn(features, operation.name)) return;
      native.writerAdmission.validate(context, operation, before);
    },
    project: () => ({ version: 33 }),
  },
  commands: { ...native.commands, ...features },
  queries: { ...native.queries, ...calendarBookingQueries, ...calendarReminderQueries,
    'calendar.series.reviewChange': reviewSeriesChange,
    'calendar.series.checkChange': checkSeriesChange,
    'calendar.series.preparation': preparationQuery((): string => managedCalendarRealm.fingerprint),
    'calendar.appointment': withClinicalProjection(native.queries['calendar.appointment']!),
    'calendar.appointments': withClinicalProjection(native.queries['calendar.appointments']!),
    'calendar.appointmentsByDate': withClinicalProjection(native.queries['calendar.appointmentsByDate']!),
    'calendar.appointmentTransitions': withClinicalProjection(native.queries['calendar.appointmentTransitions']!, true),
  },
});
