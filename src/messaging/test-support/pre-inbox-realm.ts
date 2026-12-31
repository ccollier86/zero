/** Synthetic populated v15. Indexes arrive in 016/017 and the notification queue in 018. */
import { defineDatabaseRealm } from '../../databases/database-realm';
import { messagingRealm } from '../realm';

export const preInboxMessagingRealm = defineDatabaseRealm({
  name: messagingRealm.name, version: '15',
  tables: Object.fromEntries(Object.entries(messagingRealm.tables).filter(([name]) => name !== 'messaging_notification_reads')),
  migrations: messagingRealm.migrations.filter(value => value.version <= '015'),
  commands: messagingRealm.commands,
  queries: Object.fromEntries(Object.entries(messagingRealm.queries).filter(([name]) => name !== 'messaging.direct.match')),
});
