/** Explicit source/MEMORY qualification only. Do not register an actor entry,
 * writable JSON command or default managed configuration for this profile. */
import { defineDatabaseRealm, type DatabaseReadQueryHandler } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import { calendarRead } from './error';
import { calendarSeriesChildrenRealm as prior } from './series-children-realm';
import { CALENDAR_SERIES_CHILD_EDIT_MIGRATION, calendarSeriesChildEditTables } from './realm-series-child-edit-migration';
import { CALENDAR_SERIES_CHILD_EDIT_READ, prepareCalendarSeriesChildEditOnWriter } from './series-child-edit-writer';

const preparation: DatabaseReadQueryHandler = (context, input) =>
  calendarRead(() => prepareCalendarSeriesChildEditOnWriter(context, input)) as unknown as DatabaseSerializableValue;
const tables = calendarSeriesChildEditTables();

export const calendarSeriesChildEditRealm = defineDatabaseRealm({
  name: prior.name,
  version: '23',
  tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_CHILD_EDIT_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '023', tables }],
  writerAdmission: prior.writerAdmission,
  commands: prior.commands,
  queries: { ...prior.queries, [CALENDAR_SERIES_CHILD_EDIT_READ]: preparation },
});
