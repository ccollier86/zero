/** Synthetic retained v9 schema using the frozen published migration functions. No runtime ledger edits or production imports. */
import { defineDatabaseRealm } from '../../databases/database-realm';
import { messagingRealm } from '../realm';
// Migration 010 only creates indexes. Both relationship columns arrived in
// 011, so the v9 actor must validate the schema that 001–009 actually create.
const tables = Object.fromEntries(Object.entries(messagingRealm.tables).map(([name, columns]) => [name, { ...columns }]));
delete tables.messaging_members!.relationship_epoch;
delete tables.messaging_conversations!.relationship_epoch;
delete tables.messaging_members!.history_generation;
delete tables.messaging_members!.has_voluntary_history;
delete tables.messaging_messages!.edit_conversation_revision;
delete tables.messaging_messages!.mentions_json;
delete tables.messaging_history_periods;
delete tables.messaging_read_sharing;
delete tables.messaging_read_events;
delete tables.messaging_notification_reads;
export const prePortalMessagingRealm = defineDatabaseRealm({
  name: messagingRealm.name, version: '9', tables,
  migrations: messagingRealm.migrations.filter(value => value.version <= '009'),
  commands: messagingRealm.commands, queries: messagingRealm.queries,
});
