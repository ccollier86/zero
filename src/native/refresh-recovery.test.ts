import { expect, test } from 'bun:test';
import { calculateJwkThumbprint, jwtVerify, SignJWT } from 'jose';
import { encodeBase64Url, utf8 } from './crypto';
import { NativeAuthError } from './errors';
import type { NativeRefreshProofSigner } from './adapter-types';
import type { NativeStoredSession } from './oidc-types';
import { testClientId, testIssuer, testJson, testMetadata, testTokenResponse } from './test-provider';
import { createNativeTestHarness } from './test-support';

test('recovers a lost rotation with a fresh proof and preserves the valid bearer', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.loseReply = true;
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  expect(auth.state.identity?.sub).toBe('user-1');
  const pending = f.stored()!.refreshRecovery!;
  expect(pending.attemptId).toHaveLength(22);
  const heartbeat = () => auth.fetch('/api/heartbeat', {}, { useUnexpiredAccessToken: true });
  expect(await (await heartbeat()).text()).toBe('Bearer access-initial');
  expect(f.proofs).toHaveLength(1);

  await Promise.all([auth.refresh(), auth.refresh()]);
  expect(f.rotations).toBe(1);
  expect(f.proofs).toHaveLength(2);
  expect(f.proofs[1]!.refresh_attempt_id).toBe(pending.attemptId as string);
  expect(f.proofs[1]!.jti).not.toBe(f.proofs[0]!.jti);
  expect(f.stored()?.refreshRecovery).toEqual({ keyThumbprint: pending.keyThumbprint });
  expect(auth.state.status).toBe('authenticated');
});

test('a cold process keeps the stored attempt when discovery no longer advertises enrollment', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.loseReply = true;
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  f.advertise = false;
  await expect(f.client().initialize()).resolves.toMatchObject({ status: 'authenticated' });
  expect(f.proofs[1]!.refresh_attempt_id).toBe(f.proofs[0]!.refresh_attempt_id);
  expect(f.proofs[1]!.jti).not.toBe(f.proofs[0]!.jti);
  expect(f.rotations).toBe(1);
});

test('a bound vault cannot fall back to a bearer refresh when the signer is unavailable', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  await auth.refresh();
  const saved = f.stored();
  await expect(f.client(false).initialize()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_PROOF_UNAVAILABLE' });
  expect(f.stored()).toEqual(saved);
  expect(f.proofs).toHaveLength(1);
});

test.each(['NATIVE_STORAGE_LOCKED', 'NATIVE_REFRESH_KEY_LOST'])(
  'a v1 tenant switch blocked by %s preserves the saved bound session for repair', async code => {
    const f = await fixture();
    const auth = f.client();
    await auth.signIn();
    await auth.refresh();
    const saved = f.stored();
    f.signerFailure = code;
    await expect(auth.switchTenant('other')).rejects.toMatchObject({ code });
    expect(f.stored()).toEqual(saved);
    expect(f.revocations).toHaveLength(0);
    f.signerFailure = '';
    expect((await auth.switchTenant('other')).activeTenant?.tenantId).toBe('other');
  },
);

test('recovered access renewal keeps the issuer receipt expiry', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.loseReply = true;
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  f.clockOffsetMs = 59_000;
  await auth.refresh();
  f.refreshUnavailable = true;
  const heartbeat = () => auth.fetch('/api/heartbeat', {}, { useUnexpiredAccessToken: true });
  expect(await (await heartbeat()).text()).toBe('Bearer access-successor');
  f.clockOffsetMs += 1_500;
  await expect(heartbeat()).rejects.toMatchObject({ code: 'OIDC_TOKEN_TEMPORARILY_UNAVAILABLE' });
  expect(f.heartbeatCalls).toBe(1);
});

test('a heartbeat starts one refresh at the 30-second lead without waiting or reusing past expiry', async () => {
  const f = await fixture();
  f.initialAccessSeconds = 60;
  const auth = f.client();
  await auth.signIn();
  const heartbeat = async () => (await auth.fetch(
    '/api/heartbeat', {}, { useUnexpiredAccessToken: true },
  )).text();
  f.clockOffsetMs = 29_999;
  expect(await heartbeat()).toBe('Bearer access-initial');
  expect(f.proofs).toHaveLength(0);

  f.clockOffsetMs = 30_000;
  const release = f.holdReply();
  try {
    expect(await Promise.all([heartbeat(), heartbeat()])).toEqual(['Bearer access-initial', 'Bearer access-initial']);
    await f.dispatched;
    expect(f.proofs).toHaveLength(1);
    const failed = deferred();
    const unsubscribe = auth.subscribe(state => {
      if (state.error?.code === 'NATIVE_REFRESH_RECOVERY_PENDING') failed.resolve();
    });
    try {
      f.loseReply = true;
      release();
      await failed.promise;
    } finally {
      unsubscribe();
    }
  } finally {
    release();
  }
  f.clockOffsetMs = 59_999;
  expect(await heartbeat()).toBe('Bearer access-initial');
  expect(f.proofs).toHaveLength(1);

  f.clockOffsetMs = 60_000;
  f.refreshUnavailable = true;
  await expect(heartbeat()).rejects.toMatchObject({ code: 'OIDC_TOKEN_TEMPORARILY_UNAVAILABLE' });
  expect(f.proofs).toHaveLength(2);
  expect(f.heartbeatCalls).toBe(4);
});

test('a failed attempt save sends no rotation and leaves the legacy credential intact', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.failAttempt = true;
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  expect(f.proofs).toHaveLength(0);
  expect(f.stored()?.refreshToken).toBe('refresh-initial');
  expect(f.stored()?.refreshRecovery).toBeUndefined();
  await auth.refresh();
  expect(f.rotations).toBe(1);
});

test('a rejected successor write recovers the exact same rotation', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.failSuccessor = 'before';
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  expect(f.revocations).toEqual([]);
  expect(f.stored()?.refreshRecovery?.attemptId).toBe(f.proofs[0]!.refresh_attempt_id);
  await auth.refresh();
  expect(f.rotations).toBe(1);
  expect(f.stored()?.refreshToken).toBe('zr1_successor');
});

test('a lost successor write acknowledgement installs the matching durable record', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.failSuccessor = 'after';
  await expect(auth.refresh()).resolves.toMatchObject({ status: 'authenticated' });
  expect(f.rotations).toBe(1);
  expect(f.proofs).toHaveLength(1);
  expect(f.stored()?.refreshRecovery?.attemptId).toBeUndefined();
  expect(f.revocations).toEqual([]);
});

test('a temporary JWKS error retains the attempt through a cold retry', async () => {
  const f = await fixture();
  await f.client().signIn();
  f.keysUnavailable = true;
  const cold = f.client();
  await expect(cold.initialize()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  expect(f.stored()?.refreshRecovery?.attemptId).toBe(f.proofs[0]!.refresh_attempt_id);
  expect(f.revocations).toEqual([]);
  f.keysUnavailable = false;
  await cold.initialize();
  expect(f.proofs[1]!.refresh_attempt_id).toBe(f.proofs[0]!.refresh_attempt_id);
  expect(f.rotations).toBe(1);
});

test('a verified subject mismatch retires the session and revokes with installation proof', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.subject = 'other-user';
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'OIDC_SUBJECT_MISMATCH' });
  expect(auth.state.identity).toBeNull();
  expect(f.stored()).toBeUndefined();
  await f.revocation;
  expect(f.revocations).toEqual(['zr1_successor']);
});

test('sign-out fences a late reply and signs revocation of the persisted predecessor', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  const release = f.holdReply();
  const refresh = auth.refresh().catch(error => error);
  await f.dispatched;
  await auth.signOut();
  release();
  expect(await refresh).toMatchObject({ code: 'NATIVE_OPERATION_SUPERSEDED' });
  expect(f.stored()).toBeUndefined();
  expect(auth.state.status).toBe('anonymous');
  expect(f.revocations).toEqual(['refresh-initial']);
});

test('sign-out blocks refresh dispatch while the signer is still running', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  const hold = f.holdSigning();
  const refreshed = auth.refresh().catch(error => error);
  await hold.started;
  await auth.signOut();
  hold.release();
  expect(await refreshed).toMatchObject({ code: 'NATIVE_OPERATION_SUPERSEDED' });
  expect(f.proofs).toHaveLength(0);
  expect(f.revocations).toEqual(['refresh-initial']);
  expect(f.stored()).toBeUndefined();
});

test('a delayed 401 from a retired session cannot start another refresh', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  await auth.refresh();
  const hold = f.holdHeartbeat();
  const request = auth.fetch('/api/heartbeat', {}, { useUnexpiredAccessToken: true }).catch(error => error);
  await hold.started;
  await auth.signOut();
  f.rejectBearer = true;
  hold.release();
  expect(await request).toMatchObject({ code: 'NATIVE_OPERATION_SUPERSEDED' });
  expect(f.proofs).toHaveLength(1);
  expect(f.revocations).toEqual(['zr1_successor']);
});

test('bound tenant operations resolve pending refresh and sign the selected tenant', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.loseReply = true;
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  expect(await auth.listTenants()).toEqual({ activeTenantId: null, tenants: [] });
  expect(f.rotations).toBe(1);
  const switched = await auth.switchTenant('tenant-b');
  expect(switched.activeTenant?.tenantId).toBe('tenant-b');
  expect(f.stored()?.refreshToken).toBe('zr1_switched');
  expect(f.stored()?.refreshRecovery?.keyThumbprint).toHaveLength(43);
});

test('a result from an issuer without binding acknowledgement cannot install a legacy successor', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.acknowledge = false;
  await expect(auth.refresh()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_RECOVERY_PENDING' });
  expect(f.stored()?.refreshRecovery?.attemptId).toBe(f.proofs[0]!.refresh_attempt_id);
  expect(f.stored()?.refreshToken).toBe('refresh-initial');
});

test('a rejected bearer cannot be used for subsequent heartbeats during failed refresh', async () => {
  const f = await fixture();
  const auth = f.client();
  await auth.signIn();
  f.rejectBearer = true;
  f.refreshUnavailable = true;
  const heartbeat = () => auth.fetch('/api/heartbeat', {}, { useUnexpiredAccessToken: true });
  await expect(heartbeat()).rejects.toMatchObject({ code: 'OIDC_TOKEN_TEMPORARILY_UNAVAILABLE' });
  await expect(heartbeat()).rejects.toMatchObject({ code: 'OIDC_TOKEN_TEMPORARILY_UNAVAILABLE' });
  expect(f.heartbeatCalls).toBe(1);
  expect(f.proofs).toHaveLength(2);
});

test('clients without an enabled signer keep the legacy contract', async () => {
  const f = await fixture();
  const auth = f.client(false);
  await auth.signIn();
  await auth.refresh();
  expect(f.stored()?.refreshRecovery).toBeUndefined();
  expect(f.proofs).toHaveLength(0);
});

async function fixture() {
  const browser = await createNativeTestHarness();
  const signingKeys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'],
  );
  const issuerKeys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'],
  );
  const appKey = await crypto.subtle.exportKey('jwk', signingKeys.publicKey);
  const issuerKey = await crypto.subtle.exportKey('jwk', issuerKeys.publicKey);
  let signingHold: ReturnType<typeof operationHold> | undefined;
  let heartbeatHold: ReturnType<typeof operationHold> | undefined;
  const signer: NativeRefreshProofSigner = {
    async publicKey() {
      if (state.signerFailure) throw new NativeAuthError('Key unavailable.', state.signerFailure);
      return { kty: 'EC', crv: 'P-256', x: appKey.x!, y: appKey.y! };
    },
    async sign(input) {
      const hold = signingHold;
      signingHold = undefined;
      await hold?.wait();
      return new Uint8Array(await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' }, signingKeys.privateKey, new Uint8Array(input),
      ));
    },
  };
  const thumbprint = await calculateJwkThumbprint(appKey);
  const vault = new Map<string, string>();
  const proofs: { jti: string; refresh_attempt_id: string }[] = [];
  const revocations: string[] = [];
  const dispatched = deferred();
  const revocation = deferred();
  let replyGate: Promise<void> | undefined;
  const now = Date.now();
  let receipt: { attemptId: string; result: object; expiry: number } | undefined;
  let currentRefresh = 'refresh-initial';
  const state = {
    advertise: true, acknowledge: true, loseReply: false, failAttempt: false, signerFailure: '',
    failSuccessor: undefined as 'before' | 'after' | undefined,
    keysUnavailable: false, subject: 'user-1', rejectBearer: false, refreshUnavailable: false,
    clockOffsetMs: 0,
    initialAccessSeconds: 3600,
    rotations: 0, heartbeatCalls: 0,
    proofs, revocations, dispatched: dispatched.promise, revocation: revocation.promise,
    stored(): NativeStoredSession | undefined {
      const entry = [...vault].find(([key]) => key.endsWith('.session.v1'));
      return entry && JSON.parse(entry[1]).value as NativeStoredSession;
    },
    holdReply() {
      const held = deferred();
      replyGate = held.promise;
      return held.resolve;
    },
    holdSigning() { return signingHold = operationHold(); },
    holdHeartbeat() { return heartbeatHold = operationHold(); },
    client(withSigner = true) {
      return browser.createClient({
        now: () => now + state.clockOffsetMs,
        refreshProofSigner: withSigner ? signer : undefined,
        secureStorage: {
          async get(key) { return vault.get(key) ?? null; },
          async set(key, value) {
            const stored: NativeStoredSession | undefined = key.endsWith('.session.v1')
              ? JSON.parse(value).value : undefined;
            if (stored?.refreshRecovery?.attemptId && state.failAttempt) {
              state.failAttempt = false;
              throw Error('vault write unavailable');
            }
            const failed = stored?.refreshToken === 'zr1_successor' && state.failSuccessor;
            if (failed) state.failSuccessor = undefined;
            if (failed === 'before') throw Error('vault write unavailable');
            vault.set(key, value);
            if (failed === 'after') throw Error('vault acknowledgement unavailable');
          },
          async delete(key) { vault.delete(key); },
        },
        fetch: async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (url.endsWith('/.well-known/openid-configuration')) {
            return testJson({
              ...testMetadata(),
              zero_tenant_sessions: {
                version: 1, list_endpoint: testIssuer + '/tenants',
                switch_endpoint: testIssuer + '/tenants/switch', proof: 'refresh_token',
              },
              ...(state.advertise ? {
                native_refresh_recovery_version: 1, native_refresh_recovery_supported: true,
                native_refresh_recovery_client_ids: [testClientId],
              } : {}),
            });
          }
          if (url.endsWith('/jwks')) return state.keysUnavailable
            ? new Response(null, { status: 503 })
            : testJson({ keys: [{ ...issuerKey, kid: 'test-key', alg: 'ES256' }] });
          const headers = new Headers(init?.headers);
          if (url.endsWith('/api/heartbeat')) {
            state.heartbeatCalls++;
            const hold = heartbeatHold;
            heartbeatHold = undefined;
            await hold?.wait();
            return new Response(headers.get('Authorization'), { status: state.rejectBearer ? 401 : 200 });
          }
          const form = new URLSearchParams(String(init?.body ?? ''));
          if (url.endsWith('/revoke')) {
            const token = form.get('token')!;
            await verifyProof(headers.get('DPoP')!, url, token);
            revocations.push(token);
            revocation.resolve();
            return new Response(null, { status: 200 });
          }
          if (url.endsWith('/tenants') || url.endsWith('/tenants/switch')) {
            expect(form.get('refresh_token')).toBe(currentRefresh);
            const claims = await verifyProof(headers.get('DPoP')!, url, currentRefresh);
            expect(claims.refresh_attempt_id).toBeUndefined();
            if (url.endsWith('/tenants')) return testJson({ activeTenantId: null, tenants: [] });
            expect(claims.tenant_id).toBe(form.get('tenant_id'));
            currentRefresh = 'zr1_switched';
            return testJson({
              ...testTokenResponse('access-switched', currentRefresh, await signedIdentity()),
              refresh_token_binding: 'dpop-v1',
              active_tenant: { tenantId: claims.tenant_id, kind: 'organization', slug: 'b', name: 'B', role: null },
            });
          }
          if (!url.endsWith('/token')) return new Response(null, { status: 404 });
          if (form.get('grant_type') === 'authorization_code') {
            const nonce = new URL(browser.authUrl()).searchParams.get('nonce')!;
            return testJson({
              ...testTokenResponse('access-initial', 'refresh-initial', await signedIdentity(nonce)),
              expires_in: state.initialAccessSeconds,
            });
          }
          const attemptId = form.get('refresh_attempt_id');
          if (!attemptId) {
            expect(headers.has('DPoP')).toBe(false);
            return testJson(testTokenResponse('access-legacy', 'refresh-legacy', await signedIdentity()));
          }
          const token = form.get('refresh_token')!;
          const saved = state.stored();
          expect(saved?.refreshToken).toBe(token);
          expect(saved?.refreshRecovery).toEqual({ keyThumbprint: thumbprint, attemptId });
          const claims = await verifyProof(headers.get('DPoP')!, url, token);
          expect(claims.refresh_attempt_id).toBe(attemptId);
          expect(proofs.every(old => old.jti !== claims.jti)).toBe(true);
          if (typeof claims.jti !== 'string') throw Error('Expected an installation proof identifier.');
          proofs.push({ jti: claims.jti, refresh_attempt_id: attemptId });
          if (state.refreshUnavailable) return testJson({ error: 'temporarily_unavailable' }, 503);
          if (receipt?.attemptId !== attemptId) {
            expect(token).toBe(currentRefresh);
            state.rotations++;
            currentRefresh = 'zr1_successor';
            const result = {
              ...testTokenResponse('access-successor', currentRefresh, await signedIdentity()),
              ...(state.acknowledge ? { refresh_token_binding: 'dpop-v1' } : {}),
            };
            receipt = { attemptId, result, expiry: now + state.clockOffsetMs + 60_000 };
          }
          dispatched.resolve();
          await replyGate;
          if (state.loseReply) {
            state.loseReply = false;
            throw Error('response lost after issuer commit');
          }
          return testJson({ ...receipt.result, expires_in: (receipt.expiry - now - state.clockOffsetMs) / 1000 });
        },
      });
    },
  };
  async function signedIdentity(nonce?: string) {
    return new SignJWT(nonce === undefined ? {} : { nonce })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setIssuer(testIssuer).setAudience(testClientId).setSubject(state.subject)
      .setIssuedAt().setExpirationTime('5m').sign(issuerKeys.privateKey);
  }
  async function verifyProof(proof: string, endpoint: string, token: string) {
    const { payload, protectedHeader } = await jwtVerify(proof, signingKeys.publicKey, {
      algorithms: ['ES256'], typ: 'dpop+jwt',
    });
    expect(protectedHeader.jwk).toMatchObject({ kty: 'EC', crv: 'P-256', x: appKey.x, y: appKey.y });
    expect(payload).toMatchObject({
      htu: endpoint,
      htm: 'POST',
      refresh_token_hash: encodeBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(utf8(token))))),
    });
    expect(payload.jti).toHaveLength(22);
    return payload;
  }
  return state;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function operationHold() {
  const started = deferred();
  const released = deferred();
  return {
    started: started.promise,
    release: released.resolve,
    wait() {
      started.resolve();
      return released.promise;
    },
  };
}
