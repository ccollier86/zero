/** Exercise Guardian discovery, HTTP origins and the browser redirect through managed createApp. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { createApp } from './app-factory';

const providers = {
  google: { clientId: 'test-google-client', clientSecret: 'test-google-secret' },
  github: { clientId: 'test-github-client', clientSecret: 'test-github-secret' },
};
const password = 'Synthetic-owner-password-123';
const upstreamDetail = 'private-provider-cancellation-detail';
const start = { intent: 'login', returnTo: '/signin?next=dashboard' };

/** Exercise the short environment-backed switch beside an explicit credential pair. */
async function withGoogleCredentials(run: () => Promise<void>) {
  const id = Bun.env.GOOGLE_CLIENT_ID;
  const secret = Bun.env.GOOGLE_CLIENT_SECRET;
  try {
    Bun.env.GOOGLE_CLIENT_ID = providers.google.clientId;
    Bun.env.GOOGLE_CLIENT_SECRET = providers.google.clientSecret;
    await run();
  } finally {
    if (id === undefined) delete Bun.env.GOOGLE_CLIENT_ID;
    else Bun.env.GOOGLE_CLIENT_ID = id;
    if (secret === undefined) delete Bun.env.GOOGLE_CLIENT_SECRET;
    else Bun.env.GOOGLE_CLIENT_SECRET = secret;
  }
}

function browser(origin: string) {
  return async (path: string, data?: object, cookie?: string, requestOrigin = origin) => {
    const response = await fetch(origin + path, {
      redirect: 'manual',
      headers: {
        ...(data && { Origin: requestOrigin, 'Content-Type': 'application/json' }),
        ...(cookie && { Cookie: cookie }),
      },
      ...(data && { method: 'POST', body: JSON.stringify(data) }),
    });
    const text = await response.text();
    const wire = JSON.stringify([...response.headers]) + text;
    for (const secret of [password, providers.google.clientSecret, providers.github.clientSecret, upstreamDetail]) {
      expect(wire.includes(secret)).toBe(false);
    }
    expect(response.headers.get('cache-control')).toContain('no-store');
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
  };
}

async function withManagedApp(
  enabled: boolean,
  run: (request: ReturnType<typeof browser>, origin: string) => Promise<void>,
) {
  const scratch = Bun.env.PROJECT_SCRATCH_DIR ?? tmpdir();
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, 'managed-social-'));
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    const appDir = join(root, 'app');
    await mkdir(appDir);
    const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = reservation.port;
    await reservation.stop(true);
    const origin = 'http://127.0.0.1:' + port;
    app = await createApp({
      app: { name: 'Managed social sign-in test', publicUrl: origin },
      db: { mode: 'memory' }, tables: {},
      auth: {
        bootstrap: 'public', registration: { mode: 'public' },
        accountEmails: { passwordReset: false }, social: enabled ? { google: true, github: providers.github } : false,
      },
      appDir, outDir: join(root, 'out'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
      serverResourcesDir: false, serverPluginsDir: false, serverMiddlewareDir: false,
      serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false,
      observability: false, ai: false, vector: false, pdf: false, kv: false,
      email: false, workflows: false, migrate: false,
    });
    app.listen({ hostname: '127.0.0.1', port });
    const request = browser(origin);
    const setup = await request('/auth/config');
    expect(setup.status).toBe(200);
    expect(setup.body.bootstrap.required).toBe(true);
    expect(setup.body.socialProviders).toBeUndefined();
    const attempt = await request('/auth/social/google/start', start);
    expect(attempt.status).toBe(enabled ? 403 : 404);
    expect(attempt.headers.get('set-cookie')).toBeNull();
    const registration = await request('/auth/register', {
      username: 'managed-owner', email: 'owner@example.test', password,
    });
    expect(registration.status).toBe(200);
    expect(registration.body.user.role).toBe('admin');
    expect(registration.body.accessToken).toBeString();
    await run(request, origin);
  } finally {
    try { await app?.stop(true); } finally { await rm(root, { recursive: true, force: true }); }
  }
}

test('managed sign-in advertises enabled providers after setup and consumes each browser cancellation once', () => withGoogleCredentials(async () => {
  await withManagedApp(true, async (request, origin) => {
    const config = await request('/auth/config');
    expect(config.body).toMatchObject({ socialProviders: ['google', 'github'], socialRegistration: true });
    for (const provider of ['google', 'github'] as const) {
      const base = '/auth/social/' + provider;
      expect(JSON.stringify(config.body)).not.toContain(providers[provider].clientId);
      const foreign = await request(base + '/start', start, undefined, 'https://other.example.test');
      expect(foreign.status).toBe(403);
      expect(foreign.headers.get('set-cookie')).toBeNull();
      const begin = await request(base + '/start', start);
      expect(begin.status).toBe(200);
      const setCookie = begin.headers.get('set-cookie')!;
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      const cookie = setCookie.split(';')[0]!;
      const authorize = new URL(begin.body.url);
      expect(authorize.origin).toBe(provider === 'google' ? 'https://accounts.google.com' : 'https://github.com');
      expect(authorize.searchParams.get('client_id')).toBe(providers[provider].clientId);
      expect(authorize.searchParams.get('redirect_uri')).toBe(origin + base + '/callback');
      expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorize.searchParams.has('code_verifier')).toBe(false);
      const state = authorize.searchParams.get('state')!;
      expect(state).toHaveLength(43);
      const callback = base + '/callback?' + new URLSearchParams({
        state, error: 'access_denied', error_description: upstreamDetail,
      });
      expect((await request(callback)).status).toBe(400);
      const redirect = await request(callback, undefined, cookie);
      expect(redirect.status).toBe(303);
      expect(redirect.headers.get('referrer-policy')).toBe('no-referrer');
      const location = new URL(redirect.headers.get('location')!);
      const attemptId = location.searchParams.get('zero_social')!.split('.')[1];
      expect(attemptId).toHaveLength(43);
      expect(location.href).toBe(origin + start.returnTo + '&zero_social=' + provider + '.' + attemptId);
      expect(redirect.body).toBeNull();
      expect((await request(callback, undefined, cookie)).status).toBe(400);
      const finish = await request(base + '/finish', { attemptId }, cookie);
      expect(finish.status).toBe(400);
      expect(finish.body.code).toBe('SOCIAL_CANCELLED');
      expect(finish.body.accessToken).toBeUndefined();
      expect((await request(base + '/finish', { attemptId }, cookie)).body.code).toBe('SOCIAL_EXPIRED');
    }
  });
}), 30_000);

test('disabled social sign-in leaves managed password registration and discovery unchanged', async () => {
  await withManagedApp(false, async request => {
    const config = await request('/auth/config');
    expect(config.body.bootstrap.required).toBe(false);
    expect(config.body.socialProviders).toBeUndefined();
    expect(config.body.socialRegistration).toBeUndefined();
    expect((await request('/auth/social/github/start', start)).status).toBe(404);
  });
}, 30_000);
