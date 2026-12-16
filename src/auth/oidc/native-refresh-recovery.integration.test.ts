/** Exercise native issuance, rotation and restart against the Guardian runtime. */
import { createNativeAuthClient, type NativeSecureVault } from '../../native';
import { Database } from 'bun:sqlite';
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { Elysia } from 'elysia';
import { calculateJwkThumbprint, decodeJwt, exportJWK, generateKeyPair, SignJWT } from 'jose';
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
import { NativeRequestStore } from './native-request-store';
import { NativeCodeStore } from './native-code-store';
import { NativeTenantAuthorityService } from './native-tenant-authority';

const issuer = 'https://accounts.example.test/auth';
const clientId = 'native-test';
const notEnabledClient = 'legacy-test';
const userId = 'test-user';
const operatorKey = randomBytes(32).toString('base64url');
const issuerDirectories = new Set<string>();
const activeIssuers = new Set<Awaited<ReturnType<typeof startIssuer>>>();

afterEach(async () => {
  setSystemTime();
  for (const instance of activeIssuers) await instance.stop();
  for (const directory of issuerDirectories) {
    rmSync(directory, { recursive: true, force: true });
    issuerDirectories.delete(directory);
  }
});

test('approval commits the signing key through PKCE and issues a bound family at code exchange', async () => {
  setSystemTime(Math.floor(Date.now() / 1_000) * 1_000 + 500);
  const instance = await startIssuer();
  const requests = new NativeRequestStore(instance.db);
  const codes = new NativeCodeStore(instance.db);
  const key = await createSigner();
  const other = await createSigner();
  const verifier = 'zr2.' + key.thumbprint + '.' + randomBytes(32).toString('base64url');
  const redirectUri = 'com.example.' + clientId + ':/oauth/callback';
  const { rawRequestId } = requests.create({
    clientId, redirectUri, state: randomId(), nonce: randomId(), prompt: null, scope: 'openid',
    codeChallenge: createHash('sha256').update(verifier).digest('base64url'), ttlMs: 60_000,
  });
  expect(requests.claimForUser(rawRequestId, userId)).toBeTrue();
  const code = codes.issue(rawRequestId, userId, instance.runtime.getStore()!.getAuthGeneration(userId), 60_000)!.rawCode;
  const path = '/oauth/token';
  const attempt = randomId();
  const legacy = {
    grant_type: 'authorization_code', client_id: clientId, code,
    redirect_uri: redirectUri, code_verifier: verifier,
  };
  const fields = { ...legacy, refresh_attempt_id: attempt, refresh_proof_version: '2' };
  const claims = { refresh_attempt_id: attempt, refresh_proof_version: 2 };
  const challenged = async (raw: string, signer: typeof key, params: Record<string, string>) => {
    const first = await instance.post(path, params, await signer.sign(path, raw, claims));
    expect(first.body.error).toBe('use_dpop_nonce');
    const nonce = first.headers.get('DPoP-Nonce')!;
    return instance.post(path, params, await signer.sign(path, raw, { ...claims, nonce }));
  };
  expect((await instance.discovery()).native_refresh_proof_version).toBe(2);
  expect((await instance.post(path, legacy)).body.error).toBe('invalid_dpop_proof');
  expect((await instance.post(path, fields)).body.error).toBe('invalid_dpop_proof');
  expect((await challenged(code, other, fields)).body.error).toBe('invalid_dpop_proof');
  const skew = { ...claims, iat: Math.floor(Date.now() / 1_000) + 30 };
  const clock = await instance.post(path, fields, await key.sign(path, code, skew));
  expect(clock.body.error).toBe('use_dpop_nonce');
  expect(codes.get(code)?.consumedAt).toBeNull();
  const nonce = clock.headers.get('DPoP-Nonce')!;
  const proof = await key.sign(path, code, { ...skew, nonce });
  expect((await instance.post(path, { ...fields, code_verifier: 'x'.repeat(43) }, proof)).body.error)
    .toBe('invalid_grant');
  const enrolled = await instance.post(path, fields, proof);
  expect(enrolled.status).toBe(200);
  const accessDeadline = decodeJwt(enrolled.body.access_token).exp! * 1_000;
  expect(enrolled.body.expires_in).toBe(Math.floor((accessDeadline - Date.now()) / 1_000));
  expect(enrolled.body.refresh_token_binding).toBe('dpop-v1');
  expect((await instance.post(path, fields, proof)).body.error).toBe('invalid_grant');
  const token = enrolled.body.refresh_token;
  expect((await instance.refresh(token)).body.error).toBe('invalid_dpop_proof');
  const refresh = { grant_type: 'refresh_token', refresh_token: token, client_id: clientId,
    refresh_attempt_id: attempt, refresh_proof_version: '2' };
  expect((await challenged(token, other, refresh)).body.error).toBe('invalid_dpop_proof');
  expect((await challenged(token, key, refresh)).status).toBe(200);
});

test('v2 nonce bridges device clock drift only for the same operation with a fresh, single-use proof', async () => {
  const instance = await startIssuer();
  const key = await createSigner();
  const other = await createSigner();
  const path = '/oauth/token';
  const token = instance.issue().rawRefreshToken;
  const attempt = randomId();
  const fields = { grant_type: 'refresh_token', refresh_token: token, client_id: clientId,
    refresh_attempt_id: attempt, refresh_proof_version: '2' };
  const claims = {
    refresh_attempt_id: attempt, refresh_proof_version: 2, iat: Math.floor(Date.now() / 1000) - 600,
  };
  const jti = randomId();
  const initial = await key.sign(path, token, { ...claims, jti });
  expect((await instance.refresh(token, { attempt, proof: initial })).body.error).toBe('invalid_dpop_proof');
  const challenge = await instance.post(path, fields, initial);
  expect(challenge.status).toBe(400);
  expect(challenge.body.error).toBe('use_dpop_nonce');
  expect(challenge.headers.get('cache-control')).toContain('no-store');
  const nonce = challenge.headers.get('DPoP-Nonce')!;
  expect(nonce).toMatch(/^[A-Za-z0-9_-]{96}$/);
  const answer = { ...claims, nonce };
  const changedAttempt = randomId();
  const changedToken = instance.issue().rawRefreshToken;
  for (const [form, proof] of [
    [fields, await key.sign(path, token, { ...answer, jti })],
    [fields, await other.sign(path, token, answer)],
    [fields, await key.sign(path, token, { ...claims, nonce: 'A'.repeat(96) })],
    [{ ...fields, client_id: notEnabledClient }, await key.sign(path, token, answer)],
    [{ ...fields, refresh_attempt_id: changedAttempt },
      await key.sign(path, token, { ...answer, refresh_attempt_id: changedAttempt })],
    [{ ...fields, refresh_token: changedToken }, await key.sign(path, changedToken, answer)],
  ] as const) {
    expect((await instance.post(path, form, proof)).body.error).toBe('invalid_dpop_proof');
  }
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_proofs').get())
    .toEqual({ count: 0 });
  const proof = await key.sign(path, token, answer);
  const service = instance.runtime.getNativeAuthorizationService()!;
  const checked = await service.readNativeCredentialProof(
    new Request(issuer + path, { method: 'POST', headers: { DPoP: proof } }),
    { grantType: 'refresh_token', path, clientId, credential: token }, 2, attempt,
  );
  expect(Object.isFrozen(checked)).toBeTrue();
  expect(() => service.refresh({ clientId, refreshToken: token, refreshProof: { ...checked } }))
    .toThrow('proof was rejected');
  expect(() => service.refresh({ clientId, refreshToken: changedToken, refreshProof: checked }))
    .toThrow('proof was rejected');
  expect(() => service.revoke(token, clientId, undefined, checked)).toThrow('proof was rejected');
  const accepted = await instance.post(path, fields, proof);
  expect(accepted.status).toBe(200);
  expect(instance.db.prepare('SELECT COUNT(*) AS count FROM _auth_native_refresh_proofs WHERE expires_at > ?')
    .get(Date.now())).toEqual({ count: 2 });
  expect((await instance.post(path, fields, proof)).body.error).toBe('invalid_dpop_proof');
  expect((await instance.post(path, fields, await key.sign(path, token, answer))).body.error)
    .toBe('invalid_dpop_proof');
  const second = await instance.post(path, fields, await key.sign(path, token, claims));
  const snapshot = instance.raw.serialize();
  await instance.stop();
  const restarted = await startIssuer(snapshot, []);
  expect((await restarted.discovery()).native_refresh_proof_version).toBe(2);
  expect((await restarted.discovery()).native_refresh_recovery_supported).toBeUndefined();
  const retry = await restarted.post(path, fields, await key.sign(path, token,
    { ...claims, nonce: second.headers.get('DPoP-Nonce')! }));
  expect(retry.body.refresh_token).toBe(accepted.body.refresh_token);
  // Replaying the initial proof can only trigger another challenge, even if
  // server time were to enter a previously rejected device timestamp window.
  expect((await restarted.post(path, fields, initial)).body.error).toBe('use_dpop_nonce');
});

test('bound tenant operations check installation admission at use and commit while preserving revocation', async () => {
  let remaining = 1;
  let registered = '';
  const instance = await startIssuer(undefined, [clientId], ({ familyId }) =>
    familyId === registered && remaining-- > 0, undefined, undefined, 'multi');
  const tenancy = instance.runtime.getTenancyService()!;
  const a = tenancy.createTenant({ slug: 'first', name: 'First', ownerUserId: userId }).tenant.tenantId;
  const b = tenancy.createTenant({ slug: 'second', name: 'Second', ownerUserId: userId }).tenant.tenantId;
  const authority = new NativeTenantAuthorityService('multi', tenancy).resolveTenant(userId, a)!.snapshot;
  const key = await createSigner();
  const current = prepareNativeSession({
    userId, clientId, scope: 'openid', authority, ttlMs: 1_800_000, refreshKeyThumbprint: key.thumbprint,
    authGeneration: instance.runtime.getStore()!.getAuthGeneration(userId),
  });
  const sessions = new NativeSessionStore(instance.db);
  expect(sessions.consumeCodeAndInsert(() => true, current.session)).toBeTrue();
  registered = current.session.familyId;
  const send = async (path: string, token: string) => {
    const tenant: Record<string, string> = path.endsWith('/switch') ? { tenant_id: b } : {};
    const params = { ...tenant, client_id: clientId, refresh_proof_version: '2',
      ...(path.endsWith('/revoke') ? { token } : { refresh_token: token }) };
    const claims = { ...tenant, refresh_proof_version: 2 };
    const challenge = await instance.post(path, params, await key.sign(path, token, claims));
    expect(challenge.body.error).toBe('use_dpop_nonce');
    return instance.post(path, params, await key.sign(path, token, {
      ...claims, nonce: challenge.headers.get('DPoP-Nonce')!,
    }));
  };
  const original = current.rawRefreshToken;
  expect((await send('/oauth/tenants/switch', original)).body.error).toBe('invalid_grant');
  expect(remaining).toBe(-1);
  expect((await send('/oauth/tenants', original)).body.error).toBe('invalid_grant');
  remaining = 3;
  const switched = await send('/oauth/tenants/switch', original);
  expect(switched.status).toBe(200);
  expect(switched.body.refresh_token_binding).toBe('dpop-v1');
  const replacement = switched.body.refresh_token;
  const next = sessions.get(replacement)!;
  expect(next.refreshKeyThumbprint).toBe(key.thumbprint);
  expect(next.familyId === registered).toBeFalse();
  expect((await send('/oauth/tenants', replacement)).body.error).toBe('invalid_grant');
  registered = next.familyId;
  expect((await send('/oauth/tenants', replacement)).status).toBe(200);
  registered = '';
  expect((await send('/oauth/revoke', replacement)).status).toBe(200);
  expect(sessions.get(replacement)).toBeNull();
});

test('a clock-skewed device can revoke a spent predecessor after losing a rotation response', async () => {
  const instance = await startIssuer();
  const key = await createSigner();
  const token = instance.issue().rawRefreshToken;
  const attempt = randomId();
  const rotated = await instance.refresh(token, {
    attempt, proof: await key.sign('/oauth/token', token, { refresh_attempt_id: attempt }),
  });
  expect(rotated.status).toBe(200);
  const target = rotated.body.refresh_token;
  const claims = { iat: Math.floor(Date.now() / 1_000) + 900, refresh_proof_version: 2 };
  const form = { client_id: clientId, refresh_proof_version: '2' };
  const revoke = { ...form, token };
  const revokePath = '/oauth/revoke';
  const listPath = '/oauth/tenants';
  const switchPath = '/oauth/tenants/switch';
  const list = { ...form, refresh_token: target };
  const challenge = await instance.post(listPath, list, await key.sign(listPath, target, claims));
  const nonce = challenge.headers.get('DPoP-Nonce')!;
  const switchAttempt = await instance.post(switchPath, { ...list, tenant_id: 'one' },
    await key.sign(switchPath, target, { ...claims, tenant_id: 'one', nonce }));
  expect(switchAttempt.body.error).toBe('invalid_dpop_proof');
  const switchChallenge = await instance.post(switchPath, { ...list, tenant_id: 'one' },
    await key.sign(switchPath, target, { ...claims, tenant_id: 'one' }));
  const wrongTenant = await instance.post(switchPath, { ...list, tenant_id: 'two' },
    await key.sign(switchPath, target, {
      ...claims, tenant_id: 'two', nonce: switchChallenge.headers.get('DPoP-Nonce')!,
    }));
  expect(wrongTenant.body.error).toBe('invalid_dpop_proof');
  expect((await instance.post(listPath, list, await key.sign(listPath, target, { ...claims, nonce }))).status)
    .toBe(200);
  const first = await instance.post(revokePath, revoke, await key.sign(revokePath, token, claims));
  expect(first.body.error).toBe('use_dpop_nonce');
  const tokens = instance.runtime.getTokenService()!;
  expect(Boolean(await tokens.resolveAuthContext(rotated.body.access_token))).toBeTrue();
  const signed = await key.sign(revokePath, token, { ...claims, nonce: first.headers.get('DPoP-Nonce')! });
  expect((await instance.post(revokePath, revoke, signed)).status).toBe(200);
  expect(await tokens.resolveAuthContext(rotated.body.access_token)).toBeNull();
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

type Issuer = Awaited<ReturnType<typeof startIssuer>>;

/** Sign each send anew while preserving the installation, credential and operation. */
async function pendingRequest(instance: Issuer, key: Awaited<ReturnType<typeof createSigner>>,
  raw: string, attempt: string, nonce?: string) {
  const fresh = nonce ?? await challenge(instance, key, raw, attempt);
  return instance.post('/oauth/token', {
    grant_type: 'refresh_token', client_id: clientId, refresh_token: raw,
    refresh_attempt_id: attempt, refresh_proof_version: '2',
  }, await key.sign('/oauth/token', raw, {
    refresh_attempt_id: attempt, refresh_proof_version: 2, nonce: fresh,
  }));
}

/** Check challenge delivery without ever exposing the challenge or credentials in a failure. */
async function challenge(instance: Issuer, key: Awaited<ReturnType<typeof createSigner>>,
  raw: string, attempt: string) {
  const response = await instance.post('/oauth/token', {
    grant_type: 'refresh_token', client_id: clientId, refresh_token: raw,
    refresh_attempt_id: attempt, refresh_proof_version: '2',
  }, await key.sign('/oauth/token', raw, { refresh_attempt_id: attempt, refresh_proof_version: 2 }));
  expect(response.status).toBe(400);
  expect(response.body.error).toBe('use_dpop_nonce');
  const nonce = response.headers.get('DPoP-Nonce');
  expect(Boolean(nonce)).toBe(true);
  return nonce!;
}

test('bound access stops at the family deadline, including receipt replay and sub-second remainder', async () => {
  const start = Date.now();
  setSystemTime(start);
  const instance = await startIssuer(undefined, [clientId], () => true, () => true);
  const key = await createSigner();
  const raw = instance.issue(clientId, 15_500).rawRefreshToken;
  const attempt = randomId();
  const first = await pendingRequest(instance, key, raw, attempt);
  expect(first.status).toBe(200);
  expect(first.body.expires_in).toBe(15);
  setSystemTime(start + 13_501);
  const recovered = await pendingRequest(instance, key, raw, attempt);
  expect(recovered.status).toBe(200);
  expect(recovered.body.expires_in).toBe(1);
  setSystemTime(start + 14_501);
  const late = await pendingRequest(instance, key, raw, attempt);
  expect(late.status).toBe(503);
  expect(late.body.access_token).toBeUndefined();
  expect(instance.raw.query('SELECT COUNT(*) AS n FROM _auth_native_refresh_pending').get()).toEqual({ n: 1 });
  expect(instance.raw.query('SELECT COUNT(*) AS n FROM _auth_native_sessions').get()).toEqual({ n: 2 });
});

test('v2 repeated reply loss across restart replaces exactly one unacknowledged successor', async () => {
  const approve = () => true;
  const directory = mkdtempSync(join(tmpdir(), 'zero-pending-issuer-'));
  issuerDirectories.add(directory);
  const file = join(directory, 'test.sqlite');
  const instance = await startIssuer(undefined, [clientId], approve, approve, file);
  const key = await createSigner();
  const attempt = randomId();
  const day = 86_400_000;
  const initial = instance.issue(clientId, day * 365);
  const raw = initial.rawRefreshToken;
  const first = await pendingRequest(instance, key, raw, attempt);
  expect(first.status).toBe(200);
  const fast = await pendingRequest(instance, key, raw, attempt);
  expect(fast.status).toBe(200);
  expect(fast.body.refresh_token === first.body.refresh_token).toBe(true);
  await instance.stop();
  const restart = await startIssuer(undefined, [], approve, approval => {
    return approval.familyId === initial.session.familyId && approval.ownerUserId === userId
      && approval.clientId === clientId;
  }, file);
  const tokens = restart.runtime.getTokenService()!;
  let previous = first;
  const start = Date.now();
  for (const elapsed of [301_000, day, day * 30, day * 180]) {
    setSystemTime(start + elapsed);
    const left = await challenge(restart, key, raw, attempt);
    const right = await challenge(restart, key, raw, attempt);
    const [recovered, retry] = await Promise.all([
      pendingRequest(restart, key, raw, attempt, left),
      pendingRequest(restart, key, raw, attempt, right),
    ]);
    expect(recovered.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(recovered.body.refresh_token === retry.body.refresh_token).toBe(true);
    expect(recovered.body.refresh_token !== previous.body.refresh_token).toBe(true);
    expect(recovered.body.access_token !== previous.body.access_token).toBe(true);
    expect(await tokens.resolveAuthContext(previous.body.access_token)).toBeNull();
    expect((await pendingRequest(restart, key, previous.body.refresh_token, randomId())).status).toBe(400);
    expect((await pendingRequest(restart, key, raw, attempt, left)).body.error).toBe('invalid_dpop_proof');
    expect(restart.raw.query('SELECT COUNT(*) AS count FROM _auth_native_refresh_pending').get()).toEqual({ count: 1 });
    expect(restart.raw.query('SELECT rotation_count, expires_at FROM _auth_native_sessions ORDER BY rotation_count').all())
      .toEqual([0, 1].map(rotation_count => ({ rotation_count, expires_at: initial.session.expiresAt })));
    previous = recovered;
  }
  setSystemTime(start + day * 365 + 1);
  expect((await pendingRequest(restart, key, raw, attempt)).body.error).toBe('invalid_grant');
});

test('v2 acknowledgement via Bearer or signed successor use fences even an outstanding nonce', async () => {
  const instance = await startIssuer(undefined, [clientId], () => true, () => true);
  const key = await createSigner();
  for (const type of ['bearer', 'tenants', 'rotate'] as const) {
    const raw = instance.issue().rawRefreshToken;
    const attempt = randomId();
    const first = await pendingRequest(instance, key, raw, attempt);
    expect(first.status).toBe(200);
    setSystemTime(Date.now() + 301_000);
    const nonce = await challenge(instance, key, raw, attempt);
    if (type === 'bearer') {
      expect((await instance.acknowledge(first.body.access_token)).status).toBe(200);
    } else if (type === 'tenants') {
      const value = first.body.refresh_token;
      expect((await instance.post('/oauth/tenants', { refresh_token: value, client_id: clientId },
        await key.sign('/oauth/tenants', value))).status).toBe(200);
    } else {
      expect((await pendingRequest(instance, key, first.body.refresh_token, randomId())).status).toBe(200);
    }
    expect((await pendingRequest(instance, key, raw, attempt, nonce)).body.error).toBe('invalid_grant');
    expect((await instance.acknowledge(first.body.access_token)).status).toBe(200);
  }
});

test('v2 replacement rolls back together and cannot issue after denial, revocation or wrong proof', async () => {
  let enabled = false;
  const instance = await startIssuer(undefined, [clientId], () => true, () => enabled);
  const key = await createSigner();
  const raw = instance.issue().rawRefreshToken;
  const attempt = randomId();
  const first = await pendingRequest(instance, key, raw, attempt);
  expect(first.status).toBe(200);
  setSystemTime(Date.now() + 301_000);
  const deniedNonce = await challenge(instance, key, raw, attempt);
  expect((await pendingRequest(instance, key, raw, attempt, deniedNonce)).body.error).toBe('invalid_grant');
  enabled = true;
  expect((await instance.refresh(raw)).body.error).toBe('invalid_dpop_proof');
  expect((await pendingRequest(instance, await createSigner(), raw, attempt)).body.error).toBe('invalid_dpop_proof');
  const nonce = await challenge(instance, key, raw, attempt);
  instance.db.exec(`CREATE TRIGGER fail_pending BEFORE INSERT ON _auth_native_refresh_pending
    BEGIN SELECT RAISE(ABORT, 'synthetic pending failure'); END`);
  expect((await pendingRequest(instance, key, raw, attempt, nonce)).status).toBe(503);
  expect(instance.raw.query('SELECT COUNT(*) AS count FROM _auth_native_refresh_pending').get()).toEqual({ count: 1 });
  expect(instance.raw.query('SELECT COUNT(*) AS count FROM _auth_native_sessions').get()).toEqual({ count: 2 });
  instance.db.exec('DROP TRIGGER fail_pending');
  const replaced = await pendingRequest(instance, key, raw, attempt, nonce);
  expect(replaced.status).toBe(200);
  setSystemTime(Date.now() + 301_000);
  const beforeLogout = await challenge(instance, key, raw, attempt);
  const token = replaced.body.refresh_token;
  expect((await instance.post('/oauth/revoke', { token, client_id: clientId },
    await key.sign('/oauth/revoke', token))).status).toBe(200);
  expect((await pendingRequest(instance, key, raw, attempt, beforeLogout)).body.error).toBe('invalid_grant');
  expect(instance.raw.query('SELECT COUNT(*) AS count FROM _auth_native_refresh_pending').get()).toEqual({ count: 0 });
});

test('v2 retires a specific expired receipt even when foreign keys are off and cleanup is backlogged', async () => {
  const instance = await startIssuer(undefined, [clientId], () => true, () => true);
  const raw = instance.issue().rawRefreshToken;
  const key = await createSigner();
  const attempt = randomId();
  expect((await pendingRequest(instance, key, raw, attempt)).status).toBe(200);
  instance.raw.exec('PRAGMA foreign_keys = OFF');
  instance.raw.exec(`WITH RECURSIVE older(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM older WHERE i<101)
    INSERT INTO _auth_native_refresh_receipts (predecessor_id,successor_id,ciphertext,expires_at)
    SELECT 'older-'||i, 'older-child-'||i, 'expired', 1 FROM older`);
  setSystemTime(Date.now() + 301_000);
  const replacement = await pendingRequest(instance, key, raw, attempt);
  expect(replacement.status).toBe(200);
  expect(instance.raw.query('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get()).toEqual({ count: 2 });
  expect(instance.raw.query('SELECT COUNT(*) AS count FROM _auth_native_refresh_pending').get()).toEqual({ count: 1 });
  const repeated = await pendingRequest(instance, key, raw, attempt);
  expect(repeated.status).toBe(200);
  expect(repeated.body.refresh_token === replacement.body.refresh_token).toBe(true);
  expect(instance.raw.query('SELECT COUNT(*) AS count FROM _auth_native_refresh_receipts').get()).toEqual({ count: 1 });
});

test('v2 recovery cannot retroactively enroll a prior rotation or weaken different-attempt containment', async () => {
  const key = await createSigner();
  const instance = await startIssuer(undefined, [clientId], () => true, () => true);
  const raw = instance.issue().rawRefreshToken;
  const attempt = randomId();
  const old = await instance.refresh(raw, {
    attempt, proof: await key.sign('/oauth/token', raw, { refresh_attempt_id: attempt }),
  });
  expect(old.status).toBe(200);
  setSystemTime(Date.now() + 301_000);
  expect((await pendingRequest(instance, key, raw, attempt)).body.error).toBe('invalid_grant');
  const protectedSession = await pendingRequest(instance, key, old.body.refresh_token, randomId());
  expect(protectedSession.status).toBe(200);
  setSystemTime(Date.now() + 301_000);
  expect((await pendingRequest(instance, key, old.body.refresh_token, randomId())).body.error).toBe('invalid_grant');
  expect((await instance.acknowledge(protectedSession.body.access_token)).status).toBe(401);
  expect(instance.raw.query('SELECT COUNT(*) AS count FROM _auth_native_refresh_pending').get()).toEqual({ count: 0 });
});

function randomId(): string {
  return randomBytes(24).toString('base64url');
}

async function createSigner() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const { kty, crv, x, y } = await exportJWK(publicKey);
  return {
    thumbprint: await calculateJwkThumbprint({ kty, crv, x, y }),
    sign(path: string, token: string, extra: Record<string, string | number> = {}) {
      return new SignJWT({
        htm: 'POST', htu: issuer + path,
        refresh_token_hash: createHash('sha256').update(token).digest('base64url'),
        iat: Math.floor(Date.now() / 1_000), jti: randomId(), ...extra,
      }).setProtectedHeader({
        typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y },
        ...(extra.refresh_proof_version === 2 ? { zero_native_proof: 2 } : {}),
      }).sign(privateKey);
    },
  };
}

async function startIssuer(
  snapshot?: Uint8Array,
  clientIds = [clientId],
  authorizeFamily?: NonNullable<NativeAuthConfig['refreshRecovery']>['authorizeFamily'],
  authorizeOrphan?: NonNullable<NativeAuthConfig['refreshRecovery']>['authorizeOrphan'],
  file?: string,
  tenancy: 'single' | 'multi' = 'single',
) {
  const raw = snapshot ? Database.deserialize(snapshot, false) : new Database(file ?? ':memory:');
  const db = createReactiveDB({ database: raw, ownsDatabase: true });
  const authConfig = resolveAuthBehaviorConfig({
    bootstrap: 'public',
    tenancy,
    nativeApps: {
      issuer,
      refreshRotation: { minRotationInterval: '0s' },
      refreshRecovery: { encryptionKey: operatorKey, clientIds, authorizeFamily, authorizeOrphan },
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
    if (!snapshot && !db.prepare('SELECT 1 FROM users WHERE user_id = ?').get(userId)) {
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
    raw, db, runtime, appRuntime, app,
    issue(client = clientId, ttlMs = 1_800_000) {
      const issued = prepareNativeSession({
        userId, clientId: client, scope: 'openid', authGeneration: runtime.getStore()!.getAuthGeneration(userId),
        ttlMs,
      });
      expect(sessions.consumeCodeAndInsert(() => true, issued.session)).toBe(true);
      return issued;
    },
    /** Call the ordinary authenticated UserInfo route after simulated local commit. */
    async acknowledge(accessToken: string) {
      return app.handle(new Request(issuer + '/oauth/userinfo', {
        headers: { Authorization: 'Bearer ' + accessToken },
      }));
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

for (const entry of ['upgrade', 'approval', 'approval-ack'] as const) {
  const name = entry === 'approval-ack'
    ? 'a lost durable approval acknowledgement withholds access and preserves issuer authority until explicit logout'
    : `public SDK and issuer survive clock lead, lost rotation and both restarts after ${entry}`;
  test(name, async () => {
    const authorize = ({ ownerUserId }: { ownerUserId: string }) => ownerUserId === userId;
    let server = await startIssuer(undefined, [clientId], authorize, authorize);
    const pair = await generateKeyPair('ES256');
    const { x, y } = await exportJWK(pair.publicKey);
    const data = new Map<string, string>();
    let revision = 0;
    let locked = false;
    const vault: NativeSecureVault = {
      async get(key) { return data.get(key) ?? null; },
      async set(key, value) { data.set(key, value); },
      async delete(key) { data.delete(key); },
      async withSessionLock(_key, signal, run) {
        signal.throwIfAborted();
        expect(locked).toBeFalse();
        locked = true;
        try { return await run(); } finally { locked = false; }
      },
      async readSession(key) { return { revision: String(revision), value: data.get(key) ?? null }; },
      async compareAndSetSession(key, expected, value) {
        if (String(revision) !== expected) return false;
        if (value === null) data.delete(key);
        else data.set(key, value);
        revision++;
        // The host committed the approved family, then lost its completion message.
        if (entry === 'approval-ack' && revision === 1) throw new Error('Lost durable approval acknowledgement');
        return true;
      },
    };
    const sessionKey = 'installation.session.v1';
    if (entry === 'upgrade') {
      const previous = server.issue();
      data.set(sessionKey, JSON.stringify({ version: 1, value: {
        issuer, clientId, subject: userId, refreshToken: previous.rawRefreshToken,
        identity: { iss: issuer, sub: userId, aud: clientId, exp: 1, iat: 0 },
      } }));
    }
    let approvalUrl = '';
    let loseReply = entry !== 'approval-ack';
    const results: number[] = [];
    const revocations: number[] = [];
    const redirectUri = 'com.example.' + clientId + ':/oauth/callback';
    const client = () => createNativeAuthClient({
      issuer, clientId, durableRefresh: true, scopes: ['openid'], storageNamespace: 'installation',
      now: () => Date.now() + 10_000,
      vault, refreshProofSigner: {
        async publicKey() { return { kty: 'EC', crv: 'P-256', x: x!, y: y! }; },
        async sign(input) {
          return new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
            pair.privateKey, new Uint8Array(input)));
        },
      },
      browser: { async open(url) { approvalUrl = url; } },
      callbacks: { async prepare() {
        return { redirectUri, async dispose() {}, async waitForCallback() {
          const params = new URL(approvalUrl).searchParams;
          const requests = new NativeRequestStore(server.db);
          const { rawRequestId } = requests.create({
            clientId, redirectUri, state: params.get('state')!, nonce: params.get('nonce')!,
            prompt: null, scope: 'openid', codeChallenge: params.get('code_challenge')!, ttlMs: 60_000,
          });
          expect(requests.claimForUser(rawRequestId, userId)).toBeTrue();
          const code = new NativeCodeStore(server.db).issue(rawRequestId, userId,
            server.runtime.getStore()!.getAuthGeneration(userId), 60_000)!.rawCode;
          return redirectUri + '?' + new URLSearchParams({ code, state: params.get('state')!, iss: issuer });
        } };
      } },
      async fetch(url, init) {
        if (String(url) === issuer + '/jwks') return Response.json(server.runtime.getTokenService()!.getJWKS());
        const reply = await server.app.handle(new Request(url, init));
        if (String(url) === issuer + '/oauth/revoke') revocations.push(reply.status);
        if (String(url) === issuer + '/oauth/token') {
          results.push(reply.status);
          if ((init?.body as URLSearchParams).get('grant_type') === 'refresh_token' && reply.ok && loseReply) {
            loseReply = false;
            throw new Error('Simulated dropped connection after commit');
          }
        }
        return reply;
      },
    });
    const initial = client();
    if (entry === 'approval-ack') {
      const states: string[] = [];
      const unsubscribe = initial.subscribe(state => states.push(state.status));
      await expect(initial.signIn()).rejects.toMatchObject({ outcome: 'pending' });
      unsubscribe();
      expect(states).not.toContain('authenticated');
      expect(initial.state.error?.outcome).toBe('pending');
      expect(initial.getUser()).toBeNull();
      expect(results.splice(0)).toEqual([400, 200]);
      expect(data.get(sessionKey)?.includes('grantId')).toBeTrue();
      expect(revocations).toEqual([]);
      expect(server.db.prepare('SELECT COUNT(*) AS n FROM _auth_native_sessions').get()).toEqual({ n: 1 });

      const restored = client();
      expect((await restored.initialize()).status).toBe('authenticated');
      expect(results).toEqual([400, 200]);
      expect(revocations).toEqual([]);
      const bearer = (await restored.getAccessToken())!;
      expect((await server.acknowledge(bearer)).status).toBe(200);
      await restored.signOut();
      expect(restored.state.status).toBe('anonymous');
      expect(data.has(sessionKey)).toBeFalse();
      expect(revocations).toEqual([400, 200]);
      expect((await server.acknowledge(bearer)).status).toBe(401);
      expect(server.db.prepare('SELECT COUNT(*) AS n FROM _auth_native_sessions').get()).toEqual({ n: 0 });
      return;
    }
    if (entry === 'approval') {
      expect((await initial.signIn()).status).toBe('authenticated');
      expect(results.splice(0)).toEqual([400, 200]);
      expect(data.get(sessionKey)?.includes('grantId')).toBeTrue();
    }
    const interrupted = entry === 'approval' ? initial.refresh() : initial.initialize();
    await expect(interrupted).rejects.toMatchObject({ outcome: 'pending' });
    expect(results.splice(0)).toEqual([400, 200]);
    expect(data.get(sessionKey)?.includes('attemptId')).toBeTrue();
    server.db.exec('UPDATE _auth_native_refresh_receipts SET expires_at=1');
    server.db.exec('UPDATE _auth_native_refresh_pending SET recover_after=1');
    const image = server.raw.serialize();
    await server.stop();
    server = await startIssuer(image, [], authorize, authorize);
    const reopened = client();
    expect((await reopened.initialize()).status).toBe('authenticated');
    expect(results).toEqual([400, 200]);
    expect(data.get(sessionKey)?.includes('attemptId')).toBeFalse();
    expect((await server.acknowledge((await reopened.getAccessToken())!)).status).toBe(200);
    expect(server.db.prepare('SELECT count(*) AS n FROM _auth_native_refresh_pending').get()).toEqual({ n: 0 });
  });
}
