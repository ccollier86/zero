/** Exercise the real browser SDK, Guardian routes and cookie jar on an isolated origin. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { contactFixture } from '../../auth/auth-user-contact.test-fixture';
import { resolvePageSessionAuth } from '../../auth/page-session';
import { buildBrowserFixture } from '../../test-support/build-browser-fixture';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable, type PlaywrightTestBrowserLease } from '../../test-support/playwright-test-browser';
import { ownedWorkerFixture } from '../../workers/test-support/owned-fixture';
import { getBrowserAuthStorageKeys } from './auth-browser-coordination';
import type { AuthClient } from './auth-client';

declare global {
  interface Window { __refreshClient: AuthClient }
}

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
let lease: PlaywrightTestBrowserLease | undefined;
let profile: Awaited<ReturnType<typeof ownedWorkerFixture>> | undefined;
let script: string;

beforeAll(async () => {
  if (!playwrightTestBrowserAvailable) return;
  const previous = process.env.TMPDIR;
  try {
    profile = await ownedWorkerFixture('guardian-refresh-browser');
    process.env.TMPDIR = profile.root;
    script = (await buildBrowserFixture(join(import.meta.dir, 'sdk.ts'), 'esm')).script;
    lease = await acquirePlaywrightTestBrowser();
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
}, 65_000);

afterAll(async () => {
  await lease?.releaseAndWait();
  await profile?.cleanup();
}, 30_000);

type Guardian = ReturnType<typeof contactFixture>;
type Exchange = (request: Request, guardian: Guardian) => Promise<Response>;

async function withGuardian(
  exchange: Exchange,
  run: (context: BrowserContext, origin: string, guardian: Guardian) => Promise<void>,
) {
  if (!lease) throw new Error('Chromium fixture was not started.');
  const guardian = contactFixture({ profile: {} });
  let server: ReturnType<typeof Bun.serve> | undefined;
  let context: BrowserContext | undefined;
  try {
    await guardian.getRuntime().start();
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/auth/')) return exchange(request, guardian);
      if (path === '/page') {
        const auth = await resolvePageSessionAuth(request, guardian.getRuntime().getTokenService());
        return Response.json(auth?.userId ?? null, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (path === '/sdk.js') return new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
      if (path === '/legacy') return new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } });
      if (path !== '/') return new Response(null, { status: 404 });
      return new Response(`<!doctype html><script type="module">
        import { createClient } from '/sdk.js';
        window.__refreshClient = createClient({ url: location.origin, auth: true, tables: {}, autoConnect: false }).auth;
      </script>`, { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } });
    } });
    context = await lease.browser.newContext();
    context.setDefaultTimeout(7000);
    await run(context, server.url.origin, guardian);
  } finally {
    try { await context?.close(); }
    finally {
      try { await server?.stop(true); }
      finally { await guardian.close(); }
    }
  }
}

/** Bound notification waits so assertion and setup failures also run teardown. */
async function entered(gate: Promise<void>) {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([gate, new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Guardian response gate not reached')), 7000);
    })]);
  } finally { clearTimeout(deadline); }
}

async function admittedUser(page: Page) {
  return page.evaluate(async () => (await fetch('/page')).json());
}

async function registerLegacy(page: Page) {
  return page.evaluate(async () => {
    const response = await fetch('/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'refresh-owner', email: 'owner@example.test', password: 'password123' }),
    });
    return (await response.json()).user.userId as string;
  });
}

function expectOneRotation(guardian: Guardian) {
  expect(guardian.db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM _auth_sessions) AS parents,
      (SELECT COUNT(*) FROM _refresh_tokens) AS children,
      (SELECT COUNT(*) FROM _auth_web_refresh_receipts) AS receipts,
      (SELECT COUNT(*) FROM _auth_web_refresh_receipts AS r
        JOIN _refresh_tokens AS p ON p.token_id = r.predecessor_id
        JOIN _refresh_tokens AS s ON s.token_id = r.successor_id
        JOIN _auth_sessions AS a ON a.session_id = s.session_id
        WHERE p.session_id = a.session_id AND a.status = 'active'
          AND p.revoked_at IS NOT NULL AND s.revoked_at IS NULL) AS valid
  `).get()).toEqual({ parents: 1, children: 2, receipts: 1, valid: 1 });
}

interface Rotation {
  attemptId: string;
  refreshToken: string;
  proof: string;
  successor: string;
  status: number;
  sentCookie: boolean;
  wroteCookie: boolean;
}

for (const scenario of ['truncated', 'takeover', 'replacement', 'exhausted'] as const) browserTest(
  {
    truncated: 'retry after truncated body recovers the sole committed web refresh successor',
    takeover: 'waiting peer after tab loss recovers the sole committed web refresh successor',
    replacement: 'a late successful v2 response and its page renewal cannot replace a newer account',
    exhausted: 'reload after two lost replies waits for explicit recovery of the original rotation',
  }[scenario],
  async () => {
    const captured = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const rotations: Rotation[] = [];
    const renewals: { status: number; wroteCookie: boolean }[] = [];
    let logouts = 0, legacy = 0;
    await withGuardian(async (request, guardian) => {
      const path = new URL(request.url).pathname;
      if (path === '/auth/logout') logouts++;
      if (path === '/auth/refresh') legacy++;
      if (path !== '/auth/refresh/v2') {
        const result = await guardian.app.handle(request);
        if (path === '/auth/refresh/page') {
          renewals.push({ status: result.status, wroteCookie: result.headers.has('set-cookie') });
        }
        return result;
      }
      const { refreshToken, attemptId, proof } = await request.clone().json();
      const response = await guardian.app.handle(request);
      const body = await response.clone().json();
      rotations.push({ refreshToken, attemptId, proof, successor: body.refreshToken, status: response.status,
        sentCookie: request.headers.has('cookie'), wroteCookie: response.headers.has('set-cookie') });
      if (rotations.length === 1) {
        // The real route and its transaction have completed, but Chromium
        // hasn't seen a byte. Either destroy this tab or lose the JSON body.
        captured.resolve();
        await release.promise;
      }
      const truncate = scenario === 'truncated' ? 1 : scenario === 'exhausted' ? 2 : 0;
      if (rotations.length <= truncate) return new Response('{', { status: 200, headers: { 'Content-Type': 'application/json' } });
      return response;
    }, async (context, origin, guardian) => {
      const first = await context.newPage();
      await first.goto(origin);
      const userId = await first.evaluate(async () => {
        await window.__refreshClient.register({
          username: 'refresh-recovery', email: 'refresh-recovery@example.test', password: 'password123',
        });
        return window.__refreshClient.user!.userId;
      });
      expect(await admittedUser(first)).toBe(userId);
      const { credential, lockName } = getBrowserAuthStorageKeys(origin);
      try {
        await first.reload();
        await entered(captured.promise);
        const initial = rotations[0]!;
        expect(initial.status).toBe(200);
        expectOneRotation(guardian);
        const durable = await first.evaluate(key => JSON.parse(localStorage.getItem(key)!), credential);
        expect(durable.refreshToken === null && durable.pendingRefresh?.version === 2
          && durable.pendingRefresh.attemptId === initial.attemptId
          && durable.pendingRefresh.predecessor === initial.refreshToken).toBe(true);

        if (scenario === 'replacement') {
          // Simulate a second browser client that does not participate in
          // the SDK Web Lock. Its newer cookie is already live on delivery.
          const other = await context.newPage();
          await other.goto(origin + '/legacy');
          const replacement = await registerLegacy(other);
          expect(replacement).not.toBe(userId);
          expect(await admittedUser(first)).toBe(replacement);
          release.resolve();
          await first.waitForFunction(() => !window.__refreshClient.isRestoring && !window.__refreshClient.isLoading);
          expect({ rotations: rotations.length, wroteCookie: initial.wroteCookie, logouts, legacy })
            .toEqual({ rotations: 1, wroteCookie: false, logouts: 0, legacy: 0 });
          expect(renewals).toEqual([{ status: 409, wroteCookie: false }]);
          expect(await first.evaluate(() => window.__refreshClient.user)).toBeNull();
          expect(await admittedUser(other)).toBe(replacement);
          return;
        }

        let recovering = first;
        if (scenario === 'takeover') {
          recovering = await context.newPage();
          await recovering.goto(origin);
          await recovering.waitForFunction(async name =>
            (await navigator.locks.query()).pending?.some(lock => lock.name === name), lockName);
          expect(rotations.length).toBe(1);
          await first.close();
        } else release.resolve();

        await recovering.waitForFunction(() => !window.__refreshClient.isRestoring && !window.__refreshClient.isLoading);
        if (scenario === 'exhausted') {
          expect(rotations.length).toBe(2);
          await recovering.reload();
          await recovering.waitForFunction(() => !window.__refreshClient.isRestoring && !window.__refreshClient.isLoading);
          expect(await recovering.evaluate(() => window.__refreshClient.requiresRefreshRecovery
            && window.__refreshClient.hasRecoverableSession && !window.__refreshClient.user)).toBe(true);
          expect({ attempts: rotations.length, renewals: renewals.length }).toEqual({ attempts: 2, renewals: 0 });
          expect(await recovering.evaluate(async () => (await window.__refreshClient.recoverSession()).kind))
            .toBe('authenticated');
        }
        expect(rotations.map(({ status, sentCookie, wroteCookie }) => ({ status, sentCookie, wroteCookie })))
          .toEqual(Array(scenario === 'exhausted' ? 3 : 2).fill({ status: 200, sentCookie: false, wroteCookie: false }));
        expect(new Set(rotations.map(item => item.proof)).size).toBe(rotations.length);
        expect(rotations.every(item => item.proof && item.attemptId && item.attemptId === initial.attemptId
          && item.refreshToken === initial.refreshToken && item.successor === initial.successor
          && item.successor !== initial.refreshToken)).toBe(true);
        expect(renewals).toEqual([{ status: 200, wroteCookie: true }]);
        expect({ logouts, legacy }).toEqual({ logouts: 0, legacy: 0 });
        const stored = await recovering.evaluate(key => JSON.parse(localStorage.getItem(key)!), credential);
        expect(stored.refreshToken === initial.successor && !stored.pendingRefresh && !stored.pendingPage).toBe(true);
        expect(guardian.getRuntime().getTokenService()!.resolveWebRefreshAuthContext(stored.refreshToken)?.userId).toBe(userId);
        expect(await recovering.evaluate(() => window.__refreshClient.user?.userId)).toBe(userId);
        expect(await admittedUser(recovering)).toBe(userId);
        expectOneRotation(guardian);
      } finally { release.resolve(); }
    });
  }, 30_000,
);

browserTest('late legacy refresh denial cannot erase the new SDK login in another tab', async () => {
  const captured = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let sentCookie = false, wroteCookie = false;
  await withGuardian(async (request, guardian) => {
    const response = await guardian.app.handle(request);
    if (new URL(request.url).pathname === '/auth/refresh') {
      sentCookie = request.headers.has('cookie');
      wroteCookie = response.headers.has('set-cookie');
      captured.resolve();
      await release.promise;
    }
    return response;
  }, async (context, origin, guardian) => {
    const legacy = await context.newPage(), sdk = await context.newPage();
    await legacy.goto(origin + '/legacy');
    await sdk.goto(origin);
    const owner = await registerLegacy(legacy);
    const name = guardian.getRuntime().getTokenService()!.pageSessionCookieName;
    const cookie = async () => (await context.cookies(origin)).find(item => item.name === name);
    const original = await cookie();
    expect(original?.httpOnly).toBe(true);
    const late = legacy.evaluate(async () => (await fetch('/auth/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: crypto.randomUUID() }),
    })).status);
    try {
      await entered(captured.promise);
      await sdk.evaluate(async () => { await window.__refreshClient.login('refresh-owner', 'password123'); });
      const fresh = await cookie();
      expect(fresh?.httpOnly).toBe(true);
      expect(fresh?.value !== original?.value).toBe(true);
      expect(await admittedUser(sdk)).toBe(owner);
      release.resolve();
      expect(await late).toBe(401);
      expect({ sentCookie, wroteCookie, preserved: (await cookie())?.value === fresh?.value })
        .toEqual({ sentCookie: true, wroteCookie: false, preserved: true });
      expect(await admittedUser(legacy)).toBe(owner);
    } finally {
      release.resolve();
      await Promise.allSettled([late]);
    }
  });
}, 30_000);
