/** End-to-end Storage Studio routes with real Guardian sessions, two organizations and local cloud fixtures. */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { Elysia, type AnyElysia } from 'elysia';
import { resolveAuthBehaviorConfig } from '../auth/auth-config';
import { createAuthRuntime } from '../auth/auth-runtime';
import { createReactiveDB } from '../sync/reactive-db';
import { resolveStorageCloud } from './cloud-config';
import { serveCloudDelivery } from './cloud-delivery-worker';
import { createCloudFixture, type CloudFixture } from './cloud-transport.test-fixture';
import { resolveStorageStudioConfig } from './storage-config';
import type { StorageService } from './storage-service';
import type { StorageDeliveryRequest, StorageDeliveryResult, StorageStudioDrive, StorageStudioMutationReceipt } from './storage-studio-contracts';
import { createStoragePlugin } from './storage.plugin';
import type { FileInfo, StorageAdapter } from './types';

const secret = 'local-cloud-fixture-only-'.repeat(2);
const png = Uint8Array.fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
const db = createReactiveDB({ mode: 'memory' });
const auth = createAuthRuntime({ db }, resolveAuthBehaviorConfig({ tenancy: 'multi' }));
let app: AnyElysia | undefined;
let fixture: CloudFixture;
let storage: StorageService;
let baseUrl: string;
let owner: string;
let secondSession: { accessToken: string; refreshToken: string };
let otherScope: string;
let member: string;
let memberId: string;

/** A cloud-only fixture must never silently stage, read or delete a local blob. */
function unexpectedLocalAccess(): never {
  throw new Error('Unexpected local storage operation.');
}

const adapter: StorageAdapter = {
  writeShutdownSafety: 'cooperative', supportedStudioIsolation: ['shared-cas'],
  writeBlob: unexpectedLocalAccess, readBlob: unexpectedLocalAccess, readBlobRange: unexpectedLocalAccess,
  removeBlob: unexpectedLocalAccess, removeBlobSync: unexpectedLocalAccess,
  blobExists: unexpectedLocalAccess, blobSize: unexpectedLocalAccess,
};

beforeAll(async () => {
  await auth.start();
  const users = auth.getStore()!;
  const tokens = auth.getTokenService()!;
  const tenants = auth.getTenancyService()!;
  const bootstrap = await users.createRegistrationUser({
    username: 'edge-bootstrap', email: 'bootstrap@example.test', password: 'synthetic-1234',
  }, () => ({ role: 'admin', requireEmailVerification: false, mfaRequired: false }), user => {
    const created = tenants.createTenant({ slug: 'edge-admin', name: 'Administration', ownerUserId: user.userId });
    return { tenantId: created.tenant.tenantId };
  }, { provisional: true });
  users.finalizeRegistrationProvisioning(bootstrap.provisioning!);
  const admin = await users.createUser({ username: 'edge-owner', email: 'owner@example.test', password: 'synthetic-1234' });
  const reader = await users.createUser({ username: 'edge-reader', email: 'reader@example.test', password: 'synthetic-1234' });
  const alpha = tenants.createTenant({ slug: 'edge-alpha', name: 'Alpha', ownerUserId: admin.userId });
  const beta = tenants.createTenant({ slug: 'edge-beta', name: 'Beta', ownerUserId: admin.userId });
  const tenantId = alpha.tenant.tenantId;
  memberId = reader.userId;
  const membership = tenants.addMembership({ tenantId, userId: memberId, roleKey: 'member', createdBy: admin.userId });
  owner = (await tokens.issueTokenPair(admin, { binding: { tenantId, membershipId: alpha.ownerMembership.membershipId } })).accessToken;
  secondSession = await tokens.issueTokenPair(admin, { binding: { tenantId, membershipId: alpha.ownerMembership.membershipId } });
  otherScope = (await tokens.issueTokenPair(admin, { binding: {
    tenantId: beta.tenant.tenantId, membershipId: beta.ownerMembership.membershipId,
  } })).accessToken;
  member = (await tokens.issueTokenPair(reader, { binding: { tenantId, membershipId: membership.membershipId } })).accessToken;
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  fixture = createCloudFixture();
  app = new Elysia().use(createStoragePlugin({
    db, adapter,
    studio: resolveStorageStudioConfig({ enabled: true, publicAccess: { allowPublicObjects: true } }),
    cloud: resolveStorageCloud({
      buckets: {
        private: fixture.config('r2', 'private-documents'),
        images: fixture.config('r2', 'original-images'),
        published: fixture.config('r2', 'published-images'),
        reports: fixture.config('s3', 'private-reports'),
      },
      drives: {
        downloads: { bucket: 'private', tenantId, delivery: { type: 'worker', baseUrl: 'https://edge.test', secret } },
        artwork: { bucket: 'images', tenantId, publishTo: 'published', delivery: { type: 'public', baseUrl: 'https://images.test' } },
        reports: { bucket: 'reports', tenantId, delivery: {
          type: 'cloudfront', baseUrl: 'https://reports.test', keyPairId: 'KTEMPORARY', ttlSeconds: 10,
          privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
        } },
      },
    }),
    getTokenService: () => auth.getTokenService(),
    authorization: {
      getAuthorizationKernel: () => auth.getAuthorizationKernel(),
      getRequestCredentialResolver: () => auth.getRequestCredentialResolver(),
      getPropertyStore: () => auth.getStore(),
      getRoleAssignments: () => auth.getAuthorizationRoleService(),
    },
    onServiceCreated(service) { storage = service; },
  })).listen({ hostname: '127.0.0.1', port: 0 });
  baseUrl = 'http://127.0.0.1:' + app.server!.port;
});

afterAll(async () => {
  try {
    await app?.stop(true);
    await storage?.stop();
  } finally {
    fixture?.stop();
    await auth.stop();
    db.dispose();
  }
});

/** Send a scoped JSON request through the mounted plugin without leaking any token to the fixture. */
async function post(path: string, body: object, token?: string, edgeSecret?: string) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (token) headers.set('authorization', 'Bearer ' + token);
  if (edgeSecret) headers.set('x-zero-edge-secret', edgeSecret);
  return fetch(baseUrl + '/storage' + path, { method: 'POST', headers, body: JSON.stringify(body) });
}

/** Create the actual managed drive and acquire a revision from the native multipart upload. */
async function provision(key: string) {
  const response = await post('/studio/drives', {
    operationId: crypto.randomUUID(), owner: 'organization', key, name: key, creatorAccess: 'admin',
  }, owner);
  expect(response.status).toBe(200);
  const drive = (await response.json() as StorageStudioMutationReceipt<StorageStudioDrive>).value;
  const id = drive.profile.driveId;
  const upload = async (name: string, isPublic: boolean) => {
    const form = new FormData();
    form.set('file', new File([png], name, { type: 'image/png' }));
    form.set('public', String(isPublic));
    const result = await fetch(baseUrl + '/storage/drives/' + id + '/upload', {
      method: 'POST', headers: { authorization: 'Bearer ' + owner }, body: form,
    });
    expect(result.status).toBe(200);
    const file = await result.json() as FileInfo;
    expect(file.isPublic).toBe(isPublic);
    expect(file.checksum).toBe(new Bun.CryptoHasher('sha256').update(png).digest('hex'));
    return { path: file.path, objectId: file.id, checksum: file.checksum! };
  };
  const route = '/drives/' + id + '/delivery';
  const deliver = (token: string, file: Omit<StorageDeliveryRequest, 'action'>, action: StorageDeliveryRequest['action']) =>
    post(route, { ...file, action }, token);
  return { id, upload, deliver };
}

/** Consume success envelopes and report a status failure without printing a live URL. */
async function success(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  return await response.json() as StorageDeliveryResult;
}

/** Bound all expected denials to client errors and check for absence of private representation details. */
async function denied(response: Response) {
  expect([400, 401, 403, 404, 409, 422]).toContain(response.status);
  const text = await response.text();
  expect(text).not.toContain('ticket=');
  expect(text).not.toContain('objects/');
  expect(text).not.toContain('published/');
  expect(text).not.toContain('Signature=');
}

test('private Worker delivery checks active scope, exact revision, service secret and ACL on every request', async () => {
  const { id, upload, deliver } = await provision('downloads');
  const file = await upload('private.png', false);
  await denied(await deliver(otherScope, file, 'resolve'));
  await denied(await deliver(member, file, 'resolve'));
  const beforeLogout = await success(await deliver(secondSession.accessToken, file, 'resolve'));
  const loggedOut = { url: beforeLogout.url!, method: 'GET' };
  const active = await post('/edge/authorize', loggedOut, undefined, secret);
  expect(active.status).toBe(200);
  await active.body?.cancel();
  expect(auth.getTokenService()!.revokeRefreshTokenByRaw(secondSession.refreshToken)).toBe(true);
  await denied(await post('/edge/authorize', loggedOut, undefined, secret));
  const permission = storage.grantPermission(id, { grantType: 'user', grantValue: memberId, permission: 'read' });
  const preview = await success(await deliver(member, file, 'inspect'));
  expect(preview.kind).toBe('worker');
  expect(preview.url).toBeUndefined();
  await denied(await deliver(member, { ...file, checksum: '0'.repeat(64) }, 'resolve'));
  const grant = await success(await deliver(member, file, 'resolve'));
  expect(grant.kind).toBe('worker');
  expect(grant.url?.startsWith('https://edge.test/')).toBe(true);
  expect(grant.expiresAt!).toBeGreaterThan(Date.now());
  const target = { url: grant.url!, method: 'GET' };
  await denied(await post('/edge/authorize', target, owner));
  await denied(await post('/edge/authorize', target, undefined, 'wrong-service-secret'));
  await denied(await post('/edge/authorize', { ...target, method: 'PUT' }, undefined, secret));
  await denied(await post('/edge/authorize', { ...target, url: target.url + 'x' }, undefined, secret));
  for (const method of ['GET', 'HEAD']) {
    const result = await post('/edge/authorize', { ...target, method }, undefined, secret);
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toContain('no-store');
    const object = await result.json() as { key: string };
    expect(object).toMatchObject({ size: png.length, sha256: file.checksum, contentType: 'image/png' });
    expect(fixture.objects.has('private-documents/' + object.key)).toBe(true);
  }
  const fromEdge = (revoke: boolean) => serveCloudDelivery(new Request(target.url), {
    ZERO_ORIGIN: 'https://zero.test', ZERO_EDGE_SECRET: secret,
    R2: {
      async head() { throw new Error('Unexpected metadata lookup.'); },
      async get(key) {
        const data = fixture.objects.get('private-documents/' + key);
        if (!data) return null;
        if (revoke) storage.revokePermission(permission.permission_id);
        return { key, size: data.length, body: new Response(new Uint8Array(data)).body! };
      },
    },
  }, { waitUntil() {} }, {
    send: async request => fetch(baseUrl + new URL(request.url).pathname, {
      method: request.method, headers: request.headers, body: await request.text(),
    }),
  });
  const bytes = await fromEdge(false);
  expect(bytes.status).toBe(200);
  expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(png);
  const interrupted = await fromEdge(true);
  expect(interrupted.status).toBe(403);
  expect(interrupted.body).toBeNull();
  await denied(await post('/edge/authorize', target, undefined, secret));
  await denied(await deliver(member, file, 'resolve'));
});

test('only admitted administrators publish an exact public revision and withdrawal stops resolution', async () => {
  const { id, upload, deliver } = await provision('artwork');
  const hidden = await upload('hidden.png', false);
  const file = await upload('approved.png', true);
  const publish = { ...file, operationId: crypto.randomUUID() };
  storage.grantPermission(id, { grantType: 'user', grantValue: memberId, permission: 'read' });
  await denied(await deliver(owner, { ...hidden, operationId: crypto.randomUUID() }, 'publish'));
  await denied(await deliver(owner, file, 'publish'));
  await denied(await deliver(member, publish, 'publish'));
  await denied(await deliver(otherScope, publish, 'publish'));
  const publishedKeys = () => [...fixture.objects.keys()].filter(key => key.startsWith('published-images/'));
  expect(publishedKeys()).toHaveLength(0);
  const published = await success(await deliver(owner, publish, 'publish'));
  expect(published.state).toBe('published');
  expect((await success(await deliver(owner, publish, 'publish'))).state).toBe('published');
  expect(publishedKeys()).toHaveLength(1);
  const result = await success(await deliver(member, file, 'resolve'));
  expect(result.kind).toBe('public');
  expect(result.url?.startsWith('https://images.test/published/')).toBe(true);
  const key = 'published-images' + new URL(result.url!).pathname;
  expect(fixture.objects.get(key)).toEqual(png);
  const withdraw = { ...file, operationId: crypto.randomUUID() };
  await denied(await deliver(owner, publish, 'withdraw'));
  await denied(await deliver(member, withdraw, 'withdraw'));
  await denied(await deliver(otherScope, withdraw, 'withdraw'));
  await success(await deliver(owner, withdraw, 'withdraw'));
  const state = await success(await deliver(owner, file, 'inspect'));
  expect(['withdrawing', 'unpublished']).toContain(state.state!);
  expect((await success(await deliver(owner, publish, 'publish'))).state).not.toBe('published');
  await denied(await deliver(member, file, 'resolve'));
});

test('restricted CloudFront signs only the selected immutable S3 revision for an admitted user', async () => {
  const { upload, deliver } = await provision('reports');
  const file = await upload('report.png', false);
  await denied(await deliver(otherScope, file, 'resolve'));
  await denied(await deliver(member, file, 'resolve'));
  await denied(await deliver(owner, { ...file, objectId: crypto.randomUUID() }, 'resolve'));
  expect((await success(await deliver(owner, file, 'inspect'))).url).toBeUndefined();
  const grant = await success(await deliver(owner, file, 'resolve'));
  expect(grant.kind).toBe('cloudfront');
  const url = new URL(grant.url!);
  expect(url.origin).toBe('https://reports.test');
  expect(url.pathname.startsWith('/objects/')).toBe(true);
  expect(fixture.objects.get('private-reports' + url.pathname)).toEqual(png);
  expect(url.searchParams.get('Key-Pair-Id')).toBe('KTEMPORARY');
  expect(url.searchParams.has('Signature')).toBe(true);
  expect(grant.expiresAt!).toBeGreaterThan(Date.now());
  expect(grant.expiresAt!).toBeLessThanOrEqual(Date.now() + 10_000);
});
