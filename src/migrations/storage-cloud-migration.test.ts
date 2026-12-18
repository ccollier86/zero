/** An older runtime must not interpret remote object references as local CAS. */
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { migrations } from './index';
import { Migrator } from './migrator';

test('055 adds empty placement records, preserves populated local state and refuses older registries', () => {
  const db = new Database(':memory:');
  const config = { database: db, dbPath: ':memory:', createBackups: false, log: () => undefined };
  const previous = new Migrator({
    ...config,
    migrations: migrations.filter((entry) => entry.version < '055'),
  });
  const latest = new Migrator({
    ...config,
    migrations: migrations.filter((entry) => entry.version <= '055'),
  });
  try {
    previous.run();
    db.exec(`CREATE TABLE IF NOT EXISTS _storage_blobs (
      checksum TEXT PRIMARY KEY, size_bytes INTEGER NOT NULL,
      ref_count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
    )`);
    db.run("INSERT INTO _storage_blobs VALUES ('legacy',32,2,1)");
    const original = db.query('SELECT * FROM _storage_blobs').all();
    expect(latest.run()).toEqual(['055']);
    expect(latest.run()).toEqual([]);
    expect(db.query('SELECT * FROM _storage_blobs').all()).toEqual(original);
    for (const table of ['drives', 'bytes', 'readers', 'refs', 'operations', 'namespaces']) {
      expect(db.query('SELECT * FROM _storage_cloud_' + table).all()).toEqual([]);
    }
    expect(() => previous.run()).toThrow('unknown applied migration 055');
  } finally {
    latest.dispose();
    previous.dispose();
    db.close();
  }
});
