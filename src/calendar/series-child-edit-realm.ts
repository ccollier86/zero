/** Fixed private actor realm; never selected by ordinary application config. */
import { defineDatabaseRealm, type DatabaseReadQueryHandler } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarCommand, calendarRead, CalendarError } from './error';
import { calendarSeriesChildrenRealm as prior } from './series-children-realm';
import { CALENDAR_SERIES_CHILD_EDIT_MIGRATION, CALENDAR_SERIES_CHILD_EDIT_TABLES as editTables, calendarSeriesChildEditTables } from './realm-series-child-edit-migration';
import { CALENDAR_SERIES_CHILD_TABLES as selectedTables } from './realm-series-children-migration';
import { CALENDAR_SERIES_CHILD_EDIT_READ, prepareCalendarSeriesChildEditOnWriter, preflightCalendarSeriesChildEdit, readCalendarSeriesChildEditReceipt,
  runAdmittedCalendarSeriesChildEdit, calendarSeriesChildEditReceiptBatchId } from './series-child-edit-writer';
import { CALENDAR_SERIES_CHILD_EDIT_COMMAND, CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, CALENDAR_SERIES_CHILD_EDIT_RECEIPT } from './series-child-edit-wire';
import { verifyCalendarSeriesChildEditEnvelope } from './series-native-transport';

const read = (handler: (context: Parameters<DatabaseReadQueryHandler>[0], input: unknown) => unknown): DatabaseReadQueryHandler =>
  (context, input) => calendarRead(() => handler(context, input)) as DatabaseSerializableValue;
const tables = calendarSeriesChildEditTables();
const previousAdmission = prior.writerAdmission!;
const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
  id: 'zero.calendar.series.children.edit.native.v1',
  normalizeBinding: previousAdmission.normalizeBinding,
  snapshot: context => previousAdmission.snapshot(context),
  validate(context, operation, before) {
    if (operation.type !== 'command' || operation.name !== CALENDAR_SERIES_CHILD_EDIT_COMMAND) {
      return previousAdmission.validate(context, operation, before);
    }
    calendarCommand(() => {
      if (context.get(selectedTables.state, 'application')?.version !== 22) throw new CalendarError('CALENDAR_NOT_READY');
      const frame = verifyCalendarSeriesChildEditEnvelope(context.policy, operation.input);
      // Admission runs after the tracked mutation, just before Fabric saves its
      // transport receipt. The canonical human declaration must already exist.
      const declaration = context.get(editTables.declarations, calendarSeriesChildEditReceiptBatchId(frame.request.receiptId));
      if (declaration?.scope_id !== frame.owner.scope_id || declaration.owner_id !== frame.owner.owner_id
        || declaration.receipt_id !== frame.request.receiptId || declaration.intent_digest !== frame.request.intentDigest) throw new CalendarError('CALENDAR_STATE_INVALID');
    });
    return undefined;
  },
  project: () => ({ version: 23 }),
});

export const calendarSeriesChildEditRealm = defineDatabaseRealm({
  name: prior.name,
  version: '23',
  tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_CHILD_EDIT_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '023', tables }],
  writerAdmission: admission,
  commands: { ...prior.commands, [CALENDAR_SERIES_CHILD_EDIT_COMMAND]: (context, input) => calendarCommand(() => {
    const frame = verifyCalendarSeriesChildEditEnvelope(context.writerPolicy, input);
    if (frame.ownerTransition) throw new CalendarError('CALENDAR_FORBIDDEN');
    return runAdmittedCalendarSeriesChildEdit(context, frame);
  }) as unknown as DatabaseSerializableValue },
  queries: { ...prior.queries, [CALENDAR_SERIES_CHILD_EDIT_READ]: read(prepareCalendarSeriesChildEditOnWriter),
    [CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT]: read(preflightCalendarSeriesChildEdit), [CALENDAR_SERIES_CHILD_EDIT_RECEIPT]: read(readCalendarSeriesChildEditReceipt) },
});
