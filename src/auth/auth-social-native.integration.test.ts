/** Exercise the hosted browser path end to end. Only the upstream GitHub service is simulated. */
import { expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from 'jose';
import { createEmailRuntime } from '../email/runtime';
import { MemoryEventStore } from '../observability';
import { ZERO_OBSERVABILITY_RUNTIME } from '../runtime/service-keys';
import { ZeroAppRuntime } from '../runtime/zero-app-runtime';
import { createReactiveDB } from '../sync/reactive-db';
import { createAuthPlugin } from './auth.plugin';
import { derivePkceS256Challenge } from './native';

const origin = 'https://hosted.example.test';
const issuer = origin + '/auth';
const email = 'native-social@example.test';
const social = '/auth/social/github';
const github = { clientId: 'hosted-github-client', clientSecret: 'synthetic-github-secret' };
const upstreamCode = 'provider-code-once';
const upstreamAccess = 'provider-access-only';
const upstreamRefresh = 'provider-refresh-only';
const verifier = 'v'.repeat(64);
const state = 's'.repeat(43);
const nonce = 'n'.repeat(43);

const clients = [
  { name: 'Desktop', clientId: 'test.example.desktop', registered: 'http://127.0.0.1/oauth/callback',
    redirect: 'http://127.0.0.1:57291/oauth/callback', signup: false },
  { name: 'Mobile', clientId: 'test.example.mobile', registered: 'test.example.mobile:/oauth/callback',
    redirect: 'test.example.mobile:/oauth/callback', signup: false },
  { name: 'Signup', clientId: 'test.example.signup', registered: 'test.example.signup:/oauth/callback',
    redirect: 'test.example.signup:/oauth/callback', signup: true },
];

function checkNoUpstreamData(text: string) {
  for (const value of [upstreamCode, upstreamAccess, upstreamRefresh, github.clientSecret]) {
    expect(text).not.toContain(value);
  }
}

/** Scope the mock to one server callback. No browser or native request uses global fetch. */
async function githubCallback(url: URL, callback: () => Promise<Response>) {
  const original = globalThis.fetch;
  const seen: string[] = [];
  let form = new URLSearchParams();
  try {
    globalThis.fetch = (async input => {
      if (!(input instanceof Request)) throw new Error('Unexpected transport');
      seen.push(input.url);
      if (input.url === 'https://github.com/login/oauth/access_token') {
        form = new URLSearchParams(await input.text());
        return Response.json({ access_token: upstreamAccess, refresh_token: upstreamRefresh, token_type: 'bearer' });
      }
      if (input.headers.get('authorization') !== 'Bearer ' + upstreamAccess) throw new Error('Bad token');
      if (input.url === 'https://api.github.com/user') return Response.json({ id: 42001, type: 'User' });
      if (input.url === 'https://api.github.com/user/emails?per_page=100&page=1') {
        return Response.json([{ email, primary: true, verified: true, visibility: 'private' }]);
      }
      throw new Error('Unexpected GitHub request');
    }) as typeof fetch;
    const response = await callback();
    expect(seen).toHaveLength(3);
    const proof = form.get('code_verifier')!;
    expect(proof).not.toBe(verifier);
    expect(await derivePkceS256Challenge(proof)).toBe(url.searchParams.get('code_challenge')!);
    expect(form.get('redirect_uri')).toBe(origin + social + '/callback');
    expect(form.get('code')).toBe(upstreamCode);
    return response;
  } finally {
    globalThis.fetch = original;
  }
}

for (const { name, clientId, registered, redirect, signup } of clients) {
  test(name + ' hosted GitHub sign-in retains Zero consent, native PKCE, nonce and state', async () => {
    const db = createReactiveDB({ mode: 'memory' });
    const runtime = new ZeroAppRuntime('hosted-social-' + name);
    try {
      const events = new MemoryEventStore({ maxEvents: 100 });
      runtime.set(ZERO_OBSERVABILITY_RUNTIME, { sink: events, store: events, config: { console: false } });
      const app = new Elysia().use(createAuthPlugin({
        db, runtime, bootstrap: 'public', webOrigin: origin, social: { github, registration: signup },
        emailRuntime: createEmailRuntime(false, { publicUrl: origin }),
        nativeIssuer: issuer, nativeAudience: origin,
        nativeApps: { clients: [{ clientId, name, redirectUris: [registered], scopes: ['openid', 'email'] }] },
      })).compile();
      const request = async (path: string, data?: object, cookie?: string) => {
        const body = data instanceof URLSearchParams ? data : JSON.stringify(data);
        const response = await app.handle(new Request(origin + path, {
          ...(body && { method: 'POST', body }), redirect: 'manual',
          headers: {
            ...(cookie && { cookie }),
            ...(body && { Origin: origin, 'Content-Type': data instanceof URLSearchParams
              ? 'application/x-www-form-urlencoded' : 'application/json' }),
          },
        }));
        checkNoUpstreamData(JSON.stringify([...response.headers]) + await response.clone().text());
        return response;
      };
      const registration = await request('/auth/register', { username: 'native-owner',
        email: signup ? 'owner@example.test' : email, password: 'password123' });
      expect(registration.status).toBe(200);
      const { user } = await registration.json() as { user: { userId: string } };
      if (!signup) db.prepare('INSERT INTO _auth_social_identities(provider, subject, user_id, created_at) VALUES (?, ?, ?, ?)')
        .run('github', '42001', user.userId, Date.now());

      // Begin without the registration cookie, exactly as a fresh external browser would.
      const challenge = await derivePkceS256Challenge(verifier);
      const authorize = (requestState: string) => request('/auth/oauth/authorize?' + new URLSearchParams({
        client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: 'openid email',
        state: requestState, nonce, code_challenge: challenge, code_challenge_method: 'S256',
        ...(signup && { prompt: 'create' }),
      }));
      const start = await authorize(state);
      expect(start.status).toBe(302);
      const returnTo = start.headers.get('location')!;
      const screen = signup ? '/register' : '/login';
      expect(returnTo).toStartWith(screen + '?');
      const continuation = new URL(returnTo, origin).searchParams.get('redirect')!;
      expect(continuation).toStartWith('/auth/oauth/authorize?request_id=');

      const launched = await request(social + '/start', { intent: 'login', returnTo });
      expect(launched.status).toBe(200);
      const upstream = new URL((await launched.json() as { url: string }).url);
      expect(upstream.origin + upstream.pathname).toBe('https://github.com/login/oauth/authorize');
      expect(upstream.searchParams.get('redirect_uri')).toBe(origin + social + '/callback');
      expect(upstream.searchParams.get('client_id')).toBe(github.clientId);
      expect(upstream.searchParams.get('code_challenge')).not.toBe(challenge);
      const socialState = upstream.searchParams.get('state')!;
      expect(socialState).not.toBe(state);
      const cookie = launched.headers.getSetCookie().find(v => v.startsWith('__Host-zero_social_'))!.split(';')[0];
      const callback = await githubCallback(upstream, () => request(
        social + '/callback?' + new URLSearchParams({ code: upstreamCode, state: socialState }), undefined, cookie,
      ));
      expect(callback.status).toBe(303);
      const resumed = new URL(callback.headers.get('location')!, origin);
      expect(resumed.origin + resumed.pathname).toBe(origin + screen);
      const [provider, attemptId] = resumed.searchParams.get('zero_social')!.split('.');
      expect(provider).toBe('github');
      expect(attemptId).toHaveLength(43);
      expect(resumed.searchParams.get('redirect')).toBe(continuation);
      let signedIn = await request(social + '/finish', { attemptId }, cookie);
      expect(signedIn.status).toBe(200);
      if (signup) {
        expect(await signedIn.json()).toEqual({ registrationRequired: true, attemptId, provider: 'github', email });
        const enroll = (nativeContinuation: string) => request(social + '/register', {
          attemptId, username: 'native-signup', password: 'password123', nativeContinuation,
        }, cookie);
        const second = await authorize('w'.repeat(43));
        const alternate = new URL(second.headers.get('location')!, origin).searchParams.get('redirect')!;
        expect(alternate).toStartWith('/auth/oauth/authorize?request_id=');
        expect(alternate).not.toBe(continuation);
        const wrong = await enroll(alternate);
        expect(wrong.status).toBe(400);
        expect(await wrong.json()).toMatchObject({ code: 'NATIVE_CONTINUATION_INVALID' });
        signedIn = await enroll(continuation);
        expect(signedIn.status).toBe(200);
      }
      const signedUser = (await signedIn.json() as { user: { userId: string } }).user;
      if (signup) expect(signedUser.userId).not.toBe(user.userId);
      else expect(signedUser.userId).toBe(user.userId);
      expect(db.prepare('SELECT user_id FROM _auth_social_identities WHERE provider=? AND subject=?')
        .get('github', '42001')).toEqual({ user_id: signedUser.userId });
      const pageCookie = signedIn.headers.getSetCookie().filter(v => !v.includes('Max-Age=0'))
        .map(v => v.split(';')[0]).join('; ');
      expect(pageCookie).toBeTruthy();

      const consent = await request(continuation, undefined, pageCookie);
      expect(consent.status).toBe(200);
      const html = await consent.text();
      expect(html).toContain('Continue to ' + name);
      expect(html).toContain(email);
      const requestId = html.match(/name="request_id" value="([^"]+)"/)?.[1]!;
      expect(requestId).toBe(new URL(continuation, origin).searchParams.get('request_id')!);
      const approved = await request('/auth/oauth/authorize', new URLSearchParams({
        request_id: requestId, decision: 'approve',
      }), pageCookie);
      expect(approved.status).toBe(302);
      const result = new URL(approved.headers.get('location')!);
      expect(result.href.split('?')[0]).toBe(redirect);
      const code = result.searchParams.get('code')!;
      expect(code).toBeTruthy();
      expect(Object.fromEntries(result.searchParams)).toEqual({ code, state, iss: issuer });

      const exchange = (proof: string) => request('/auth/oauth/token', new URLSearchParams({
        grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirect, code_verifier: proof, code,
      }));
      expect((await exchange('z'.repeat(64))).status).toBe(400);
      const response = await exchange(verifier);
      expect(response.status).toBe(200);
      const tokens = await response.json() as Record<string, string>;
      const jwks = await (await request('/auth/jwks')).json() as JSONWebKeySet;
      const verified = await jwtVerify(tokens.id_token, createLocalJWKSet(jwks), { issuer, audience: clientId });
      expect(verified.payload).toMatchObject({ nonce, sub: signedUser.userId, email });
      checkNoUpstreamData(JSON.stringify([verified.payload, decodeJwt(tokens.access_token)]));
      expect((await exchange(verifier)).status).toBe(400);
    } finally {
      await runtime.dispose();
      db.dispose();
    }
  });
}
