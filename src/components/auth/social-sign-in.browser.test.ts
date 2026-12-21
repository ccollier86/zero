/** Isolated Chromium exercises callback stripping, enrollment and password-protected linking. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlatformStyles } from '../../frontend/server/style-bundle';
import { getBrowserAuthStorageKeys } from '../../frontend/client/auth-browser-coordination';
import { completionUser } from '../../frontend/client/auth-user-profile-completion.test-fixtures';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable, type PlaywrightTestBrowserLease } from '../../test-support/playwright-test-browser';

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
let browser: PlaywrightTestBrowserLease | undefined, script = '', css = '';
beforeAll(async () => {
  if (!playwrightTestBrowserAvailable) return;
  const base = process.platform === 'darwin' ? '/Volumes/code-bank/tmp/scratch/zero-platform' : tmpdir();
  const root = await mkdtemp(join(base, 'zero-social-ui-'));
  try {
    const styles = await buildPlatformStyles(root, join(root, 'empty'));
    css = await Bun.file(styles.cssPath).text();
  } finally { await rm(root, { recursive: true, force: true }); }
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, 'social-sign-in.browser-fixture.tsx')],
    target: 'browser', format: 'esm', define: { 'process.env.NODE_ENV': JSON.stringify('test') } });
  if (!build.success) throw new Error('Social browser fixture did not build.');
  script = await build.outputs.find(file => file.kind === 'entry-point')!.text();
  browser = await acquirePlaywrightTestBrowser();
}, 60000);
afterAll(async () => { await browser?.releaseAndWait(); });

const attemptId = 'a'.repeat(43);
const origin = 'https://social.test';
const endpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const session = { user: completionUser(), accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' };
const registration = { mode: 'public', bootstrapRequired: false, publicRegistrationEnabled: true };
const defaults = { registration, socialRegistration: true, socialProviders: ['google', 'github'] };
const nativeContinuation = '/auth/oauth/authorize?request_id=' + 'q'.repeat(43);

async function open(path: string, options: { config?: unknown; finish?: unknown; finishStatus?: number } = {}) {
  const page = await browser!.browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  page.setDefaultTimeout(4500);
  const calls: { path: string; data: unknown; bearer: boolean }[] = [];
  const handshakes: string[] = [];
  const guestDenied = new URL(path, origin).searchParams.has('sync') ? Promise.withResolvers<void>() : undefined;
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  try {
    if (guestDenied) {
      // Hold real credential admission until the guest denial and social return have both arrived.
      await page.addInitScript(lockName => {
        void navigator.locks.request(lockName, () => new Promise<void>(resolve => {
          window.addEventListener('release-login', () => resolve(), { once: true });
        }));
      }, getBrowserAuthStorageKeys(origin).lockName);
      await page.routeWebSocket('wss://social.test/sync', socket => {
        socket.onMessage(async raw => {
          const message = JSON.parse(String(raw));
          if (message.type === 'sync.subscribe') {
            // Guardian's platform tables need a system baseline even when the app declares no tables.
            for (const plane of Object.keys(message.cursors)) {
              const snapshot = plane === 'system' ? message.snapshot : [];
              const tables = Object.fromEntries(snapshot.map((table: string) => [table, {}]));
              socket.send(JSON.stringify({ type: 'sync.snapshot', plane, seq: 0, tables,
                epoch: plane + '-epoch', scope: 'synthetic-scope' }));
            }
            return;
          }
          if (message.type !== 'sync.auth') return;
          if (!message.token) {
            handshakes.push('guest');
            await socket.close({ code: 4001, reason: 'Auth token required' });
            guestDenied.resolve();
          } else if (message.token === session.accessToken) {
            handshakes.push('signed-in');
            socket.send(JSON.stringify({ type: 'sync.auth.ready', authenticated: true }));
          }
        });
      });
    }
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      const path = url.pathname;
      if (url.origin + path === endpoint) return route.fulfill({ contentType: 'text/plain', body: 'Synthetic provider' });
      if (url.origin !== origin) return route.abort();
      if (path.startsWith('/auth/social/')) {
        calls.push({ path, data: request.postDataJSON(), bearer: request.headers().authorization === 'Bearer synthetic-access' });
        if (path.endsWith('/finish')) return route.fulfill({ json: options.finish ?? session, status: options.finishStatus ?? 200 });
        if (path.endsWith('/start')) return route.fulfill({ json: { url: endpoint + '?state=synthetic' } });
        if (path.endsWith('/links')) return route.fulfill({ json: { providers: ['github'] } });
        if (path.endsWith('/unlink')) return route.fulfill({ json: { unlinked: true } });
        if (path.endsWith('/register')) return route.fulfill({ json: session });
      }
      if (path === '/auth/config') {
        if (guestDenied) await guestDenied.promise;
        return route.fulfill({ json: options.config ?? defaults });
      }
      if (path === '/auth/authorization') return route.fulfill({ json: {
        version: 1, identity: { userId: session.user.userId, platformRole: 'user' },
        profile: { tenancy: 'single', authorization: 'advanced' },
        scope: { kind: 'application', scopeId: 'application', roles: ['reader'], permissions: [],
          allPermissions: false, revision: 'scope-1' }, revision: 'revision-1',
      } });
      if (path === '/auth/login') return route.fulfill({ json: session });
      if (path === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (path === '/styles.css') return route.fulfill({ contentType: 'text/css', body: css });
      if (request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body:
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/bundle.js"></script>' });
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto(origin + path);
    return { page, calls, failures, handshakes };
  } catch (error) { await page.close(); throw error; }
}

for (const provider of ['google', 'github']) {
  for (const cancelled of [true, false]) {
    browserTest(`guest Sync denial preserves one ${provider} return through ${cancelled ? 'cancellation' : 'sign-in'}`, async () => {
      const { page, calls, failures, handshakes } = await open('/login?sync=1&zero_social=' + provider + '.' + attemptId, {
        finishStatus: cancelled ? 400 : 200, finish: cancelled ? { code: 'SOCIAL_CANCELLED' } : session,
      });
      try {
        await page.waitForURL(origin + '/login?sync=1');
        await page.waitForFunction(async name => (await navigator.locks.query()).pending?.some(lock => lock.name === name),
          getBrowserAuthStorageKeys(origin).lockName);
        expect(calls).toEqual([]);
        await page.evaluate(() => window.dispatchEvent(new Event('release-login')));
        const expected = page.getByText(cancelled ? 'You cancelled the request. You can try again.' : 'Signed in', { exact: true });
        await expected.or(page.getByText(/We couldn’t confirm this request/)).waitFor();
        expect(calls).toEqual([{ path: '/auth/social/' + provider + '/finish', data: { attemptId }, bearer: false }]);
        expect(await expected.isVisible()).toBe(true);
        if (cancelled) expect(await page.getByRole('button', { name: 'Sign in', exact: true }).isEnabled()).toBe(true);
        else await page.locator('body[data-successes="1"]').waitFor();
        expect(await page.locator('body').getAttribute('data-successes')).toBe(cancelled ? null : '1');
        expect(handshakes).toEqual(cancelled ? ['guest'] : ['guest', 'signed-in']);
        expect(failures).toEqual([]);
      } finally { await page.close(); }
    }, 20_000);
  }
}

browserTest('native web sign-in preserves the path and posts to the same origin before navigation', async () => {
  const path = '/login?redirect=' + encodeURIComponent(nativeContinuation) + '#account';
  const { page, calls, failures } = await open(path);
  try {
    await page.getByRole('button', { name: 'Continue with GitHub' }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.getByRole('button', { name: 'Continue with Google' }).tap();
    await page.waitForURL(endpoint + '?state=synthetic');
    expect(calls).toEqual([{ path: '/auth/social/google/start', data: { intent: 'login', returnTo: path }, bearer: false }]);
    expect(failures).toEqual([]);
  } finally { await page.close(); }
}, 20000);

browserTest('StrictMode consumes an existing login exactly once, preserves local navigation and reports success', async () => {
  const { page, calls, failures } = await open('/login?next=local&zero_social=github.' + attemptId + '#account');
  try {
    await page.getByText('Signed in', { exact: true }).waitFor();
    await page.locator('body[data-successes="1"]').waitFor();
    expect(page.url()).toBe(origin + '/login?next=local#account');
    expect(calls).toEqual([{ path: '/auth/social/github/finish', data: { attemptId }, bearer: false }]);
    expect(failures).toEqual([]);
  } finally { await page.close(); }
}, 20000);

browserTest('new provider registration is explicit, works at phone width and carries only the validated native continuation', async () => {
  const path = '/register?redirect=' + encodeURIComponent(nativeContinuation);
  const { page, calls, failures } = await open(path + '&zero_social=google.' + attemptId + '#pending', {
    finish: { registrationRequired: true, attemptId, email: 'example@example.test', provider: 'google' },
  });
  try {
    const verified = page.getByLabel('Verified email');
    await verified.waitFor();
    expect(await verified.inputValue()).toBe('example@example.test');
    expect(await verified.isEditable()).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    expect(page.url()).toBe(origin + path + '#pending');
    await page.getByLabel('Username', { exact: true }).fill('example');
    await page.getByLabel('Password', { exact: true }).fill('synthetic-only');
    await page.getByLabel('Confirm password', { exact: true }).fill('wrong');
    await page.getByRole('button', { name: 'Create account', exact: true }).tap();
    await page.getByText('Passwords do not match.').waitFor();
    expect(calls).toHaveLength(1);
    await page.getByLabel('Confirm password', { exact: true }).fill('synthetic-only');
    await page.getByRole('button', { name: 'Create account', exact: true }).tap();
    await page.getByText('Signed in', { exact: true }).waitFor();
    expect(calls).toEqual([
      { path: '/auth/social/google/finish', data: { attemptId }, bearer: false },
      { path: '/auth/social/google/register', data: { attemptId, username: 'example', password: 'synthetic-only', nativeContinuation }, bearer: false },
    ]);
    expect(failures).toEqual([]);
  } finally { await page.close(); }
}, 20000);

browserTest('explicit overrides, older servers, bootstrap and sign-in-only registration do not expose automatic buttons', async () => {
  for (const [path, config] of [['/custom', defaults], ['/login', { registration }],
    ['/register', { ...defaults, socialRegistration: false }],
    ['/login', { ...defaults, registration: { ...registration, bootstrapRequired: true } }]] as const) {
    const { page, calls } = await open(path, { config });
    try {
      await page.getByRole('link', { name: path === '/register' ? 'Sign in' : 'Sign up' }).waitFor();
      expect(await page.locator('[data-zero-auth-social]').count()).toBe(0);
      expect(calls).toEqual([]);
    } finally { await page.close(); }
  }
}, 30000);

browserTest('account conflicts guide the user to explicit linking without exposing server details', async () => {
  const { page, calls } = await open('/login?zero_social=google.' + attemptId, {
    finish: { code: 'SOCIAL_LINK_REQUIRED', error: 'PRIVATE_RECEIPT' }, finishStatus: 409,
  });
  try {
    await page.getByText(/Sign in with your password first/).waitFor();
    expect(await page.locator('body').innerText()).not.toContain('PRIVATE_RECEIPT');
    expect(calls).toHaveLength(1);
    expect(page.url()).toBe(origin + '/login');
  } finally { await page.close(); }
}, 20000);

browserTest('account security connects with current password and keeps the same return route', async () => {
  const { page, calls } = await open('/profile?tab=security');
  try {
    await page.getByRole('button', { name: 'Connect Google', exact: true }).tap();
    await page.getByLabel('Current password', { exact: true }).fill('synthetic-only');
    await page.getByRole('button', { name: 'Continue with Google' }).tap();
    await page.waitForURL(endpoint + '?state=synthetic');
    expect(calls).toEqual([
      { path: '/auth/social/links', data: null, bearer: true },
      { path: '/auth/social/google/start', data: { intent: 'link', password: 'synthetic-only', returnTo: '/profile?tab=security' }, bearer: true },
    ]);
  } finally { await page.close(); }
}, 20000);

browserTest('link callback precedes the authoritative list and unlink warns before retiring the session', async () => {
  const { page, calls } = await open('/profile?zero_social=github.' + attemptId, { finish: { linked: true, provider: 'github' } });
  try {
    await page.getByText('GitHub connected.').waitFor();
    await page.getByRole('button', { name: 'Disconnect GitHub' }).tap();
    await page.getByText(/signs you out on every device/).waitFor();
    await page.getByLabel('Current password', { exact: true }).fill('synthetic-only');
    await page.getByRole('button', { name: 'Disconnect and sign out' }).tap();
    await page.getByText('Signed out', { exact: true }).waitFor();
    expect(calls).toEqual([
      { path: '/auth/social/github/finish', data: { attemptId }, bearer: true },
      { path: '/auth/social/links', data: null, bearer: true },
      { path: '/auth/social/github/unlink', data: { password: 'synthetic-only' }, bearer: true },
    ]);
    expect(page.url()).toBe(origin + '/profile');
  } finally { await page.close(); }
}, 20000);

browserTest('MFA and email requirements stay on their existing continuation screens without session success', async () => {
  const method = { methodId: 'synthetic-method', type: 'totp', label: null, status: 'active',
    isPrimary: true, createdAt: 1, verifiedAt: 1, lastUsedAt: null };
  const mfa = { user: completionUser(), mfaChallengeRequired: true,
    mfaChallenge: { method, challengeToken: 'synthetic-challenge' } };
  const email = { user: { ...completionUser(), emailVerifiedAt: null, emailVerificationRequired: true } };
  for (const [finish, name] of [[mfa, 'Two-factor verification'], [email, 'Check your email']] as const) {
    const { page, calls, failures } = await open('/login?zero_social=github.' + attemptId, { finish });
    try {
      await page.getByText(name, { exact: true }).waitFor();
      expect(await page.locator('body').getAttribute('data-successes')).toBeNull();
      expect(await page.locator('[data-zero-auth-social]').count()).toBe(0);
      expect(calls).toHaveLength(1);
      expect(failures).toEqual([]);
    } finally { await page.close(); }
  }
}, 20000);

browserTest('ambiguous callback markers are stripped without submitting a provider or disabling password sign-in', async () => {
  const { page, calls } = await open('/login?zero_social=github.' + attemptId + '&redirect=local&zero_social=google.' + attemptId + '#account');
  try {
    await page.getByRole('button', { name: 'Continue with Google' }).waitFor();
    await page.waitForURL(origin + '/login?redirect=local#account');
    expect(calls).toEqual([]);
    expect(await page.getByRole('button', { name: 'Sign in', exact: true }).isEnabled()).toBe(true);
  } finally { await page.close(); }
}, 20000);

browserTest('an existing account awaiting local email verification gets actionable guidance', async () => {
  const { page } = await open('/login?zero_social=google.' + attemptId, {
    finish: { code: 'EMAIL_VERIFICATION_REQUIRED', error: 'PRIVATE_RECEIPT' }, finishStatus: 409,
  });
  try {
    await page.getByText(/Verify your email with the link/).waitFor();
    expect(await page.locator('body').innerText()).not.toContain('PRIVATE_RECEIPT');
  } finally { await page.close(); }
}, 20000);
