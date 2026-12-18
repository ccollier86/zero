/** Synthetic populated v15. The next two migrations only add indexes, so the table declarations stay identical. */
import { defineDatabaseRealm } from '../../databases/database-realm';
import { messagingRealm } from '../realm';

export const preInboxMessagingRealm = defineDatabaseRealm({
  name: messagingRealm.name, version: '15', tables: messagingRealm.tables,
  migrations: messagingRealm.migrations.filter(value => value.version <= '015'),
  commands: messagingRealm.commands,
  queries: Object.fromEntries(Object.entries(messagingRealm.queries).filter(([name]) => name !== 'messaging.direct.match')),
});
