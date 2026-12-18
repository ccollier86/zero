/** Real Chromium, SDK and local Guardian. Intercept both halves of the Google service. */
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { Elysia } from 'elysia';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createEmailRuntime } from '../email/runtime';
import { MemoryEventStore } from '../observability';
import { ZERO_OBSERVABILITY_RUNTIME } from '../runtime/service-keys';
import { ZeroAppRuntime } from '../runtime/zero-app-runtime';
import { createReactiveDB } from '../sync/reactive-db';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable } from '../test-support/playwright-test-browser';
import { createAuthPlugin } from './auth.plugin';
import type { AuthRuntime } from './auth-runtime';
import { derivePkceS256Challenge } from './native';
import { resolvePageSessionAuth } from './page-session';

const google = { clientId: 'synthetic-web-client', clientSecret: 'synthetic-google-secret' };
const email = 'synthetic@example.test';
const password = 'synthetic-only';
const endpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const browserTest = playwrightTestBrowserAvailable ? test : test.skip;

browserTest('Google connects through Account security and signs in a fresh Chromium session via Guardian', async () => {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, '../components/auth/social-sign-in.browser-fixture.tsx')],
    target: 'browser', format: 'esm', define: { 'process.env.NODE_ENV': JSON.stringify('test') },
  });
  if (!build.success) throw new Error('Social browser fixture did not build');
  const script = await build.outputs.find(asset => asset.kind === 'entry-point')!.text();
  const key = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...await exportJWK(key.publicKey), kid: 'synthetic-rsa', alg: 'RS256', use: 'sig' };
  const db = createReactiveDB({ mode: 'memory' });
  const runtime = new ZeroAppRuntime('google-browser');
  const events = new MemoryEventStore({ maxEvents: 100 });
  runtime.set(ZERO_OBSERVABILITY_RUNTIME, { sink: events, store: events, config: { console: false } });
  let guardian!: AuthRuntime;
  let handle!: (request: Request) => Promise<Response>;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/login' || path === '/profile') return new Response(
      '<!doctype html><div id="root"></div><script type="module" src="/bundle.js"></script>',
      { headers: { 'content-type': 'text/html' } });
    if (path === '/bundle.js') return new Response(script, { headers: { 'content-type': 'text/javascript' } });
    if (path === '/who') return Response.json((await resolvePageSessionAuth(request, guardian.getTokenService()))?.userId);
    return handle(request);
  } });
  const origin = 'http://127.0.0.1:' + server.port;
  const callback = origin + '/auth/social/google/callback';
  const codes = new Map<string, URLSearchParams>();
  const original = globalThis.fetch;
  let exchanges = 0;
  let browser: Awaited<ReturnType<typeof acquirePlaywrightTestBrowser>> | undefined;
  try {
    const app = new Elysia().use(createAuthPlugin({
      db, runtime, bootstrap: 'public', webOrigin: origin, social: { google },
      emailRuntime: createEmailRuntime(false, { publicUrl: origin }),
      onRuntimeCreated: value => { guardian = value; },
    })).compile();
    handle = request => app.handle(request);
    const registered = await handle(new Request(origin + '/auth/register', {
      method: 'POST', headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ username: 'synthetic', password, email }),
    }));
    expect(registered.status).toBe(200);
    const { user } = await registered.json() as { user: { userId: string } };
    browser = await acquirePlaywrightTestBrowser();
    globalThis.fetch = (async input => {
      if (!(input instanceof Request)) throw new Error('Unexpected provider transport');
      if (input.url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
      if (input.url !== 'https://oauth2.googleapis.com/token') throw new Error('Unexpected provider endpoint');
      const form = new URLSearchParams(await input.text());
      const code = form.get('code')!;
      const pending = codes.get(code);
      if (!pending || !codes.delete(code) || form.get('client_secret') !== google.clientSecret
        || form.get('client_id') !== google.clientId || form.get('redirect_uri') !== callback
        || await derivePkceS256Challenge(form.get('code_verifier')!) !== pending.get('code_challenge')) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      exchanges++;
      const id_token = await new SignJWT({ email, email_verified: true, nonce: pending.get('nonce') })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer('https://accounts.google.com')
        .setSubject('101202303').setAudience(google.clientId).setIssuedAt().setExpirationTime('5m').sign(key.privateKey);
      return Response.json({ id_token, access_token: 'unused-upstream' });
    }) as typeof fetch;

    for (const linking of [true, false]) {
      const context = await browser.browser.newContext({ serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(6_000);
        await context.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin === origin) return route.continue();
          if (url.origin + url.pathname !== endpoint || url.searchParams.get('redirect_uri') !== callback
            || url.searchParams.get('client_id') !== google.clientId) return route.abort();
          const code = crypto.randomUUID();
          codes.set(code, url.searchParams);
          const query = new URLSearchParams({ state: url.searchParams.get('state')!, code });
          return route.fulfill({ contentType: 'text/html', body: '<a href="' + callback + '?' + query + '">Approve</a>' });
        });
        const path = linking ? '/profile?restore=1' : '/login?source=test#return';
        await page.goto(origin + path);
        if (linking) {
          await page.getByRole('button', { name: 'Connect Google', exact: true }).click();
          await page.getByLabel('Current password', { exact: true }).fill(password);
        }
        await page.getByRole('button', { name: 'Continue with Google' }).click();
        await page.getByRole('link', { name: 'Approve' }).waitFor();
        const socialCookie = (await context.cookies(origin)).find(cookie => cookie.name.startsWith('zero_social_'));
        expect(socialCookie).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
        await page.getByRole('link', { name: 'Approve' }).click();
        await page.getByText(linking ? 'Google connected.' : 'Signed in', { exact: true }).waitFor();
        expect(page.url()).toBe(origin + path);
        expect(await page.evaluate(async () => (await fetch('/who')).json())).toBe(user.userId);
        expect((await context.cookies(origin)).some(cookie => cookie.name.startsWith('zero_social_'))).toBe(false);
      } finally { await context.close(); }
    }
    expect(exchanges).toBe(2);
    expect(codes.size).toBe(0);
  } finally {
    globalThis.fetch = original;
    await server.stop(true);
    await runtime.dispose();
    db.dispose();
    await browser?.releaseAndWait();
  }
}, 60_000);
