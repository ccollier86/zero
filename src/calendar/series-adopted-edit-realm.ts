/** Fixed private024 successor. No app configuration or public route selects it. */
import { defineDatabaseRealm, type DatabaseReadQueryHandler } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseWriterAdmissionDefinition } from '../databases/database-writer-admission';
import { calendarCommand, calendarRead, CalendarError } from './error';
import { calendarNow } from './hold-time';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_MIGRATION, calendarSeriesOwnerAttachmentTables } from './realm-series-owner-attachment-migration';
import { calendarSeriesChildEditRealm as prior } from './series-child-edit-realm';
import { CALENDAR_SERIES_CHILD_EDIT_COMMAND, CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT } from './series-child-edit-wire';
import { preflightCalendarSeriesChildEdit, runAdmittedCalendarSeriesChildEdit } from './series-child-edit-writer';
import {
  attachCalendarSeriesSelectedOwner, createCalendarSeriesOwnerAttachmentAuthority, inspectCalendarSeriesOwnerAttachmentTarget,
  type CalendarSeriesOwnerAttachmentTransition,
} from './series-owner-attachment';
import { verifyCalendarSeriesChildEditEnvelope } from './series-native-transport';
import { calendarInteger, calendarRecord } from './validation';

/** Query receives only a native broker projection and never writes. On the
 * command side the packet is already verified with this actor's bind key.
 * Live SYSTEM and inode revalidation stays in the parent; the actor itself
 * enforces the real Guardian revision at SQLite commit and exact local rows. */
function attachmentContext(transition: CalendarSeriesOwnerAttachmentTransition, assertEnvelopeCurrent: () => undefined) {
  return createCalendarSeriesOwnerAttachmentAuthority({
    successorRealm: calendarSeriesAdoptedEditRealm, transition,
    assertTransitionCurrent(proven) {
      if (proven.transitionId !== transition.transitionId) throw new CalendarError('CALENDAR_FORBIDDEN');
      return assertEnvelopeCurrent();
    },
  });
}
const tables = calendarSeriesOwnerAttachmentTables();
const previousAdmission = prior.writerAdmission!;
const admission: DatabaseWriterAdmissionDefinition = Object.freeze<DatabaseWriterAdmissionDefinition>({
  id: 'zero.calendar.series.children.adopted-edit.native.v1',
  normalizeBinding: previousAdmission.normalizeBinding,
  snapshot: previousAdmission.snapshot,
  validate: previousAdmission.validate,
  project: () => ({ version: 24 }),
});
const preflight: DatabaseReadQueryHandler = (context, input) => calendarRead(() => preflightCalendarSeriesChildEdit(context, input,
  // A one-shot readonly path to compare lineage, not an authorization to attach.
  (readContext, transition, seriesId) => inspectCalendarSeriesOwnerAttachmentTarget(readContext, attachmentContext(transition, () => undefined), seriesId))) as unknown as DatabaseSerializableValue;

export const calendarSeriesAdoptedEditRealm = defineDatabaseRealm({
  name: prior.name,
  version: '24',
  tables,
  migrations: [...prior.migrations, CALENDAR_SERIES_OWNER_ATTACHMENT_MIGRATION],
  migrationTableStages: [...prior.migrationTableStages!, { version: '024', tables }],
  writerAdmission: admission,
  commands: { ...prior.commands, [CALENDAR_SERIES_CHILD_EDIT_COMMAND]: (context, input) => calendarCommand(() => {
    const frame = verifyCalendarSeriesChildEditEnvelope(context.writerPolicy, input);
    if (frame.owner.realm_fingerprint !== calendarSeriesAdoptedEditRealm.fingerprint) throw new CalendarError('CALENDAR_FORBIDDEN');
    const envelope = calendarRecord(input), issued = calendarInteger(envelope.issuedAtMs), expiry = calendarInteger(envelope.expiresAtMs);
    const assertEnvelopeCurrent = () => {
      const now = calendarNow();
      if (now < issued || now >= expiry) throw new CalendarError('CALENDAR_FORBIDDEN');
      return undefined;
    };
    return runAdmittedCalendarSeriesChildEdit(context, frame,
      (writer, transition, seriesId) => attachCalendarSeriesSelectedOwner(writer, attachmentContext(transition, assertEnvelopeCurrent), seriesId));
  }) as unknown as DatabaseSerializableValue },
  queries: { ...prior.queries, [CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT]: preflight },
});
