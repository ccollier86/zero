/** Complete browser ceremonies against isolated Guardian and a synthetic GitHub transport. */
import { afterEach, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { MemoryEmailProvider } from '../email/memory-email-provider';
import { createEmailRuntime } from '../email/runtime';
import { MemoryEventStore } from '../observability';
import { ZERO_OBSERVABILITY_RUNTIME } from '../runtime/service-keys';
import { ZeroAppRuntime } from '../runtime/zero-app-runtime';
import { createReactiveDB } from '../sync/reactive-db';
import { createAuthPlugin } from './auth.plugin';
import { resolveAuthBehaviorConfig } from './auth-config';
import type { AuthBehaviorConfig } from './types';

const origin = 'https://social.example.test';
const password = 'guardian-test-password';
const email = 'person@example.test';
const github = { clientId: 'synthetic-client', clientSecret: 'synthetic-secret' };
const base = '/auth/social/github';
const login = { intent: 'login', returnTo: '/login?from=account#section' };
const link = { intent: 'link', password, returnTo: '/profile#security' };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

function fixture(auth: AuthBehaviorConfig = {}, provider?: MemoryEmailProvider) {
  const db = createReactiveDB({ mode: 'memory' });
  const runtime = new ZeroAppRuntime('test-social');
  const events = new MemoryEventStore({ maxEvents: 100 });
  runtime.set(ZERO_OBSERVABILITY_RUNTIME, { sink: events, store: events, config: { console: false } });
  cleanup.push(async () => { await runtime.dispose(); db.dispose(); });
  const app = new Elysia().use(createAuthPlugin({
    db, runtime, loginPath: '/signin', emailRuntime: createEmailRuntime(provider ? { provider, from: 'no-reply@example.test' } : false, { publicUrl: origin }),
    bootstrap: 'public', webOrigin: origin, social: { github }, ...auth,
  })).compile();
  const attempts = new Map<string, string>();
  async function request(path: string, input?: object, cookie = '', token = '', from = origin) {
    const res = await app.handle(new Request(origin + path, {
      method: input ? 'POST' : 'GET',
      headers: { origin: from, cookie, ...(input && { 'content-type': 'application/json' }),
        ...(token && { authorization: 'Bearer ' + token }) },
      body: input && JSON.stringify(input), redirect: 'manual',
    }));
    if (res.status === 303) {
      const marker = new URL(res.headers.get('location')!).searchParams.get('zero_social')!;
      attempts.set(cookie, marker.split('.')[1]!);
    }
    const text = await res.text();
    expect(text).not.toContain(github.clientSecret);
    return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : {}) as any };
  }
  async function setup() {
    const res = await request('/auth/register', { username: 'owner', password, email });
    expect(res.status).toBe(200);
    return res.body;
  }
  async function start(token = '') {
    const res = await request(base + '/start', token ? link : login, '', token);
    expect(res.status).toBe(200);
    const value = res.headers.get('set-cookie')!;
    expect(value).toContain('HttpOnly');
    expect(value).toContain('Secure');
    expect(value).toContain('SameSite=Lax');
    const cookie = value.split(';')[0]!;
    const url = new URL(res.body.url);
    const state = url.searchParams.get('state')!;
    const callback = base + '/callback?code=private-provider-code&state=' + state;
    return { cookie, callback, state };
  }
  async function authorize(token = '', address = email, id = 109) {
    const pending = await start(token);
    const original = globalThis.fetch;
    const requests: string[] = [];
    try {
      globalThis.fetch = (async request => {
        if (!(request instanceof Request)) throw new Error();
        const target = new URL(request.url);
        requests.push(target.hostname);
        if (target.hostname === 'github.com') return Response.json({ token_type: 'bearer', access_token: 'temporary' });
        if (target.hostname === 'api.github.com' && target.pathname === '/user') return Response.json({ id });
        if (target.hostname === 'api.github.com' && target.pathname === '/user/emails') {
          return Response.json([{ email: address, primary: true, verified: true }]);
        }
        throw new Error();
      }) as typeof fetch;
      const res = await request(pending.callback, undefined, pending.cookie);
      expect(res.status).toBe(303);
      expect(requests).toEqual(['github.com', 'api.github.com', 'api.github.com']);
      const attemptId = attempts.get(pending.cookie)!;
      expect(attemptId).toHaveLength(43);
      expect(res.headers.get('location')).toBe(origin + (token
        ? '/profile?zero_social=github.' + attemptId + '#security' : '/login?from=account&zero_social=github.' + attemptId + '#section'));
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      const payload = JSON.stringify(db.prepare('SELECT * FROM _auth_social_flows').all());
      for (const secret of [pending.cookie.split('=')[1]!, address, pending.state, 'private-provider-code', github.clientSecret]) {
        expect(payload).not.toContain(secret);
      }
      return pending;
    } finally { globalThis.fetch = original; }
  }
  const finish = (cookie: string, token = '') => request(base + '/finish', { attemptId: attempts.get(cookie) }, cookie, token);
  return { request, db, setup, start, authorize, finish, attempts, app };
}

test('config is opt-in, checks complete credentials, pins HTTPS and never projects secrets', async () => {
  expect(resolveAuthBehaviorConfig({ social: { google: false } })).not.toHaveProperty('social');
  expect(() => resolveAuthBehaviorConfig({ social: { github: { ...github, clientSecret: '' } } })).toThrow();
  expect(() => resolveAuthBehaviorConfig({ social: { github, gitlab: true } as any })).toThrow();
  const db = createReactiveDB({ mode: 'memory' });
  try {
    for (const webOrigin of [undefined, 'https://user:pass@evil.test', 'http://outside.test', origin + '/path']) {
      expect(() => createAuthPlugin({ db, webOrigin, social: { github } })).toThrow('app.publicUrl');
    }
  } finally { db.dispose(); }
  const f = fixture({ social: false });
  await f.setup();
  expect((await f.request('/auth/config')).body).not.toHaveProperty('socialProviders');
  expect((await f.request(base + '/start', login)).status).toBe(404);
  const enabled = fixture({ social: { github, google: github } });
  expect((await enabled.request('/auth/config')).body).not.toHaveProperty('socialProviders');
  expect((await enabled.request(base + '/start', login)).status).toBe(403);
  await enabled.setup();
  expect((await enabled.request('/auth/config')).body).toMatchObject({
    socialProviders: ['google', 'github'], socialRegistration: true,
  });
});

test('rejects foreign origins, ambiguous paths, wrong state, cookie substitution, duplicates and expiry', async () => {
  const f = fixture();
  await f.setup();
  for (const returnTo of ['//evil.test', '/%2Fevil', '/login?zero_social=github', 'https://evil.test', '/back\\slash']) {
    expect((await f.request(base + '/start', { ...login, returnTo })).status).toBe(400);
  }
  expect((await f.request(base + '/start', login, '', '', 'https://foreign.test')).status).toBe(403);
  expect((await f.request('/auth/social/google/start', login)).status).toBe(404);
  const pending = await f.start();
  const other = await f.start();
  const expired = await f.app.handle(new Request(origin + pending.callback + '&returnTo=https://external.test', {
    headers: { accept: 'text/html' },
  }));
  expect(expired.status).toBe(400);
  expect(expired.headers.get('referrer-policy')).toBe('no-referrer');
  expect(expired.headers.get('cache-control')).toContain('no-store');
  const html = await expired.text();
  expect(html).toContain('href="/signin"');
  expect(html).not.toContain('external.test');
  expect(html).not.toContain('private-provider-code');
  for (const cookie of ['', other.cookie, pending.cookie + '; ' + pending.cookie]) {
    expect((await f.request(pending.callback, undefined, cookie)).status).toBe(400);
  }
  for (const suffix of ['&code=again', '&state=again', '&error=denied']) {
    expect((await f.request(pending.callback + suffix, undefined, pending.cookie)).status).toBe(400);
  }
  const cancel = base + '/callback?error=access_denied&state=' + pending.state;
  expect((await f.request(cancel, undefined, pending.cookie)).status).toBe(303);
  expect((await f.request(cancel, undefined, pending.cookie)).status).toBe(400);
  expect((await f.finish(pending.cookie)).body.code).toBe('SOCIAL_CANCELLED');
  expect((await f.finish(pending.cookie)).body.code).toBe('SOCIAL_EXPIRED');
  f.db.prepare('UPDATE _auth_social_flows SET expires_at=0').run();
  expect((await f.request(other.callback, undefined, other.cookie)).status).toBe(400);
});

test('same email never auto-links, password and exact session are required and unlink retires pending logins', async () => {
  const f = fixture();
  const owner = await f.setup();
  const token = owner.accessToken;
  expect((await f.finish((await f.authorize()).cookie)).body.code).toBe('SOCIAL_LINK_REQUIRED');
  expect((await f.request(base + '/start', link)).status).toBe(401);
  expect((await f.request(base + '/start', { ...link, password: 'wrong' }, '', token)).status).toBe(400);
  const other = await f.authorize(token, 'other@example.test');
  expect((await f.finish(other.cookie, token)).body.code).toBe('SOCIAL_IDENTITY_CONFLICT');
  const pending = await f.authorize(token);
  const second = (await f.request('/auth/login', { username: 'owner', password })).body.accessToken;
  expect((await f.finish(pending.cookie, second)).status).toBe(400);
  expect((await f.finish(pending.cookie, token)).body).toEqual({ linked: true, provider: 'github' });
  expect((await f.request('/auth/social/links', undefined, '', token)).body.providers).toEqual(['github']);
  const verified = await f.authorize('', 'new-address@example.test');
  expect((await f.finish(verified.cookie, token)).status).toBe(400);
  const both = await Promise.all([f.finish(verified.cookie), f.finish(verified.cookie)]);
  expect(both.map(r => r.status).sort()).toEqual([200, 400]);
  const success = both.find(r => r.status === 200)!;
  expect(success.body.user.userId).toBe(owner.user.userId);
  expect(success.body.user.email).toBe(email);
  expect(success.headers.getSetCookie()).toHaveLength(2);
  const stale = await f.authorize();
  expect((await f.request(base + '/unlink', { password: 'wrong' }, '', token)).status).toBe(400);
  expect((await f.request(base + '/unlink', { password }, '', token)).body).toEqual({ unlinked: true });
  expect((await f.finish(stale.cookie)).status).toBe(400);
  const audit = f.db.prepare("SELECT action, metadata_json FROM _auth_audit_events WHERE action LIKE 'account.social-%' ORDER BY action").all();
  expect(audit).toEqual(['account.social-linked', 'account.social-unlinked'].map(action => ({
    action, metadata_json: JSON.stringify({ provider: 'github' }),
  })));
  expect((await f.request('/auth/social/links', undefined, '', second)).status).toBe(401);
  expect((await f.request('/auth/login', { username: 'owner', password })).status).toBe(200);
});

test('public enrollment binds the verified mailbox once and leaves a working local recovery password', async () => {
  const f = fixture();
  await f.setup();
  const address = 'new@example.test';
  const { cookie } = await f.authorize('', address);
  const attemptId = f.attempts.get(cookie)!;
  expect((await f.finish(cookie)).body).toEqual({ registrationRequired: true, attemptId, email: address, provider: 'github' });
  const body = { attemptId, username: 'new-person', password, email, role: 'admin', bootstrapSecret: 'unused' };
  const created = await f.request(base + '/register', body, cookie);
  expect(created.body.user).toMatchObject({ email: address, role: 'user' });
  expect(created.body.accessToken).toBeString();
  expect((await f.request(base + '/register', body, cookie)).status).toBe(400);
  expect((await f.request('/auth/login', { username: address, password })).status).toBe(200);
  expect((await f.finish((await f.authorize('', address)).cookie)).body.user.userId).toBe(created.body.user.userId);
});

test('disabled signup still honors linked existing accounts and mandatory MFA', async () => {
  for (const config of [{ registration: { mode: 'admin-only' as const } }, { social: { github, registration: false } }]) {
    const f = fixture({ ...config, mfa: { enabled: true, policy: 'required', methods: ['totp'] } });
    const owner = await f.setup();
    expect((await f.request('/auth/config')).body.socialRegistration).toBe(false);
    expect((await f.finish((await f.authorize('', 'new@example.test')).cookie)).body.code).toBe('SOCIAL_SIGNUP_DISABLED');
    f.db.prepare('INSERT INTO _auth_social_identities VALUES (?, ?, ?, ?)').run('github', '109', owner.user.userId, Date.now());
    const response = await f.finish((await f.authorize()).cookie);
    expect(response.body.mfaSetupRequired).toBe(true);
    expect(response.body.accessToken).toBeUndefined();
    expect(response.body.mfaSetupToken).toBeString();
  }
});

test('a failed verification rolls back both identities and a fresh enrollment still requires local proof', async () => {
  const mail = new MemoryEmailProvider();
  const send = mail.send.bind(mail);
  const f = fixture({ account: { requireEmailVerification: true } }, mail);
  await f.setup();
  const address = 'pending@example.test';
  async function signup() {
    const { cookie } = await f.authorize('', address);
    expect((await f.finish(cookie)).body.registrationRequired).toBe(true);
    return f.request(base + '/register', { attemptId: f.attempts.get(cookie), username: 'pending', password }, cookie);
  }
  mail.send = async () => { throw new Error('Synthetic verification delivery failure'); };
  expect((await signup()).status).toBe(502);
  expect(f.db.prepare('SELECT user_id FROM users WHERE email = ?').get(address)).toBeNull();
  expect(f.db.prepare('SELECT user_id FROM _auth_social_identities').get()).toBeNull();
  mail.send = send;
  const response = await signup();
  expect(response.body.user.emailVerificationRequired).toBe(true);
  expect(mail.messages).toHaveLength(1);
  expect(response.body.accessToken).toBeUndefined();
  expect((await f.finish((await f.authorize('', address)).cookie)).body.code).toBe('EMAIL_VERIFICATION_REQUIRED');
});

test('revoking the initiating browser session prevents connecting an identity after callback', async () => {
  const f = fixture();
  const { accessToken, refreshToken } = await f.setup();
  const approval = await f.authorize(accessToken);
  expect((await f.request('/auth/logout', { refreshToken }, '', accessToken)).status).toBe(200);
  expect((await f.finish(approval.cookie, accessToken)).status).toBe(401);
  expect(f.db.prepare('SELECT user_id FROM _auth_social_identities').get()).toBeNull();
});

test('a stale tab cannot finish or submit a signup using the next tab’s provider cookie', async () => {
  const f = fixture();
  await f.setup();
  const first = await f.authorize('', 'one@example.test', 111);
  const second = await f.authorize('', 'two@example.test', 222);
  const attemptId = f.attempts.get(first.cookie)!;
  const stale = await f.request(base + '/finish', { attemptId }, second.cookie);
  expect(stale.body.code).toBe('SOCIAL_EXPIRED');
  expect((await f.finish(first.cookie)).body.attemptId).toBe(attemptId);
  const enrollment = (await f.finish(second.cookie)).body;
  const input = { username: 'one', password, attemptId };
  expect((await f.request(base + '/register', input, second.cookie)).body.code).toBe('SOCIAL_EXPIRED');
  expect(f.db.prepare('SELECT user_id FROM _auth_social_identities').get()).toBeNull();
  const next = { ...input, username: 'two', attemptId: enrollment.attemptId };
  expect((await f.request(base + '/register', next, second.cookie)).body.user.email).toBe('two@example.test');
});
