import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { hashToken } from '../tokens/token-utils';
import { contactFixture } from './auth-user-contact.test-fixture';

const endpoint = 'https://accounts.example.test/auth/refresh/v2';
const fixtures: ReturnType<typeof contactFixture>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) await f.close();
});

async function setup(policy?: 'account' | 'family') {
  const f = contactFixture({ profile: {}, auth: { webOrigin: new URL(endpoint).origin, refreshReplayPolicy: policy } });
  fixtures.push(f);
  const owner = await f.register();
  const users = f.getRuntime().getStore()!;
  const tokens = f.getRuntime().getTokenService()!;
  const userId = owner.user.userId;
  const login = () => tokens.issueTokenPair(users.getUserById(userId)!);
  const send = (body: unknown) => f.request('POST', '/auth/refresh/v2', body);
  return { ...f, owner, userId, users, tokens, login, send };
}

async function operation(refreshToken: string, attemptId = crypto.randomUUID()) {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const { kty, crv, x, y } = await exportJWK(publicKey);
  return {
    attemptId,
    async sign(overrides: Record<string, unknown> = {}) {
      const proof = await new SignJWT({
        htm: 'POST', htu: endpoint, attemptId, iat: Math.floor(Date.now() / 1000),
        tokenHash: createHash('sha256').update(refreshToken).digest('base64url'),
        jti: crypto.randomUUID(), ...overrides,
      }).setProtectedHeader({ typ: 'zero-web-refresh+jwt', alg: 'ES256', jwk: { kty, crv, x, y } }).sign(privateKey);
      return { refreshToken, attemptId, proof };
    },
  };
}

test('two peers and a lost reply converge on one encrypted result, never an additional rotation', async () => {
  const f = await setup();
  const op = await operation(f.owner.refreshToken);
  const [a, b] = await Promise.all([op.sign(), op.sign()]);
  const results = await Promise.all([f.send(a), f.send(b)]);
  expect(results.map(r => r.status)).toEqual([200, 200]);
  expect(results.every(r => !r.headers.has('set-cookie'))).toBe(true);
  const pair = results[0]!.body;
  expect(typeof pair.refreshToken).toBe('string');
  expect(results[1]!.body.refreshToken === pair.refreshToken).toBe(true);
  expect((await f.send(a)).status).toBe(401);
  const retry = await f.send(await op.sign());
  expect(retry.status).toBe(200);
  expect(retry.body.accessToken === pair.accessToken && retry.body.refreshToken === pair.refreshToken).toBe(true);
  expect(f.db.prepare('SELECT COUNT(*) AS n FROM _refresh_tokens WHERE revoked_at IS NULL').get()).toEqual({ n: 1 });
  const rows = JSON.stringify(f.db.prepare('SELECT * FROM _auth_web_refresh_receipts').all());
  for (const secret of [f.owner.refreshToken, pair.refreshToken, pair.accessToken, op.attemptId, a.proof]) {
    expect(rows.includes(secret)).toBe(false);
  }
  const next = await f.tokens.rotateRefreshToken(pair.refreshToken);
  expect(Boolean(next)).toBe(true);
  expect((await f.send(await op.sign())).status).toBe(401);
  expect(Boolean(await f.tokens.resolveAuthContext(next!.accessToken))).toBe(true);
});

test('invalid context, clock or signatures cannot consume a live credential; receipt insertion is atomic', async () => {
  const f = await setup();
  const op = await operation(f.owner.refreshToken);
  for (const bad of [{ htu: 'http://localhost/auth/refresh/v2' }, { htm: 'GET' }, { tokenHash: 'wrong' },
    { iat: 1 }, { attemptId: crypto.randomUUID() }]) {
    expect((await f.send(await op.sign(bad))).status).toBe(401);
  }
  const proof = await op.sign();
  f.db.exec("CREATE TRIGGER stop_receipt BEFORE INSERT ON _auth_web_refresh_receipts BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
  await expect(f.tokens.rotateWebRefreshRequest(proof, endpoint)).rejects.toThrow();
  f.db.exec('DROP TRIGGER stop_receipt');
  expect(f.db.prepare('SELECT COUNT(*) AS n FROM _auth_web_refresh_proofs').get()).toEqual({ n: 0 });
  const accepted = await f.send(proof);
  expect(accepted.status).toBe(200);
  f.db.exec('UPDATE _auth_web_refresh_receipts SET expires_at = 1');
  expect((await f.send(await op.sign())).status).toBe(401);
  expect(await f.tokens.resolveAuthContext(accepted.body.accessToken)).toBeNull();
});

test('another key cannot recover a lost result and retires only that family, once', async () => {
  const f = await setup();
  const sibling = await f.login();
  const generation = f.users.getAuthGeneration(f.userId);
  const op = await operation(f.owner.refreshToken);
  const response = await f.send(await op.sign());
  expect(response.status).toBe(200);
  const other = await operation(f.owner.refreshToken, op.attemptId);
  for (let i = 0; i < 3; i++) expect((await f.send(await other.sign())).status).toBe(401);
  expect((await f.send(await op.sign())).status).toBe(401);
  expect(await f.tokens.resolveAuthContext(response.body.accessToken)).toBeNull();
  expect(Boolean(await f.tokens.resolveAuthContext(sibling.accessToken))).toBe(true);
  expect(f.users.getAuthGeneration(f.userId)).toBe(generation);
  expect(f.db.prepare('SELECT COUNT(*) AS n FROM _auth_web_replay_decisions').get()).toEqual({ n: 1 });
});

test('even a valid bound receipt cannot reauthorize after security invalidation', async () => {
  const f = await setup();
  const op = await operation(f.owner.refreshToken);
  expect((await f.send(await op.sign())).status).toBe(200);
  f.users.revokeAllUserTokens(f.userId);
  expect((await f.send(await op.sign())).status).toBe(401);
});

for (const mode of ['account', 'unlinked'] as const) {
  test(`${mode} replay escalates once, never knocks out later sign-ins`, async () => {
    const f = await setup(mode === 'account' ? mode : undefined);
    const before = f.users.getAuthGeneration(f.userId);
    let raw = f.owner.refreshToken;
    if (mode === 'account') {
      expect(Boolean(await f.tokens.rotateRefreshToken(raw))).toBe(true);
    } else {
      raw = crypto.randomUUID();
      const id = crypto.randomUUID();
      f.users.storeRefreshToken(id, f.userId, hashToken(raw), Date.now() + 60000);
      f.users.revokeRefreshToken(id);
    }
    expect(await f.tokens.rotateRefreshToken(raw)).toBeNull();
    expect(f.users.getAuthGeneration(f.userId)).toBe(before + 1);
    const fresh = await f.login();
    for (let i = 0; i < 4; i++) expect(await f.tokens.rotateRefreshToken(raw)).toBeNull();
    expect(f.users.getAuthGeneration(f.userId)).toBe(before + 1);
    expect(Boolean(await f.tokens.resolveAuthContext(fresh.accessToken))).toBe(true);
  });
}

test('account invalidation audits each generation even without web parents and rolls back on audit failure', async () => {
  const f = await setup();
  const before = f.users.getAuthGeneration(f.userId);
  const events = () => (f.db.prepare(`SELECT reason, metadata_json FROM _auth_audit_events
    WHERE action='session.user-scope-revoked' AND target_id=? ORDER BY rowid`).all(f.userId) as {
    reason: string; metadata_json: string;
  }[]).map(row => ({ reason: row.reason, ...JSON.parse(row.metadata_json) }));
  f.users.revokeAllUserTokens(f.userId);
  f.users.revokeAllUserTokens(f.userId);
  expect(events()).toEqual([
    { reason: 'security-state-changed', generation: before + 1, count: 1 },
    { reason: 'security-state-changed', generation: before + 2, count: 0 },
  ]);
  f.db.exec(`CREATE TRIGGER block_security_audit BEFORE INSERT ON _auth_audit_events
    BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END`);
  expect(() => f.users.revokeAllUserTokens(f.userId)).toThrow();
  expect(f.users.getAuthGeneration(f.userId)).toBe(before + 2);
  expect(events()).toHaveLength(2);
});
