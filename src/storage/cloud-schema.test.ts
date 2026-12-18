/** Pinned managed installations must never silently install or repair migration 055. */
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../frontend/server/app-factory';
import type { AppConfig } from '../frontend/server/types';
import { defineStorageCloud } from '../migrations/definitions/055_storage_cloud_schema';
import { createReactiveDB } from '../sync/reactive-db';
import { packageScratch } from '../test-support/package-storage';
import { allocateSyntheticFixture } from '../test-support/synthetic-fixture';
import { requireStorageCloudSchema } from './cloud-schema';

test('a missing or changed cloud object fails read-only admission even after removing cloud configuration', () => {
  const db = createReactiveDB({ mode: 'memory' });
  try {
    requireStorageCloudSchema(db, false);
    expect(() => requireStorageCloudSchema(db, true)).toThrow('SYSTEM migration 055');
    defineStorageCloud(sql => db.exec(sql));
    db.prepare("INSERT INTO _storage_cloud_drives (drive_id,backend) VALUES ('existing','remote')").run();
    requireStorageCloudSchema(db, true);
    requireStorageCloudSchema(db, false);
    db.exec('DROP INDEX storage_cloud_public');
    for (const configured of [true, false]) {
      expect(() => requireStorageCloudSchema(db, configured)).toThrow('SYSTEM migration 055');
    }
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='storage_cloud_public'").get()).toBeNull();
    db.exec('CREATE INDEX storage_cloud_public ON _storage_cloud_bytes(release_for)');
    expect(() => requireStorageCloudSchema(db, true)).toThrow('SYSTEM migration 055');
    db.exec('DROP INDEX storage_cloud_public');
    defineStorageCloud(sql => db.exec(sql));
    db.exec('DROP TRIGGER storage_cloud_last_reference');
    expect(() => requireStorageCloudSchema(db, false)).toThrow('SYSTEM migration 055');
    expect(db.prepare('SELECT drive_id,backend FROM _storage_cloud_drives').all())
      .toEqual([{ drive_id: 'existing', backend: 'remote' }]);
  } finally { db.dispose(); }
});

test('file-backed managed cloud startup requires the existing 055 schema when migrations are disabled', async () => {
  const fixture = await allocateSyntheticFixture(packageScratch, 'pinned-cloud');
  const root = fixture.root;
  const system = join(root, 'system.db');
  const start = async (memory: boolean, configured = true) => {
    const config: AppConfig = {
      projectRoot: root, migrate: false, tables: {},
      db: memory ? { mode: 'memory' } : { mode: 'file', path: join(root, 'app.db') },
      systemDb: memory ? { mode: 'memory' } : { mode: 'file', path: system },
      auth: { bootstrap: 'public' }, workflows: false, email: false, ai: false, kv: false,
      vector: false, pdf: false, stateSync: false, observability: { console: false },
      storage: configured ? { studio: { enabled: true }, cloud: { buckets: {}, drives: { sample: 'local' } } } : {},
      appDir: join(root, 'app'), outDir: join(root, 'build'), generatedDir: join(root, 'generated'),
      storageDir: join(root, 'storage'), serverPluginsDir: false, serverResourcesDir: false,
      serverMiddlewareDir: false, serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false,
    };
    const app = await createApp(config);
    try { app.listen({ hostname: '127.0.0.1', port: 0 }); }
    finally { await app.stop(true); }
  };
  try {
    await mkdir(join(root, 'app'));
    await start(false, false);
    await expect(start(false)).rejects.toThrow('SYSTEM migration 055');
    const db = new Database(system);
    try {
      expect(db.query("SELECT name FROM sqlite_master WHERE name GLOB '_storage_cloud_*'").all()).toEqual([]);
      defineStorageCloud(sql => db.exec(sql));
    } finally { db.close(); }
    await start(false);
    await start(true);
  } finally { await fixture.cleanup(); }
}, 30_000);
