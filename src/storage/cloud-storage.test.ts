/** Mixed placements against real local CAS, reactive SQL and an isolated HTTP origin. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReactiveDB, type ReactiveDB } from '../sync/reactive-db';
import {
  cloudBucketFromEnv,
  cloudIdentity,
  resolveStorageCloud,
  type StorageCloudConfig,
} from './cloud-config';
import { createCloudFixture, type CloudFixture } from './cloud-transport.test-fixture';
import { resolveAppStorageConfig } from './storage-config';
import { defineStorageTables, StorageService } from './storage-service';
import { defineStorageStudioTables } from './storage-studio-schema';
import { StorageStudioStore } from './storage-studio-store';
import { LocalStorageAdapter } from './local-adapter';

let db: ReactiveDB, app: StorageService, root: string, origin: CloudFixture;
const user = 'test';
const bytes = new TextEncoder().encode('same file');
function buckets() {
  return {
    released: origin.config('r2', 'public-bucket'),
    east: origin.config('s3', 'east-bucket'),
    west: origin.config('r2', 'west-bucket'),
  };
}

function start(drives?: StorageCloudConfig['drives']) {
  const adapter = new LocalStorageAdapter(root);
  try {
    app = new StorageService(db, adapter, {
      cloud: drives && resolveStorageCloud({ buckets: buckets(), drives }),
    });
  } catch (error) {
    adapter.stop();
    throw error;
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cloud-storage-'));
  origin = createCloudFixture();
  db = createReactiveDB({ mode: 'file', path: join(root, 'system.sqlite') });
  db.exec(
    "CREATE TABLE users(user_id TEXT PRIMARY KEY); CREATE TABLE _auth_tenant_memberships(membership_id TEXT PRIMARY KEY); INSERT INTO users VALUES('test')",
  );
  defineStorageTables(db);
  defineStorageStudioTables(db);
  start();
});
afterEach(async () => {
  try {
    await app.stop();
  } finally {
    db.dispose();
    origin.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

function drive(key: string) {
  const { drive_id } = app.createDrive(user, { name: key });
  const store = new StorageStudioStore(db);
  db.transaction(() => {
    store.insertProfile({
      drive_id,
      drive_key: key,
      owner_kind: 'application',
      owner_id: 'application',
      scope_kind: 'application',
      scope_id: 'application',
      lifecycle: 'ready',
      revision: 1,
      provider: 'local',
      provider_namespace: drive_id,
      isolation_mode: 'shared-cas',
      generation: 1,
      created_by_user_id: user,
      updated_by_user_id: user,
      created_by_membership_id: null,
      updated_by_membership_id: null,
      created_at: 1,
      updated_at: 1,
      ready_at: 1,
      degraded_at: null,
      suspended_at: null,
      deleting_at: null,
      deleted_at: null,
      restoring_at: null,
      failed_at: null,
      failure_code: null,
    });
    app.cloud?.bind(store.getProfile(drive_id)!);
  });
  return drive_id;
}

async function eventually(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); ++i) await Bun.sleep(10);
  expect(check()).toBe(true);
}

async function read(drive: string, path = '/file') {
  const file = await app.download(drive, path);
  return file && new Response(file.stream).text();
}

test('private S3, R2 and local share the logical API without sharing cleanup', async () => {
  await app.stop();
  start({ images: 'west', movies: 'east' });
  const local = drive('docs'),
    r2 = drive('images'),
    s3 = drive('movies');
  const ids = [local, r2, s3];
  const files = await Promise.all(ids.map((id) => app.upload(id, '/file', bytes, 'file', user)));
  expect(new Set(files.map((f) => f.checksum)).size).toBe(1);
  expect(origin.objects.size).toBe(2);
  expect(db.prepare('SELECT ref_count FROM _storage_blobs').all()).toEqual([{ ref_count: 1 }]);
  for (const id of ids) {
    const range = await app.downloadRange(id, '/file', 2, 5);
    expect(await new Response(range!.stream).text()).toBe('me f');
  }
  await app.copyObject(s3, '/file', '/sub/copy');
  await app.moveObject(s3, '/sub/copy', '/renamed');
  await app.deleteObject(s3, '/file');
  expect(await read(s3, '/renamed')).toBe('same file');
  await app.upload(r2, '/file', new Uint8Array([49]), 'file', user, { overwrite: true });
  await eventually(() => origin.objects.size === 2);
  expect(await read(r2)).toBe('1');
  await app.purgeDriveContents(s3);
  await eventually(() => origin.objects.size === 1);
  expect(await read(local)).toBe('same file');
  expect(await read(r2)).toBe('1');
  await app.stop();
  start();
  expect(await read(local)).toBe('same file');
  await expect(app.upload(r2, '/new', bytes, 'new', user)).rejects.toThrow();
  await expect(read(r2)).rejects.toThrow();
  await app.stop();
  start({ images: 'west', movies: 'east' });
  expect(await read(r2)).toBe('1');
});

test('existing local files require consent, resume after failed transfer and move back without affecting duplicate local data', async () => {
  const local = drive('docs'),
    id = drive('images');
  await app.upload(local, '/file', bytes, 'file', user);
  const file = await app.upload(id, '/file', bytes, 'file', user);
  await app.stop();
  expect(() => start({ images: 'west' })).toThrow('migrate');
  origin.intercept = (req) => (req.method === 'PUT' ? new Response(null, { status: 503 }) : undefined);
  start({ images: { bucket: 'west', migrate: true } });
  await eventually(() => origin.requests.some((r) => r.method === 'PUT'));
  expect(app.cloud?.placement(id)?.migratingTo).toBe('r2');
  expect(await read(id)).toBe('same file');
  await app.stop();
  origin.intercept = undefined;
  db.prepare('UPDATE _storage_cloud_drives SET due=0').run();
  start({ images: 'west' });
  await eventually(() => app.cloud?.placement(id)?.backend === 'r2');
  expect(app.getFileInfo(id, '/file')).toEqual(file);
  expect(await read(id)).toBe('same file');
  expect(await read(local)).toBe('same file');
  await app.stop();
  start({ images: { bucket: 'local', migrate: true } });
  await eventually(() => app.cloud?.placement(id)?.backend === 'local' && origin.objects.size === 0);
  expect(db.prepare('SELECT ref_count FROM _storage_blobs').all()).toEqual([{ ref_count: 2 }]);
  expect(await read(id)).toBe('same file');
  await app.deleteObject(id, '/file');
  expect(await read(local)).toBe('same file');
});

test('a copy behind the first transfer cannot be stranded on the old provider', async () => {
  await app.stop();
  start({ media: 'west' });
  const id = drive('media');
  await app.upload(id, '/file', bytes, 'file', user);
  await app.stop();
  // Force all newly assigned object IDs to sort before the scanned file.
  db.exec(
    "UPDATE storage_objects SET object_id='obj_zzzz'; UPDATE _storage_cloud_refs SET object_id='obj_zzzz'",
  );
  const block = Promise.withResolvers<void>();
  let reading = false;
  origin.intercept = async (req) => {
    if (!reading && req.method === 'GET') {
      reading = true;
      await block.promise;
    }
    return undefined;
  };
  start({ media: { bucket: 'east', migrate: true } });
  try {
    await eventually(() => reading);
    await app.copyObject(id, '/file', '/earlier');
    await app.upload(id, '/new', bytes, 'file', user);
  } finally {
    block.resolve();
  }
  await eventually(() => app.cloud?.placement(id)?.backend === 's3');
  for (const path of ['/file', '/earlier', '/new']) {
    expect(await read(id, path)).toBe('same file');
    expect(app.cloud?.objects.get(app.getFileInfo(id, path)!.id)?.backend).toBe(
      cloudIdentity(buckets().east),
    );
  }
  await eventually(() => [...origin.objects.keys()].every((key) => key.startsWith('east-bucket/')));
});

test('a concurrent replacement wins against an older transfer and failed admission cannot leak a remote object', async () => {
  const id = drive('media');
  await app.upload(id, '/file', bytes, 'file', user);
  await app.stop();
  const block = Promise.withResolvers<void>();
  let writing = false;
  origin.intercept = async (req) => {
    if (!writing && req.method === 'PUT') {
      writing = true;
      await block.promise;
    }
    return undefined;
  };
  start({ media: { bucket: 'east', migrate: true } });
  try {
    await eventually(() => writing);
    await app.upload(id, '/file', new Uint8Array([50]), 'file', user, { overwrite: true });
  } finally {
    block.resolve();
  }
  await eventually(() => app.cloud?.placement(id)?.backend === 's3');
  await expect(
    app.upload(id, '/bad', bytes, 'bad', user, {}, undefined, async () => {
      throw new Error('revoked');
    }),
  ).rejects.toThrow();
  await eventually(() => origin.objects.size === 1);
  expect(await read(id)).toBe('2');
  expect(app.getFileInfo(id, '/bad')).toBeNull();
});

test('configuration rejects ambiguous placements, invalid public destinations and absent secrets', () => {
  const b = buckets();
  expect(() => resolveAppStorageConfig({ cloud: { buckets: b, drives: { images: 'west' } } })).toThrow(
    'studio.enabled',
  );
  expect(() => cloudBucketFromEnv('r2', 'private', 'CLOUD', {})).toThrow();
  const aws = cloudBucketFromEnv('s3', 'private', 'ARCHIVE', {
    ARCHIVE_ACCESS_KEY_ID: 'id',
    ARCHIVE_SECRET_ACCESS_KEY: 'key',
    ARCHIVE_REGION: 'us-west-2',
  });
  expect(cloudIdentity(aws)).toBe(cloudIdentity({ ...aws, secretAccessKey: 'new' }));
  for (const drives of [
    { docs: 'unknown' },
    { docs: [{ bucket: 'west' }, { bucket: 'east' }] },
    {
      docs: {
        bucket: 'east',
        delivery: { type: 'worker', secret: 'x'.repeat(32), baseUrl: 'https://assets.test' },
      },
    },
    {
      docs: {
        bucket: 'west',
        publishTo: 'west',
        delivery: { type: 'public', baseUrl: 'https://assets.test' },
      },
    },
  ] as const)
    expect(() => resolveStorageCloud({ buckets: b, drives })).toThrow();
});

test('public images retire on visibility changes, survive safe restarts and never change bucket roles', async () => {
  await app.stop();
  const config = {
    assets: {
      bucket: 'west',
      publishTo: 'released',
      delivery: { type: 'public', baseUrl: 'https://cdn.example.org' },
    },
  } as const;
  start(config);
  const id = drive('assets');
  const png = Uint8Array.fromBase64(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  );
  const file = await app.upload(id, '/image.png', png, 'image.png', user, { public: true });
  const input = {
    objectId: file.id,
    path: file.path,
    checksum: file.checksum!,
    operationId: 'publish-one',
    action: 'publish',
  } as const;
  const auth = { actor: user, admin: true, allowPublic: true, check: () => app.getFileInfo(id, file.path)! };
  expect((await app.cloud!.links.request(id, input, auth)).state).toBe('published');
  expect(origin.objects.size).toBe(2);
  await app.stop();
  expect(() => start({ assets: 'west' })).toThrow('withdraw');
  start(config);
  expect((await app.cloud!.links.request(id, { ...input, action: 'resolve' }, auth)).url).toStartWith(
    'https://cdn.example.org/',
  );
  app.setVisibility(id, file.path, false);
  await eventually(() => origin.objects.size === 1);
  expect(app.cloud!.status(id)).toMatchObject({ files: 1, retiring: 0, writing: 0, inProgress: false });
  await app.stop();
  expect(() => start({ assets: 'released' })).toThrow('cannot change roles');
  start({ assets: 'west' });
  expect(await read(id, file.path)).toBeTruthy();
});

test('withdraw during a pending public read prevents later publication', async () => {
  await app.stop();
  start({
    assets: {
      bucket: 'west',
      publishTo: 'released',
      delivery: { type: 'public', baseUrl: 'https://cdn.example.org' },
    },
  });
  const id = drive('assets');
  const png = Uint8Array.fromBase64(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  );
  const file = await app.upload(id, '/file', png, 'image.png', user, { public: true });
  const input = {
    objectId: file.id,
    path: file.path,
    checksum: file.checksum!,
    operationId: 'first',
    action: 'publish',
  } as const;
  const auth = { actor: user, admin: true, allowPublic: true, check: () => file };
  const wait = Promise.withResolvers<void>();
  let paused = false;
  origin.intercept = async (req) => {
    if (!paused && req.method === 'GET') {
      paused = true;
      await wait.promise;
    }
    return undefined;
  };
  const started = app.cloud!.links.request(id, input, auth);
  try {
    await eventually(() => paused);
    await app.cloud!.links.request(id, { ...input, action: 'withdraw', operationId: 'abort' }, auth);
  } finally {
    wait.resolve();
  }
  await expect(started).rejects.toThrow();
  app.cloud!.wake();
  await eventually(() => app.cloud!.status(id).retiring === 0);
  expect((await app.cloud!.links.request(id, input, auth)).state).toBe('unpublished');
  expect(origin.objects.size).toBe(1);
  expect(origin.requests.some((r) => r.method === 'PUT' && r.bucket === 'public-bucket')).toBe(false);
});
