import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { Elysia } from 'elysia';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { getEmailRuntime } from '../../email';
import { emitPlatformCode, getObservabilityRuntime } from '../../observability/sink';
import { createLazyServerRouteServices } from '../../frontend/server/server-services';
import { ZERO_OBSERVABILITY_RUNTIME } from '../../runtime/service-keys';
import { ZeroAppRuntime } from '../../runtime/zero-app-runtime';
import { createReactiveDB } from '../../sync/reactive-db';
import { hashToken } from '../../tokens/token-utils';
import { resolveAuthBehaviorConfig } from '../auth-config';
import type { NativeAuthConfig } from '../native/types';
import { createAuthRuntime } from '../auth-runtime';
import { createNativeAuthPlugin } from './auth-native.plugin';
import { prepareNativeSession } from './native-session-factory';
import { NativeSessionStore } from './native-session-store';
import { NativeTokenError } from './native-token-error';

const issuer = 'https://accounts.example.test/auth';
const clientId = 'native-test';
const notEnabledClient = 'legacy-test';
const userId = 'test-user';
const operatorKey = randomBytes(32).toString('base64url');
const activeIssuers = new Set<Awaited<ReturnType<typeof startIssuer>>>();

afterEach(async () => {
  for (const instance of activeIssuers) await instance.stop();
});

test('web replay retires only the affected browser while paired TV access and renewal survive', async () => {
  const instance = await startIssuer();
  const users = instance.runtime.getStore()!;
  const tokens = instance.runtime.getTokenService()!;
  const initial = instance.issue();
  const tv = await instance.refresh(initial.rawRefreshToken);
  expect(tv.status).toBe(200);
  const web = await tokens.issueTokenPair(users.getUserById(userId)!);
  const other = await tokens.issueTokenPair(users.getUserById(userId)!);
  const generation = users.getAuthGeneration(userId);
  const rotated = await tokens.rotateRefreshToken(web.refreshToken);
  expect(Boolean(rotated)).toBe(true);
  for (let i = 0; i < 5; i++) {
    expect(await tokens.rotateRefreshToken(web.refreshToken)).toBeNull();
  }
  expect(users.getAuthGeneration(userId)).toBe(generation);
  expect(await tokens.resolveAuthContext(rotated!.accessToken)).toBeNull();
  expect(Boolean(await tokens.resolveAuthContext(other.accessToken))).toBe(true);
  expect((await tokens.resolveAuthContext(tv.body.access_token))?.sessionId).toBe(initial.session.familyId);
  const renewed = await instance.refresh(tv.body.refresh_token);
  expect(renewed.status).toBe(200);
  users.revokeAllUserTokens(userId);
  expect(await tokens.resolveAuthContext(renewed.body.access_token)).toBeNull();
  expect((await instance.refresh(renewed.body.refresh_token)).status).toBe(400);
});

test('exact concurrent and restarted retries return one encrypted rotation and preserve bearer access', async () => {
  const instance = await startIssuer();
  const key = await createSigner();
  const initial = instance.issue();
  const legacy = await instance.refresh(initial.rawRefreshToken);
  const predecessor = legacy.body.refresh_token;
  expect(predecessor).toBeString();
  const attempt = randomId();
  const firstProof = await key.sign('/oauth/token', predecessor, { refresh_attempt_id: attempt });
  const secondProof = await key.sign('/oauth/token', predecessor, { refresh_attempt_id: attempt });
  const [first, retry] = await Promise.all([
    instance.refresh(predecessor, { attempt, proof: firstProof }),
    instance.refresh(predecessor, { attempt, proof: secondProof }),
  ]);
  expect(first.status).toBe(200);
  expect(retry.status).toBe(200);
  expect(retry.body).toMatchObject({
    access_token: first.body.access_token, id_token: first.body.id_token,
    refresh_token: first.body.refresh_token, refresh_token_binding: 'dpop-v1', token_type: 'Bearer',
  });
  expect(first.headers.get('cache-control')).toContain('no-store');
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get())
    .toEqual({ count: 1 });
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_sessions WHERE family_id = ?')
    .get(initial.session.familyId)).toEqual({ count: 3 });
  const receipt = instance.db.prepare('SELECT ciphertext FROM _auth_native_refresh_receipts')
    .get() as { ciphertext: string };
  const encryptedBytes = Buffer.from(receipt.ciphertext, 'base64url');
  for (const credential of [first.body.refresh_token, first.body.access_token, first.body.id_token]) {
    expect(encryptedBytes.includes(credential)).toBe(false);
  }
  for (const raw of [initial.rawRefreshToken, predecessor, first.body.refresh_token]) {
    expect(instance.db.prepare('SELECT token_id FROM _auth_native_sessions WHERE token_hash = ?')
      .get(hashToken(raw))).toBeNull();
  }

  const snapshot = instance.raw.serialize();
  await instance.stop();
  const restarted = await startIssuer(snapshot, []);
  expect((await restarted.discovery()).native_refresh_recovery_supported).toBeUndefined();
  expect((await restarted.refresh(predecessor, { attempt, proof: firstProof })).body.error)
    .toBe('invalid_dpop_proof');
  const recovered = await restarted.refresh(predecessor, {
    attempt, proof: await key.sign('/oauth/token', predecessor, { refresh_attempt_id: attempt }),
  });
  expect(recovered.status).toBe(200);
  expect(recovered.body).toMatchObject({
    access_token: first.body.access_token, id_token: first.body.id_token,
    refresh_token: first.body.refresh_token, refresh_token_binding: 'dpop-v1',
  });
  expect(recovered.body.expires_in).toBeLessThanOrEqual(first.body.expires_in);
  expect(await restarted.runtime.getTokenService()!.resolveAuthContext(recovered.body.access_token))
    .toMatchObject({ userId, sessionId: initial.session.familyId, clientId });
});

test('a wrong key, proof replay, or tampered request cannot use or revoke a bound family', async () => {
  const instance = await startIssuer();
  const key = await createSigner();
  const otherKey = await createSigner();
  const initial = instance.issue().rawRefreshToken;
  const attempt = randomId();
  const proof = await key.sign('/oauth/token', initial, { refresh_attempt_id: attempt });
  const first = await instance.refresh(initial, { attempt, proof });
  expect(first.status).toBe(200);
  expect((await instance.discovery()).native_refresh_recovery_client_ids).toEqual([clientId]);
  expect((await instance.refresh(initial)).body.error).toBe('invalid_dpop_proof');
  expect((await instance.refresh(initial, { attempt, proof })).body.error).toBe('invalid_dpop_proof');
  for (const wrong of [
    await otherKey.sign('/oauth/token', initial, { refresh_attempt_id: attempt }),
    await key.sign('/oauth/token', 'different-token', { refresh_attempt_id: attempt }),
    await key.sign('/oauth/tenants', initial, { refresh_attempt_id: attempt }),
    await key.sign('/oauth/token', initial, { refresh_attempt_id: randomId() }),
    await key.sign('/oauth/token', initial, { refresh_attempt_id: attempt, iat: Math.floor(Date.now() / 1_000) - 80 }),
  ]) {
    expect((await instance.refresh(initial, { attempt, proof: wrong })).body.error).toBe('invalid_dpop_proof');
  }

  const current = first.body.refresh_token;
  expect((await instance.post('/oauth/revoke', { token: initial, client_id: clientId })).body.error)
    .toBe('invalid_dpop_proof');
  expect((await instance.post('/oauth/tenants', { refresh_token: current, client_id: clientId })).body.error)
    .toBe('invalid_dpop_proof');
  const listed = await instance.post('/oauth/tenants', { refresh_token: current, client_id: clientId },
    await key.sign('/oauth/tenants', current));
  expect(listed.status).toBe(200);
  expect((await instance.refresh(initial, {
    attempt, proof: await key.sign('/oauth/token', initial, { refresh_attempt_id: attempt }),
  })).body.refresh_token).toBe(current);
  const wrongAttempt = randomId();
  const reused = await instance.refresh(initial, {
    attempt: wrongAttempt, proof: await key.sign('/oauth/token', initial, { refresh_attempt_id: wrongAttempt }),
  });
  expect(reused.body.error).toBe('invalid_grant');
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get())
    .toEqual({ count: 0 });
  expect(await instance.runtime.getTokenService()!.resolveAuthContext(first.body.access_token)).toBeNull();
});

test('supersession, expiry, authority changes and sign-out all fence receipt recovery', async () => {
  const instance = await startIssuer();
  const key = await createSigner();
  const refresh = async (raw: string, attempt = randomId()) => ({
    result: await instance.refresh(raw, {
      attempt, proof: await key.sign('/oauth/token', raw, { refresh_attempt_id: attempt }),
    }),
    attempt,
  });
  const initial = instance.issue();
  const first = await refresh(initial.rawRefreshToken);
  expect(first.result.status).toBe(200);
  const second = await refresh(first.result.body.refresh_token);
  expect(second.result.status).toBe(200);
  expect((await refresh(initial.rawRefreshToken, first.attempt)).result.body.error).toBe('invalid_grant');
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get())
    .toEqual({ count: 1 });

  // An expired receipt cannot be disclosed or revoke a currently valid successor.
  instance.db.prepare('UPDATE _auth_native_refresh_receipts SET expires_at = 1').run();
  expect((await refresh(first.result.body.refresh_token, second.attempt)).result.body.error).toBe('invalid_grant');
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get())
    .toEqual({ count: 0 });
  expect(await instance.runtime.getTokenService()!.resolveAuthContext(second.result.body.access_token))
    .toMatchObject({ userId });

  const third = await refresh(second.result.body.refresh_token);
  expect(third.result.status).toBe(200);
  instance.db.prepare("UPDATE users SET status = 'suspended' WHERE user_id = ?").run(userId);
  expect((await refresh(second.result.body.refresh_token, third.attempt)).result.body.error).toBe('invalid_grant');
  instance.db.prepare("UPDATE users SET status = 'active' WHERE user_id = ?").run(userId);

  const spent = second.result.body.refresh_token;
  const revoke = await instance.post('/oauth/revoke', { token: spent, client_id: clientId },
    await key.sign('/oauth/revoke', spent));
  expect(revoke.status).toBe(200);
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get())
    .toEqual({ count: 0 });
  expect((await refresh(spent, third.attempt)).result.body.error).toBe('invalid_grant');

  const beforeGenerationChange = instance.issue();
  const issued = await refresh(beforeGenerationChange.rawRefreshToken);
  expect(issued.result.status).toBe(200);
  instance.runtime.getStore()!.revokeAllUserTokens(userId);
  expect((await refresh(beforeGenerationChange.rawRefreshToken, issued.attempt)).result.body.error)
    .toBe('invalid_grant');
  expect(await instance.runtime.getTokenService()!.resolveAuthContext(issued.result.body.access_token)).toBeNull();
});

test('current app installation authority fences a Guardian receipt across separate database handles', async () => {
  const appDb = new Database(':memory:');
  try {
    appDb.run(`CREATE TABLE installations (
      owner_id TEXT NOT NULL, family_id TEXT PRIMARY KEY, client_id TEXT NOT NULL, active INTEGER NOT NULL
    )`);
    const readAuthority = appDb.query(`SELECT 1 FROM installations
      WHERE owner_id = ? AND family_id = ? AND client_id = ? AND active = 1`);
    const key = await createSigner();
    let unavailable = false;
    let checks = 0;
    const instance = await startIssuer(undefined, [clientId], ({ ownerUserId, familyId, clientId: appClient }) => {
      expect(instance.raw.inTransaction).toBe(true);
      expect(appDb.inTransaction).toBe(false);
      checks += 1;
      if (unavailable) throw new NativeTokenError('invalid_grant', 'synthetic installation database unavailable');
      return readAuthority.get(ownerUserId, familyId, appClient) !== null;
    });
    const initial = instance.issue();
    appDb.run('INSERT INTO installations VALUES (?, ?, ?, 1)', [userId, initial.session.familyId, clientId]);
    const raw = initial.rawRefreshToken;
    const attempt = randomId();
    const send = async (subject = raw, id = attempt) => instance.refresh(subject, {
      attempt: id, proof: await key.sign('/oauth/token', subject, { refresh_attempt_id: id }),
    });

    const first = await send();
    expect(first.status).toBe(200);
    expect(checks).toBe(1);
    unavailable = true;
    const failed = await send();
    expect(failed.status).toBe(503);
    expect(failed.body.error).toBe('temporarily_unavailable');
    expect(JSON.stringify(failed.body)).not.toContain('synthetic installation');
    expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_proofs').get())
      .toEqual({ count: 1 });
    unavailable = false;
    expect((await send()).body.refresh_token).toBe(first.body.refresh_token);

    appDb.run('UPDATE installations SET active = 0 WHERE family_id = ?', [initial.session.familyId]);
    const rejected = await send();
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('invalid_grant');
    expect(checks).toBe(4);
    expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get())
      .toEqual({ count: 0 });
    expect(await instance.runtime.getTokenService()!.resolveAuthContext(first.body.access_token)).toBeNull();

    const denied = instance.issue();
    expect((await send(denied.rawRefreshToken, randomId())).body.error).toBe('invalid_grant');
    expect(checks).toBe(5);
  } finally {
    appDb.close();
  }
});

test('managed revocation checks the exact owner, shared transaction and bound credential', async () => {
  const instance = await startIssuer();
  const key = await createSigner();
  const initial = instance.issue();
  const legacy = instance.issue(notEnabledClient);
  const raw = initial.rawRefreshToken;
  const attempt = randomId();
  const first = await instance.refresh(raw, {
    attempt, proof: await key.sign('/oauth/token', raw, { refresh_attempt_id: attempt }),
  });
  expect(first.status).toBe(200);
  const zero = createLazyServerRouteServices(instance.appRuntime);
  const native = zero.auth.nativeSessions!;
  const input = { db: instance.db, ownerUserId: userId, familyId: initial.session.familyId };
  expect(() => native.revokeBoundFamily(input)).toThrow('requires the Guardian database transaction');
  expect(instance.db.transaction(() => native.revokeBoundFamily({ ...input, ownerUserId: 'different-owner' }))).toBe(0);
  expect(instance.db.transaction(() => native.revokeBoundFamily({ ...input, familyId: legacy.session.familyId }))).toBe(0);

  expect(() => instance.db.transaction(() => {
    expect(native.revokeBoundFamily(input)).toBe(2);
    throw new Error('synthetic device command rollback');
  })).toThrow('synthetic device command rollback');
  expect((await instance.refresh(raw, {
    attempt, proof: await key.sign('/oauth/token', raw, { refresh_attempt_id: attempt }),
  })).body.refresh_token).toBe(first.body.refresh_token);

  expect(instance.db.transaction(() => native.revokeBoundFamily(input))).toBe(2);
  expect(instance.db.transaction(() => native.revokeBoundFamily(input))).toBe(0);
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get())
    .toEqual({ count: 0 });
  expect((await instance.refresh(raw, {
    attempt, proof: await key.sign('/oauth/token', raw, { refresh_attempt_id: attempt }),
  })).body.error).toBe('invalid_grant');
  expect((await instance.refresh(legacy.rawRefreshToken, { client: notEnabledClient })).status).toBe(200);
  await instance.stop();
  expect(zero.auth.nativeSessions).toBeNull();
});

test('receipt persistence failure rolls rotation and enrollment back together', async () => {
  const instance = await startIssuer();
  const key = await createSigner();
  const initial = instance.issue();
  const raw = initial.rawRefreshToken;
  const attempt = randomId();
  const proof = await key.sign('/oauth/token', raw, { refresh_attempt_id: attempt });
  instance.db.exec(`CREATE TRIGGER test_fail_refresh_receipt BEFORE INSERT ON _auth_native_refresh_receipts
    BEGIN SELECT RAISE(ABORT, 'synthetic receipt failure'); END`);
  const failed = await instance.refresh(raw, { attempt, proof });
  expect(failed.status).toBe(503);
  expect(failed.body.error).toBe('temporarily_unavailable');
  expect(instance.db.prepare('SELECT consumed_at FROM _auth_native_sessions WHERE token_hash = ?').get(hashToken(raw)))
    .toEqual({ consumed_at: null });
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_proofs').get())
    .toEqual({ count: 0 });
  instance.db.exec('DROP TRIGGER test_fail_refresh_receipt');
  expect((await instance.refresh(raw, { attempt, proof })).status).toBe(200);

  const other = instance.issue(notEnabledClient).rawRefreshToken;
  const unlisted = await instance.refresh(other, {
    client: notEnabledClient, attempt, proof: await key.sign('/oauth/token', other, { refresh_attempt_id: attempt }),
  });
  expect(unlisted.body.error).toBe('invalid_dpop_proof');
  const legacy = await instance.refresh(other, { client: notEnabledClient });
  expect(legacy.status).toBe(200);
  expect(legacy.body.refresh_token_binding).toBeUndefined();
});

function randomId(): string {
  return randomBytes(24).toString('base64url');
}

async function createSigner() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const { kty, crv, x, y } = await exportJWK(publicKey);
  return {
    sign(path: string, token: string, extra: Record<string, string | number> = {}) {
      return new SignJWT({
        htm: 'POST', htu: issuer + path,
        refresh_token_hash: createHash('sha256').update(token).digest('base64url'),
        iat: Math.floor(Date.now() / 1_000), jti: randomId(), ...extra,
      }).setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } }).sign(privateKey);
    },
  };
}

async function startIssuer(
  snapshot?: Uint8Array,
  clientIds = [clientId],
  authorizeFamily?: NonNullable<NativeAuthConfig['refreshRecovery']>['authorizeFamily'],
) {
  const raw = snapshot ? Database.deserialize(snapshot, false) : new Database(':memory:');
  const db = createReactiveDB({ database: raw, ownsDatabase: true });
  const authConfig = resolveAuthBehaviorConfig({
    bootstrap: 'public',
    nativeApps: {
      issuer,
      refreshRotation: { minRotationInterval: '0s' },
      refreshRecovery: { encryptionKey: operatorKey, clientIds, authorizeFamily },
      clients: [clientId, notEnabledClient].map(id => ({
        clientId: id, name: id, redirectUris: [`com.example.${id}:/oauth/callback`],
      })),
    },
  });
  const appRuntime = new ZeroAppRuntime();
  appRuntime.set(ZERO_OBSERVABILITY_RUNTIME, getObservabilityRuntime());
  const runtime = createAuthRuntime({
    db, nativeIssuer: issuer, runtime: appRuntime, getEmailRuntime,
  }, authConfig);
  try {
    await runtime.start();
    if (!snapshot) {
      db.prepare(`INSERT INTO users
        (user_id, username, email, role, status, password_change_required,
         email_verification_required, mfa_required, created_at)
        VALUES (?, 'native-test', 'native@example.test', 'user', 'active', 0, 0, 0, 1)`).run(userId);
    }
  } catch (error) {
    await runtime.stop();
    db.dispose();
    throw error;
  }
  const app = new Elysia({ prefix: '/auth' }).use(createNativeAuthPlugin({
    issuer, refreshRecoveryClientIds: clientIds, audience: new URL(issuer).origin,
    loginPath: '/login', registrationPath: '/register', emitCode: emitPlatformCode,
    getService: () => runtime.getNativeAuthorizationService(),
    getUserStore: () => runtime.getStore(), getTokenService: () => runtime.getTokenService(),
  }));
  const sessions = new NativeSessionStore(db);
  const instance = {
    raw, db, runtime, appRuntime,
    issue(client = clientId) {
      const issued = prepareNativeSession({
        userId, clientId: client, scope: 'openid', authGeneration: runtime.getStore()!.getAuthGeneration(userId),
        ttlMs: 1_800_000,
      });
      expect(sessions.consumeCodeAndInsert(() => true, issued.session)).toBe(true);
      return issued;
    },
    async discovery() {
      return (await app.handle(new Request(issuer + '/.well-known/openid-configuration'))).json() as Promise<Record<string, any>>;
    },
    async post(path: string, values: Record<string, string>, proof?: string) {
      const headers = proof ? { DPoP: proof } : undefined;
      const response = await app.handle(new Request(issuer + path, {
        method: 'POST', headers, body: new URLSearchParams(values),
      }));
      const body = await response.json().catch(() => ({})) as Record<string, any>;
      return { status: response.status, headers: response.headers, body };
    },
    refresh(token: string, options: { attempt?: string; proof?: string; client?: string } = {}) {
      return instance.post('/oauth/token', {
        grant_type: 'refresh_token', refresh_token: token, client_id: options.client ?? clientId,
        ...(options.attempt ? { refresh_attempt_id: options.attempt } : {}),
      }, options.proof);
    },
    async stop() {
      activeIssuers.delete(instance);
      try { await runtime.stop(); }
      finally { db.dispose(); }
    },
  };
  activeIssuers.add(instance);
  return instance;
}
