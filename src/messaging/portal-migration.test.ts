/** Release-pinned migration history. Portal routing appends indexes; it must never rewrite published 2.8.0 migrations. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlatformSQLiteService } from '../persistence';
import { DatabaseRuntime } from '../databases/database-runtime';
import { messagingRealm } from './realm';

test('portal indexes, membership history and group lookup preserve published messaging migrations', () => {
  // Read from archive commit 00e1ffcb388a606b82e38f8e5bc64db24882c08e,
  // SHA-256 56f699821cf26aaad587e587cc42c8b959f53749acf5a220f70d79d7dec6e020.
  const released = [
    'b7dc81504b79959e4ce10ee13f442a95516851c5a7ddb0ab5dfb25560b3ab811',
    'bc7e5ed3f19ecba2cd691feaece48b4649a8227897e3b7470d0aaf8d23749bd8',
    '73a16c8520f9ee4afa728ea0a13720a9a55b5ea3379e62c41151263316c615de',
    '50909a7a4a144f6a90c3cef798a5b0fce5c5f7fb897a4ef4a61c7ab6c4b81f6e',
    '669d2873e6a8ce2cbbe2f6eed62f8a87665f942eb87b221f51dd24a54c4c9e7d',
    'c8da67b94e0ea74b65d86936048f3e04d2c59ce89844714877178f21bb493290',
    '9815b0f68c8d34602f28f420c59b1064e8d7febf70c59486a9123ab6e0c6b004',
    'd9012328296a7f4799792efe76d87fb4795af186a807e8fdfe048629e1cbbccb',
    'cc4c85546d3a9142f05994472055c6c43a8fb4fd2431ed265a7a6375bf3b09c2',
  ];
  expect(messagingRealm.version).toBe('18');
  expect(messagingRealm.migrationChecksums.slice(0, 9).map(value => value.checksum)).toEqual(released);
  // Pin both additions from the Zero 2.12.0 main release (9d5cf1c6).
  expect(messagingRealm.migrationChecksums.slice(9, 11)).toEqual([
    { version: '010', checksum: '0943e36fe4d86cc4f652a5f65a9b1354d195f175179bb430f9074f409952e15d' },
    { version: '011', checksum: '833083d02da8dd29b0937ec390eac3d14e5d007eb1d884ae6a324ceef529436d' },
  ]);
  expect(messagingRealm.migrationChecksums.slice(11, 14)).toEqual([
    { version: '012', checksum: '6117b4ed9728e6d2b2f72a8eb8d11ec721f08ea9dbcab16647821396503e5824' },
    { version: '013', checksum: 'b85259ff5b96596b920dd56668c4bffe2e04efe4bc8fd7f382dd53e50ba9455f' },
    { version: '014', checksum: 'b4461a38010761866d3cdb1b41f11e39ec52881b070bbd025baa1f2c23cf02e6' },
  ]);
  // Pin the mention column from Zero 2.16.1 (c468128c).
  expect(messagingRealm.migrationChecksums[14]).toEqual({ version: '015', checksum: 'd9cf22f3f9227907df40dcad828707e2fd074161cdd4e889ec670e6db101cb1e' });
  // Preserve the 2.21.0 indexes and append only the empty cursor queue.
  expect(messagingRealm.migrationChecksums.slice(15, 17)).toEqual([
    { version: '016', checksum: '4dc1e44383a6932cac8b511604a7a48b3f5db433169268d4462ebd3fa7dd8e26' },
    { version: '017', checksum: '761a4a88ab04ba2c0a5d4096a5c89358c5e164c80d42166ebd7189d2201f0d18' },
  ]);
  expect(messagingRealm.migrationChecksums.slice(17).map(entry => entry.version)).toEqual(['018']);
});

test('opening a populated revision 17 actor adds only the empty indexed receipt queue', () => {
  const root = mkdtempSync(join(tmpdir(), 'zero-queue-upgrade-')), path = join(root, 'private.db');
  const { messaging_notification_reads: queue, ...existing } = messagingRealm.tables;
  const open = (upgrade: boolean) => DatabaseRuntime.open({ id: 'notice-upgrade', role: 'named',
    sqlite: createPlatformSQLiteService({ mode: 'file', path }), ownsSQLite: true, migrate: true, migrationLog() {},
    migrations: upgrade ? messagingRealm.migrations : messagingRealm.migrations.slice(0, 17), tables: upgrade ? messagingRealm.tables : existing });
  try {
    expect(queue).toBeDefined();
    const old = open(false);
    const block = { id: 'block', scope_id: 'application', participant_id: 'alice', target_id: 'bob', created_at: 123 };
    try { old.db.createStrict('messaging_blocks', block); } finally { old.close(); }
    const current = open(true);
    try {
      expect(current.db.get('messaging_blocks', block.id)).toMatchObject(block);
      const db = current.db.getRawDatabase();
      const query = 'SELECT * FROM messaging_notification_reads WHERE scope_id=? ORDER BY queued_at,id LIMIT 1';
      expect(db.query(query).all('application')).toEqual([]);
      const plan = db.query<{ detail: string }, [string]>('EXPLAIN QUERY PLAN ' + query).all('application').map(row => row.detail).join(' ');
      expect(plan).toContain('INDEX messaging_notice_read_work');
      expect(plan).not.toMatch(/SCAN|TEMP B-TREE/);
    } finally { current.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
