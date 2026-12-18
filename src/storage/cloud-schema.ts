/** Read-only admission for managed SYSTEM databases with automatic migrations disabled. */
import { defineStorageCloud } from '../migrations/definitions/055_storage_cloud_schema';
import type { ReactiveDB } from '../sync/reactive-db';

/** SQLite omits IF NOT EXISTS when persisting CREATE statements in sqlite_master. */
function canonical(sql: string): string {
  return sql.replace(/\bIF\s+NOT\s+EXISTS\s+/gi, '').replace(/\s+/g, ' ').trim();
}

/** Check the immutable 055 objects before the storage plugin can bootstrap or bind drives. */
export function requireStorageCloudSchema(db: Pick<ReactiveDB, 'prepare'>, configured: boolean): void {
  // Removing cloud configuration does not turn previously bound files back into local files.
  if (!configured && !db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table'
    AND name IN ('_storage_cloud_drives', '_storage_cloud_bytes', '_storage_cloud_refs') LIMIT 1`).get()) return;

  const lookup = db.prepare('SELECT sql FROM sqlite_master WHERE name=? COLLATE NOCASE');
  defineStorageCloud(sql => {
    const expected = canonical(sql);
    const name = /^CREATE (?:UNIQUE )?(?:TABLE|INDEX|TRIGGER) (\w+)\b/.exec(expected)?.[1];
    const existing = name && lookup.get(name) as { sql: string | null } | null;
    if (!existing || !existing.sql || canonical(existing.sql) !== expected) {
      throw new Error('[storage] Cloud storage requires a complete SYSTEM migration 055. Check the schema before starting with migrate: false.');
    }
  });
}
