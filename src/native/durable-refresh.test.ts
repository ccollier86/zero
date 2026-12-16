/** Installation enrollment, interrupted transactional renewal and typed recovery decisions. */

import { expect, test } from 'bun:test';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, jwtVerify } from 'jose';
import type { NativeSecureVault } from './adapter-types';
import { encodeBase64Url, utf8 } from './crypto';
import { NativeAuthError } from './errors';
import type { NativeStoredSession } from './oidc-types';
import { signTestIdToken, testClientId, testJson, testMetadata, testTokenResponse } from './test-provider';
import { createNativeTestHarness } from './test-support';

test('v2 binds PKCE and proves the installation before persisting an approved session', async () => {
  const f = await fixture();
  const client = f.client();
  expect(await client.signIn()).toMatchObject({ status: 'authenticated' });
  expect(f.committed()?.refreshRecovery).toMatchObject({ keyThumbprint: f.thumbprint });
  expect(f.proofs).toHaveLength(2);
  const grantId = f.committed()!.refreshRecovery!.grantId;
  await Promise.all([client.refresh(), client.refresh()]);
  expect(f.proofs).toHaveLength(4);
  expect(f.committed()!.refreshRecovery).toEqual({ grantId, keyThumbprint: f.thumbprint });
  await client.signOut();
  expect(f.proofs).toHaveLength(6);
  expect(f.committed()).toBeNull();
});

test('a gateway denial at tenant switch withholds access but preserves the committed source', async () => {
  const f = await fixture();
  const client = f.client();
  await client.signIn();
  const previous = f.committed();
  f.gateway = 403;
  await expect(client.switchTenant('other')).rejects.toMatchObject({ outcome: 'pending', retryAfterMs: 7000 });
  expect(client.getUser()).toBeNull();
  expect(f.committed()).toEqual(previous);
  f.gateway = 0;
  expect((await client.refresh()).status).toBe('authenticated');
});

test('parallel cold processes re-read committed state under a single host lock', async () => {
  const f = await fixture();
  await f.client().signIn();
  await Promise.all([f.client().initialize(), f.client().initialize()]);
  expect(f.refreshes).toEqual(['refresh-1', 'refresh-2']);
  expect(f.committed()?.refreshToken).toBe('refresh-3');
});

test('v2 fails closed without explicit capability or the whole transactional adapter', async () => {
  const f = await fixture();
  f.supported = false;
  await expect(f.client().signIn()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_UNSUPPORTED' });
  expect(f.proofs).toHaveLength(0);
  f.supported = true;
  f.advertiseClient = false;
  await expect(f.client().signIn()).rejects.toMatchObject({ code: 'NATIVE_REFRESH_UNSUPPORTED' });
  expect(() => f.client({ ...f.vault, compareAndSetSession: undefined })).toThrow('transactional storage');
});

test('an empty tombstone fences a delayed first approval write after sign-out', async () => {
  const f = await fixture();
  const client = f.client();
  const write = f.block('successor');
  await expect(client.signIn()).rejects.toThrow();
  await client.signOut();
  write.release();
  await write.settled;
  expect(f.staleWrites).toBe(1);
  expect(f.committed()).toBeNull();
});

test('a stale process cannot delete or revoke a replacement login', async () => {
  const f = await fixture();
  const first = f.client();
  await first.signIn();
  const second = f.client();
  await second.signIn();
  const replacement = f.committed();
  await expect(first.signOut()).rejects.toMatchObject({ code: 'NATIVE_OPERATION_SUPERSEDED' });
  expect(f.committed()).toEqual(replacement);
  await second.refresh();
  expect(f.refreshes).toEqual([replacement!.refreshToken]);
});

test('a refused lock never dispatches an operation after the caller deadline', async () => {
  const f = await fixture();
  const delayed = deferred();
  const client = f.client({
    ...f.vault,
    async withSessionLock(_key, _signal, operation) {
      await delayed.promise;
      return operation();
    },
  });
  await client.signIn();
  await expect(client.refresh()).rejects.toMatchObject({ outcome: 'pending' });
  delayed.release();
  await Bun.sleep(10);
  expect(f.proofs).toHaveLength(2);
  expect(f.committed()?.refreshRecovery?.attemptId).toBeUndefined();
});

test.each(['attempt', 'successor'] as const)(
  'a stalled %s CAS is bounded and cannot resurrect a signed-out grant', async phase => {
    const f = await fixture();
    const client = f.client();
    await client.signIn();
    const write = f.block(phase);
    await expect(client.refresh()).rejects.toMatchObject({ outcome: 'pending' });
    expect(f.proofs.length).toBe(phase === 'attempt' ? 2 : 4);
    await client.signOut();
    write.release();
    await write.settled;
    expect(client.state.status).toBe('anonymous');
    expect(f.committed()).toBeNull();
    expect(f.staleWrites).toBe(1);
  },
);

test('a newer login fences a delayed successor and invalidates the old owner', async () => {
  const f = await fixture();
  const first = f.client();
  await first.signIn();
  const write = f.block('successor');
  await expect(first.refresh()).rejects.toMatchObject({ outcome: 'pending' });
  const second = f.client();
  await second.signIn();
  const replacement = f.committed();
  write.release();
  await write.settled;
  await expect(first.refresh()).rejects.toMatchObject({ code: 'NATIVE_OPERATION_SUPERSEDED' });
  expect(first.state.status).toBe('anonymous');
  expect(f.committed()).toEqual(replacement);
});

test('a lost durable acknowledgment withholds unconfirmed access and reloads on the next lock', async () => {
  const f = await fixture();
  const client = f.client();
  await client.signIn();
  f.loseCommitReply = true;
  await expect(client.refresh()).rejects.toMatchObject({ outcome: 'pending' });
  const next = f.committed();
  expect(next?.refreshRecovery?.attemptId).toBeUndefined();
  await client.refresh();
  expect(f.refreshes).toEqual(['refresh-1', next!.refreshToken]);
});

test('clock challenge stops after one fresh retry and retains the attempt for cold recovery', async () => {
  const f = await fixture();
  const client = f.client();
  await client.signIn();
  f.repeatChallenge = true;
  await expect(client.refresh()).rejects.toMatchObject({ outcome: 'clock_challenge' });
  expect(f.proofs).toHaveLength(4);
  const attempt = f.committed()?.refreshRecovery?.attemptId;
  expect(attempt).toHaveLength(22);
  f.repeatChallenge = false;
  await f.client().initialize();
  expect(f.proofs[4]!.refresh_attempt_id).toBe(attempt);
  expect(f.proofs[5]!.refresh_attempt_id).toBe(attempt);
});

test.each([-60_000, 600_000])('a signed ID token outside skew %i never authorizes or discards the operation', async offset => {
  const f = await fixture();
  const client = f.client();
  await client.signIn();
  f.offset = offset;
  await expect(client.refresh()).rejects.toMatchObject({ code: 'OIDC_ID_TOKEN_CLOCK_UNVERIFIED' });
  expect(client.state.identity).toBeNull();
  expect(f.committed()?.refreshRecovery?.attemptId).toHaveLength(22);
});

test('locked and lost keys remain distinct, and replacement keys never spend the credential', async () => {
  const f = await fixture();
  const client = f.client();
  await client.signIn();
  f.keyFailure = 'NATIVE_STORAGE_LOCKED';
  await expect(client.refresh()).rejects.toMatchObject({ outcome: 'storage_locked' });
  f.keyFailure = 'NATIVE_REFRESH_KEY_LOST';
  await expect(client.refresh()).rejects.toMatchObject({ outcome: 'key_lost' });
  expect(client.state.identity).toBeNull();
  expect(f.proofs).toHaveLength(2);
});

test.each([200, 401, 403, 429, 503])('intermediary %i preserves the pending grant', async status => {
  const f = await fixture();
  const client = f.client();
  await client.signIn();
  f.gateway = status;
  await expect(client.refresh()).rejects.toMatchObject({ outcome: 'pending' });
  expect(f.committed()?.refreshRecovery?.attemptId).toHaveLength(22);
  if (status !== 200) expect(client.state.error?.retryAfterMs).toBe(7000);
});

test.each([200, 400, 401, 403])('legacy gateway %i cannot erase a credential', async status => {
  const harness = await createNativeTestHarness();
  await harness.auth.signIn();
  const stored = [...harness.vault.values()];
  const client = harness.createClient({
    async fetch(input) {
      if (String(input).endsWith('/.well-known/openid-configuration')) return testJson(testMetadata());
      if (status === 400) return testJson({ error: 'invalid_dpop_proof' }, 400);
      if (status === 401) return testJson({ error: 'invalid_grant' }, 401);
      return new Response('<html>Unavailable</html>', { status });
    },
  });
  await expect(client.initialize()).rejects.toBeInstanceOf(NativeAuthError);
  expect([...harness.vault.values()]).toEqual(stored);
});

test.each(['read', 'clear'])('verified denial retires access before a stalled cleanup %s', async phase => {
  const f = await fixture();
  const stalled = deferred();
  let blocked = false;
  const client = f.client({
    ...f.vault,
    async readSession(key) {
      if (!blocked && phase === 'read' && f.proofs.length === 4) {
        blocked = true;
        stalled.release();
        return new Promise<never>(() => undefined);
      }
      return f.vault.readSession!(key);
    },
    async compareAndSetSession(key, revision, value) {
      if (!blocked && phase === 'clear' && value === null) {
        blocked = true;
        stalled.release();
        return new Promise<never>(() => undefined);
      }
      return f.vault.compareAndSetSession!(key, revision, value);
    },
  });
  await client.signIn();
  f.gateway = 400;
  const denied = client.refresh().catch(error => error);
  await stalled.promise;
  expect(client.state.error?.outcome).toBe('approval_required');
  expect(client.state.identity).toBeNull();
  expect(await denied).toMatchObject({ outcome: 'approval_required' });
  expect(await client.getAccessToken()).toBeNull();
  await client.signOut();
  expect(f.committed()).toBeNull();
});

test.each(['issuer', 'clientId'])('a different %s cannot revoke or mutate a shared namespace', async field => {
  const harness = await createNativeTestHarness();
  const storageNamespace = 'shared-host';
  await harness.createClient({ storageNamespace }).signIn();
  const [key, raw] = [...harness.vault.entries()][0]!;
  const record = JSON.parse(raw);
  if (field === 'issuer') {
    record.value.issuer = record.value.identity.iss = 'https://foreign.example/auth';
  } else record.value.clientId = 'other-app';
  const saved = JSON.stringify(record);
  harness.vault.set(key, saved);
  for (const operation of ['initialize', 'signOut', 'signIn'] as const) {
    const cold = harness.createClient({ storageNamespace });
    await expect(cold[operation]()).rejects.toMatchObject({ code: 'NATIVE_VAULT_SCOPE_MISMATCH' });
    expect(harness.vault.get(key)).toBe(saved);
    expect(harness.revokedTokens).toEqual([]);
    expect(harness.refreshCalls()).toBe(0);
  }
});

test('issuer invalid_grant clears this committed generation and requires approval', async () => {
  const f = await fixture();
  const client = f.client();
  await client.signIn();
  f.gateway = 400;
  await expect(client.refresh()).rejects.toMatchObject({ outcome: 'approval_required' });
  expect(client.state.identity).toBeNull();
  expect(f.committed()).toBeNull();
});

/** Simulate a durable vault and a signed issuer without any external sessions. */
async function fixture() {
  const harness = await createNativeTestHarness();
  const issuer = await generateKeyPair('ES256');
  const jwk = await exportJWK(issuer.publicKey);
  const key = await generateKeyPair('ES256');
  const publicKey = await exportJWK(key.publicKey);
  const thumbprint = await calculateJwkThumbprint(publicKey);
  const proofs: Array<Record<string, unknown>> = [];
  const nonce = 'a'.repeat(96);
  const records = new Map<string, string>();
  let session: string | null = null;
  let revision = 0;
  let lock = Promise.resolve();
  let generation = 0;
  let blocked: { phase: string; wait: Promise<void>; settle(): void } | undefined;
  const vault: NativeSecureVault = {
    async get(key) { return records.get(key) ?? null; },
    async set(key, value) { records.set(key, value); },
    async delete(key) { records.delete(key); },
    async withSessionLock(_key, _signal, operation) {
      const result = lock.then(operation);
      lock = result.then(() => undefined, () => undefined);
      return result;
    },
    async readSession() { return { revision: String(revision), value: session }; },
    async compareAndSetSession(_key, expected, value) {
      const pending = value && JSON.parse(value).value.refreshRecovery.attemptId;
      const phase = pending ? 'attempt' : 'successor';
      const stalled = value && blocked?.phase === phase ? blocked : undefined;
      if (stalled) {
        blocked = undefined;
        await stalled.wait;
        stalled.settle();
      }
      if (expected !== String(revision)) {
        f.staleWrites++;
        return false;
      }
      revision++;
      session = value;
      if (f.loseCommitReply && !pending) {
        f.loseCommitReply = false;
        throw new Error('Host acknowledgment lost.');
      }
      return true;
    },
  };
  const f = {
    vault, proofs, thumbprint, offset: 0, advertiseClient: true, staleWrites: 0, repeatChallenge: false, supported: true,
    refreshes: [] as string[], gateway: 0, keyFailure: '', loseCommitReply: false,
    committed(): NativeStoredSession | null { return session === null ? null : JSON.parse(session).value; },
    block(phase: string) {
      const gate = deferred();
      const completed = deferred();
      blocked = { phase, wait: gate.promise, settle: completed.release };
      return { release: gate.release, settled: completed.promise };
    },
    client(secureStorage = vault) {
      return harness.createClient({
        durableRefresh: true, secureStorage, networkTimeoutMs: 120, now: () => Date.now() + f.offset,
        refreshProofSigner: {
          async publicKey() {
            if (f.keyFailure) throw new NativeAuthError('Key unavailable.', f.keyFailure);
            return { crv: 'P-256', kty: 'EC', x: publicKey.x!, y: publicKey.y! };
          },
          async sign(data) {
            return new Uint8Array(await crypto.subtle.sign(
              { name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, new Uint8Array(data),
            ));
          },
        },
        async fetch(input, init) {
          const url = String(input);
          if (url.endsWith('/.well-known/openid-configuration')) return testJson({
            ...testMetadata(), zero_tenant_sessions: {
              version: 1, proof: 'refresh_token', list_endpoint: testMetadata().issuer + '/tenants',
              switch_endpoint: testMetadata().issuer + '/tenants/switch',
            }, native_refresh_proof_version: f.supported ? 2 : undefined,
            native_refresh_recovery_version: 1, native_refresh_recovery_client_ids: f.advertiseClient ? [testClientId] : undefined,
          });
          if (url.endsWith('/jwks')) return testJson({ keys: [{ ...jwk, kid: 'test-key', alg: 'ES256' }] });
          const form = new URLSearchParams(String(init?.body));
          expect(form.get('refresh_proof_version')).toBe('2');
          const proof = new Headers(init?.headers).get('DPoP')!;
          const { payload, protectedHeader } = await jwtVerify(proof, key.publicKey, { algorithms: ['ES256'], typ: 'dpop+jwt' });
          expect(protectedHeader.zero_native_proof).toBe(2);
          const token = form.get('code') ?? form.get('refresh_token') ?? form.get('token')!;
          expect(payload).toMatchObject({
            htu: url, htm: 'POST', refresh_proof_version: 2,
            refresh_token_hash: await digest(token),
          });
          expect(proofs.some(previous => previous.jti === payload.jti)).toBe(false);
          proofs.push(payload);
          if (form.has('code')) {
            const verifier = form.get('code_verifier')!;
            expect(verifier.startsWith(`zr2.${thumbprint}.`)).toBe(true);
            expect(await digest(verifier)).toBe(new URL(harness.authUrl()).searchParams.get('code_challenge')!);
            const pending = [...records.values()].map(value => JSON.parse(value).value)[0];
            expect(pending.enrollment.binding.attemptId).toBe(payload.refresh_attempt_id);
          } else if (form.has('refresh_token')) {
            expect(f.committed()?.refreshRecovery?.attemptId).toBe(payload.refresh_attempt_id as string);
          }
          if (form.has('token') || form.has('tenant_id')) expect(payload.refresh_attempt_id).toBeUndefined();
          else expect(payload.refresh_attempt_id).toBe(form.get('refresh_attempt_id')!);
          if (!payload.nonce || f.repeatChallenge) return Response.json({ error: 'use_dpop_nonce' }, {
            status: 400, headers: { 'DPoP-Nonce': nonce },
          });
          expect(payload.nonce).toBe(nonce);
          if (url.endsWith('/revoke')) return new Response(null);
          if (f.gateway) {
            return new Response(f.gateway === 200 ? '<html>' : '{"error":"invalid_grant"}', {
              status: f.gateway, headers: { 'Retry-After': '7', 'Content-Type': 'application/json' },
            });
          }
          const challenge = form.has('code') ? new URL(harness.authUrl()).searchParams.get('nonce')! : undefined;
          if (!form.has('code')) f.refreshes.push(token);
          generation++;
          return testJson({
            ...testTokenResponse(`access-${generation}`, `refresh-${generation}`,
              await signTestIdToken(issuer.privateKey, challenge)),
            refresh_token_binding: 'dpop-v1',
          });
        },
      });
    },
  };
  return f;
}

/** Hash a synthetic verifier or credential as the server does. */
async function digest(value: string): Promise<string> {
  return encodeBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(utf8(value)))));
}

/** Pause the host at a selected persistence boundary. */
function deferred() {
  let release!: () => void;
  return { promise: new Promise<void>(resolve => { release = resolve; }), release };
}
