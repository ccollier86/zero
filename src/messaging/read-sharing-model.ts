/** Private per-member preferences and a bounded ledger of explicitly acknowledged direct-message ranges. */
import type { Migration } from '../migrations/migrator';
import { quoteSqlIdentifier } from '../sync/identity';
import type { TableSchema } from '../sync/types';

export const MESSAGING_READ_SHARING_TABLES: Record<string, TableSchema> = {
  messaging_read_sharing: {
    id: 'TEXT PRIMARY KEY', scope_id: 'TEXT NOT NULL', conversation_id: 'TEXT NOT NULL', participant_id: 'TEXT NOT NULL',
    enabled: 'INTEGER NOT NULL', revision: 'INTEGER NOT NULL', after_sequence: 'INTEGER NOT NULL', next_slot: 'INTEGER NOT NULL',
  },
  messaging_read_events: {
    id: 'TEXT PRIMARY KEY', scope_id: 'TEXT NOT NULL', reader_key: 'TEXT NOT NULL', from_sequence: 'INTEGER NOT NULL',
    through_sequence: 'INTEGER NOT NULL', read_at: 'INTEGER NOT NULL',
  },
};

export const MESSAGING_READ_SHARING_MIGRATION: Migration = {
  version: '014', description: 'Explicit direct read sharing and indexed server acknowledgment ranges', safety: 'safe',
  /** Start empty on upgrades. Existing read cursors convey neither consent nor timestamps. */
  up(database) {
    for (const [table, columns] of Object.entries(MESSAGING_READ_SHARING_TABLES)) {
      const definitions = Object.entries(columns).map(([key, definition]) => quoteSqlIdentifier(key) + ' ' + definition);
      database.run('CREATE TABLE ' + quoteSqlIdentifier(table) + ' (' + definitions.join(',') + ')');
    }
    database.run('CREATE UNIQUE INDEX messaging_read_coverage ON messaging_read_events(scope_id,reader_key,through_sequence)');
  },
};
