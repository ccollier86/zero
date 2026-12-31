/** Synthetic remote publication and physical-generation cleanup against real system tables. */
import { expect, test } from 'bun:test';
import { defineStorageCloud } from '../migrations/definitions/055_storage_cloud_schema';
import { createReactiveDB } from '../sync/reactive-db';
import { cloudIdentity, resolveStorageCloud } from './cloud-config';
import { CloudObjects, type CloudWrite } from './cloud-objects';
import { createCloudFixture } from './cloud-transport.test-fixture';

/** Own one database and loopback provider for the duration of a test. */
function setup(type: 'r2' | 's3' = 'r2', multipart?: { concurrency: number }) {
  const db = createReactiveDB({ mode: 'memory' });
  defineStorageCloud(sql => { db.exec(sql); });
  const fixture = createCloudFixture();
  const bucket = fixture.config(type);
  const backend = cloudIdentity(bucket);
  const registry = resolveStorageCloud({ buckets: { remote: bucket }, drives: { images: 'remote' }, multipart });
  let wakes = 0;
  const objects = new CloudObjects(db, registry, () => { wakes++; });
  const activate = (write: CloudWrite, objectId: string) => db.transaction(() => {
    objects.activate(write, 'images');
    db.prepare('INSERT INTO _storage_cloud_refs (object_id,physical_id) VALUES (?,?)').run(objectId, write.physicalId);
  });
  const detach = (objectId: string) => db.prepare('DELETE FROM _storage_cloud_refs WHERE object_id=?').run(objectId);
  const readers = () => db.prepare('SELECT COUNT(*) AS n FROM _storage_cloud_readers').get();
  const entries = () => db.prepare('SELECT state, id, key, version, multipart, uncertain_until FROM _storage_cloud_bytes').all();
  const advance = () => db.prepare("UPDATE _storage_cloud_bytes SET due=0 WHERE state='retiring'").run();
  return {
    db, fixture, objects, bucket, backend, activate, detach, readers, entries, advance,
    wakes: () => wakes,
    close() { objects.close(); db.dispose(); fixture.stop(); },
  };
}

test('verified empty bytes stay private until activation and survive one of two reference removals', async () => {
  const s = setup('s3');
  try {
    const pending = await s.objects.stage('images', s.backend, new Uint8Array(), 0);
    expect(pending.size).toBe(0);
    expect(pending.headBytes).toHaveLength(0);
    expect(pending.checksum).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(s.objects.get('empty')).toBeNull();
    expect(() => s.objects.activate(pending, 'wrong')).toThrow();
    s.activate(pending, 'empty');
    const saved = s.objects.get('empty')!;
    expect(saved.version).toBeTruthy();
    expect(await new Response(await s.objects.read(saved)).text()).toBe('');
    expect(s.readers()).toEqual({ n: 0 });
    s.db.prepare('INSERT INTO _storage_cloud_refs VALUES (?,?)').run('copy', saved.id);
    s.detach('empty');
    expect(await s.objects.cleanOne()).toBe(false);
    expect(s.objects.get('copy')?.id).toBe(saved.id);
    s.detach('copy');
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.fixture.requests.at(-1)).toMatchObject({ method: 'DELETE', versionId: saved.version });
    expect(s.fixture.objects.size).toBe(0);
    expect(s.entries()).toHaveLength(0);
  } finally { s.close(); }
});

test('a matching length with a corrupted readback cannot publish and is scheduled for cleanup', async () => {
  const s = setup();
  try {
    s.fixture.intercept = req => req.method === 'GET' ? new Response('bad') : undefined;
    await expect(s.objects.stage('images', s.backend, new Blob(['abc']), 3))
      .rejects.toMatchObject({ code: 'STORAGE_PROVIDER_UNAVAILABLE' });
    expect(s.entries()).toMatchObject([{ state: 'retiring' }]);
    expect(s.wakes()).toBeGreaterThan(0);
    expect(s.objects.get('unpublished')).toBeNull();
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.entries()).toHaveLength(0);
    expect(s.fixture.objects.size).toBe(0);
  } finally { s.close(); }
});

test('a slow admitted read survives retirement while a replacement gets a fresh generation', async () => {
  const s = setup();
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  try {
    const write = await s.objects.stage('images', s.backend, new Blob(['abc']), 3);
    s.activate(write, 'first');
    const old = s.objects.get('first')!;
    let reached!: () => void;
    const admitted = new Promise<void>(resolve => { reached = resolve; });
    s.fixture.intercept = async request => {
      if (request.method === 'GET' && request.url.endsWith(old.key)) { reached(); await gate; }
      return undefined;
    };
    const reading = s.objects.read(old, { start: 0, end: 1 });
    await admitted;
    expect(s.readers()).toEqual({ n: 1 });
    s.detach('first');
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.fixture.objects.size).toBe(1);
    await expect(s.objects.read(old)).rejects.toThrow();
    const replacement = await s.objects.stage('images', s.backend, new Blob(['abc']), 3);
    s.activate(replacement, 'first');
    expect(replacement.physicalId).not.toBe(old.id);
    expect(s.fixture.objects.size).toBe(2);
    resume();
    expect(await new Response(await reading).text()).toBe('ab');
    expect(s.readers()).toEqual({ n: 0 });
    expect(s.wakes()).toBeGreaterThan(0);
    s.advance();
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.fixture.objects.size).toBe(1);
    expect(s.objects.get('first')?.id).toBe(replacement.physicalId);
    expect(await new Response(await s.objects.read(s.objects.get('first')!)).text()).toBe('abc');
  } finally { resume(); s.close(); }
});

test('an unknown write may land late but cannot destroy an equal replacement during cleanup', async () => {
  const s = setup();
  try {
    s.fixture.intercept = req => req.method === 'PUT' ? new Response('provider failure', { status: 503 }) : undefined;
    await expect(s.objects.stage('images', s.backend, new Blob(['same']), 4)).rejects.toThrow();
    const oldKey = s.fixture.requests[0]!.key;
    s.fixture.intercept = undefined;
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.entries()).toMatchObject([{ key: oldKey, state: 'retiring' }]);
    const replacement = await s.objects.stage('images', s.backend, new Blob(['same']), 4);
    s.activate(replacement, 'item');
    s.fixture.objects.set(s.bucket.bucket + '/' + oldKey, new TextEncoder().encode('same'));
    s.advance();
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.fixture.objects.size).toBe(1);
    expect(s.objects.get('item')?.id).toBe(replacement.physicalId);
    s.db.prepare("UPDATE _storage_cloud_bytes SET due=0,uncertain_until=0 WHERE state='retiring'").run();
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.entries()).toMatchObject([{ state: 'live', id: replacement.physicalId }]);
  } finally { s.close(); }
});

test('failed and cancelled reads release leases and denied deletion remains retryable', async () => {
  const s = setup();
  try {
    const write = await s.objects.stage('images', s.backend, new Blob(['example']), 7);
    s.activate(write, 'item');
    const saved = s.objects.get('item')!;
    const opened = await s.objects.read(saved);
    await opened.cancel();
    expect(s.readers()).toEqual({ n: 0 });
    s.fixture.intercept = () => new Response('private diagnostic', { status: 403 });
    await expect(s.objects.read(saved)).rejects.toMatchObject({ code: 'STORAGE_PROVIDER_UNAVAILABLE' });
    expect(s.readers()).toEqual({ n: 0 });
    s.detach('item');
    await expect(s.objects.cleanOne()).rejects.toThrow();
    expect(s.entries()).toMatchObject([{ state: 'retiring' }]);
    expect(s.fixture.objects.size).toBe(1);
    s.fixture.intercept = undefined;
    s.advance();
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.fixture.objects.size).toBe(0);
  } finally { s.close(); }
});

test('cancel during multipart keeps the upload handle journaled for crash recovery', async () => {
  const s = setup();
  try {
    const controller = new AbortController();
    s.fixture.intercept = req => {
      if (req.method === 'PUT') controller.abort();
      return undefined;
    };
    const bytes = new Uint8Array(8 * 1024 * 1024 + 1);
    await expect(s.objects.stage('images', s.backend, bytes, bytes.length, controller.signal)).rejects.toThrow();
    expect(s.entries()).toMatchObject([{ state: 'retiring', multipart: expect.any(String) }]);
    expect(s.fixture.multipart.size).toBe(0);
    expect(await s.objects.cleanOne()).toBe(true);
    expect(s.fixture.objects.size).toBe(0);
    expect(s.objects.get('unpublished')).toBeNull();
  } finally { s.close(); }
});

test('unpublished size failures and rejected releases leave no late-write backlog or remote bytes', async () => {
  const s = setup();
  try {
    for (const size of [0, 4]) {
      await expect(s.objects.stage('images', s.backend, new Blob(['abc']), size)).rejects.toThrow();
    }
    const bad = new TextEncoder().encode('not an image');
    for (const sha of ['0'.repeat(64), new Bun.CryptoHasher('sha256').update(bad).digest('hex')]) {
      await expect(s.objects.stage('images', s.backend, bad, bad.length, undefined, {
        objectId: 'photo', operation: 'release', mime: 'image/png', origin: 'https://images.invalid', sha, authorize: () => {},
      })).rejects.toThrow();
    }
    expect(s.entries()).toHaveLength(0);
    expect(s.fixture.requests).toHaveLength(0);
    expect(await s.objects.cleanOne()).toBe(false);
  } finally { s.close(); }
});

test('a late public PUT gets a fresh purge ID while retries within one cycle reuse it', async () => {
  const s = setup();
  const origin = 'https://images.invalid';
  const ids: string[] = [];
  let confirmed = false;
  const worker = new CloudObjects(s.db, {
    buckets: { remote: s.bucket },
    rules: [{
      driveKey: 'images', bucket: 'images', publishTo: 'remote',
      delivery: { type: 'public', baseUrl: origin, purge: {
        type: 'cloudfront', distributionId: 'TEST', accessKeyId: 'test', secretAccessKey: 'synthetic-only',
      } },
    }],
  }, () => {}, async (_config, _path, operation) => { ids.push(operation); return confirmed; });
  try {
    const image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const sha = new Bun.CryptoHasher('sha256').update(image).digest('hex');
    s.fixture.intercept = req => req.method === 'PUT' ? new Response(null, { status: 503 }) : undefined;
    await expect(worker.stage('images', s.backend, image, image.length, undefined, {
      objectId: 'photo', operation: 'release', mime: 'image/png', origin, sha, authorize: () => {},
    })).rejects.toMatchObject({ code: 'STORAGE_OPERATION_OUTCOME_UNKNOWN' });
    s.fixture.intercept = undefined;
    expect(await worker.cleanOne()).toBe(true);
    s.advance();
    confirmed = true;
    expect(await worker.cleanOne()).toBe(true);
    expect(ids[0]).toBe(ids[1]);
    expect(s.fixture.requests.filter(r => r.method === 'DELETE')).toHaveLength(1);

    // A late publication arrives while a second invalidation is pending.
    confirmed = false;
    s.advance();
    await worker.cleanOne();
    expect(ids[2]).not.toBe(ids[0]);
    const key = s.bucket.bucket + '/' + s.fixture.requests[0]!.key;
    s.fixture.objects.set(key, image);
    s.db.prepare("UPDATE _storage_cloud_bytes SET due=0, uncertain_until=1 WHERE state='retiring'").run();
    confirmed = true;
    await worker.cleanOne();
    expect(ids[3]).toBe(ids[2]);
    expect(s.fixture.objects.has(key)).toBe(true);
    await worker.cleanOne();
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(3);
    expect(s.fixture.objects.has(key)).toBe(false);
    expect(s.entries()).toHaveLength(0);
  } finally { worker.close(); s.close(); }
});

test('public issuance rechecks destination, MIME, digest and synchronous authority before the first visible PUT', async () => {
  const s = setup();
  const origin = 'https://images.invalid';
  const publicBucket = s.fixture.config('r2', 'approved-images');
  const backend = cloudIdentity(publicBucket);
  const worker = new CloudObjects(s.db, resolveStorageCloud({
    buckets: { private: s.bucket, releases: publicBucket },
    drives: { images: { bucket: 'private', publishTo: 'releases', delivery: { type: 'public', baseUrl: origin } } },
  }), () => {});
  try {
    const image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const release = {
      objectId: 'photo', operation: 'release', mime: 'image/png', origin,
      sha: new Bun.CryptoHasher('sha256').update(image).digest('hex'), authorize() {},
    };
    await expect(worker.stage('images', backend, image, image.length)).rejects.toThrow();
    await expect(worker.stage('images', s.backend, image, image.length, undefined, release)).rejects.toThrow();
    for (const change of [
      { sha: '0'.repeat(64) }, { mime: 'image/jpeg' }, { mime: 'application/octet-stream' },
      { authorize() { throw new Error('denied'); } },
      { authorize: async () => { throw new Error('delayed denial'); } },
    ]) {
      await expect(worker.stage('images', backend, image, image.length, undefined, { ...release, ...change })).rejects.toThrow();
    }
    expect(s.fixture.requests).toHaveLength(0);
    expect(s.entries()).toHaveLength(0);
    let checked = false;
    const staged = await worker.stage('images', backend, image, image.length, undefined,
      { ...release, authorize() { checked = true; } });
    expect(checked).toBe(true);
    expect(s.fixture.requests[0]).toMatchObject({ method: 'PUT', bucket: publicBucket.bucket });
    worker.discard(staged.physicalId);
    expect(await worker.cleanOne()).toBe(true);
    expect(s.fixture.objects.size).toBe(0);
  } finally { worker.close(); s.close(); }
});

test('reads fail closed on substituted keys and provider length mismatches', async () => {
  const s = setup();
  try {
    const write = await s.objects.stage('images', s.backend, new Blob(['abc']), 3);
    s.activate(write, 'item');
    const saved = s.objects.get('item')!;
    const prior = s.fixture.requests.length;
    await expect(s.objects.read({ ...saved, key: 'fake' })).rejects.toThrow();
    expect(s.fixture.requests).toHaveLength(prior);
    s.fixture.objects.set(s.bucket.bucket + '/' + saved.key, new Uint8Array(2));
    await expect(s.objects.read(saved)).rejects.toThrow();
    await expect(s.objects.read(saved, { start: 0, end: 1 })).rejects.toThrow();
    expect(s.readers()).toEqual({ n: 0 });
  } finally { s.close(); }
});

for (const type of ['r2', 's3'] as const) {
  test(type + ' refills a free slot before a slow first part and publishes only the complete ordered digest', async () => {
    const s = setup(type, { concurrency: 2 });
    const last = Promise.withResolvers<void>();
    try {
      const acknowledged: number[] = [];
      const bytes = new Uint8Array(16 * 1024 * 1024 + 23);
      bytes[0] = 127;
      bytes[8 * 1024 * 1024] = 3;
      bytes[bytes.length - 1] = 192;
      s.fixture.beforePartReply = async part => {
        if (part === 1) await last.promise;
        acknowledged.push(part);
        if (part === 3) last.resolve();
      };
      const upload = await s.objects.stage('images', s.backend, new Blob([bytes]), bytes.length, AbortSignal.timeout(3_000));
      expect(acknowledged).toEqual([2, 3, 1]);
      expect(s.fixture.requests.map(r => r.method)).toEqual(['POST', 'PUT', 'PUT', 'PUT', 'POST', 'GET']);
      expect(upload.checksum).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'));
      expect(s.entries()).toMatchObject([{ state: 'writing', multipart: null }]);
      expect(s.objects.get('large')).toBeNull();
      s.activate(upload, 'large');
      expect(s.objects.get('large')?.checksum).toBe(upload.checksum);
    } finally {
      last.resolve();
      s.close();
    }
  });
}
