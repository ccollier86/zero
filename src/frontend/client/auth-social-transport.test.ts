/** Synthetic browser SDK contracts. No provider, database or application account is used. */
import { afterEach, expect, test } from 'bun:test';
import { AuthClient, type AuthSocialProvider } from './auth-client';
import { isAuthPublicConfig } from './auth-public-config-parser';
import { completionUser, profileCompletionResult } from './auth-user-profile-completion.test-fixtures';

const originalFetch = globalThis.fetch;
let client: AuthClient;
afterEach(() => {
  client?.dispose();
  globalThis.fetch = originalFetch;
});

const session = { user: completionUser(), accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh' };
const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic';
const github = 'https://github.com/login/oauth/authorize?state=synthetic';

function mock(handle: (path: string, init: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = ((input, init) => Promise.resolve().then(() =>
    handle(new URL(String(input)).pathname, init ?? {}))) as typeof fetch;
  client = new AuthClient('https://social.test', {
    browserAuthCoordination: { storage: null, createChannel: null, addStorageListener: () => () => {} },
  });
}

const attemptId = 'a'.repeat(43);

test('public sign-in config accepts old servers and only valid, distinct provider IDs', () => {
  const registration = { mode: 'public', bootstrapRequired: false, publicRegistrationEnabled: true };
  expect(isAuthPublicConfig({ registration })).toBe(true);
  expect(isAuthPublicConfig({ registration, socialProviders: ['github', 'google'], socialRegistration: true })).toBe(true);
  for (const socialProviders of [['github', 'github'], ['foo'], { google: true }, 'google', null]) {
    expect(isAuthPublicConfig({ registration, socialProviders })).toBe(false);
  }
  expect(isAuthPublicConfig({ registration, socialRegistration: 'yes' })).toBe(false);
});

test('start preserves the local return path and rejects untrusted targets before redirect', async () => {
  let requests = 0;
  let url = google;
  const returnTo = '/login?redirect=%2Fauth%2Foauth%2Fauthorize%3Frequest_id%3Dabc#account';
  mock((path, init) => {
    requests++;
    expect(path).toBe('/auth/social/google/start');
    expect(init).toMatchObject({ method: 'POST', mode: 'same-origin', redirect: 'error' });
    expect(JSON.parse(String(init.body))).toEqual({ intent: 'login', returnTo });
    return Response.json({ url });
  });
  for (const path of ['//external.test', '/%2fexample.test', '/login?zero_social=google', 'https://other.test']) {
    await expect(client.startSocialLogin('google', path)).rejects.toThrow();
  }
  await expect(client.startSocialLogin('../logout' as AuthSocialProvider, '/login')).rejects.toThrow();
  expect(requests).toBe(0);
  expect(await client.startSocialLogin('google', returnTo)).toEqual({ url: google });
  for (url of [github, 'javascript:alert(1)', 'https://accounts.google.com.evil.test/o/oauth2/v2/auth',
    'https://someone@accounts.google.com/o/oauth2/v2/auth', 'https://accounts.google.com/logout']) {
    await expect(client.startSocialLogin('google', returnTo)).rejects.toThrow();
  }
  expect(client.user).toBeNull();
});

test('first-time verification is not a session and registration forwards only allowed fields', async () => {
  const enrollment = { attemptId, provider: 'github', registrationRequired: true, email: 'user-a@example.test' } as const;
  const params = { attemptId, username: 'user-a', password: 'synthetic-password', firstName: 'Initial',
    mfaEnrollment: true, nativeContinuation: '/auth/oauth/authorize?request_id=' + 'a'.repeat(43) };
  mock((path, init) => {
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
    if (path.endsWith('/finish')) {
      expect(init.body).toBe(JSON.stringify({ attemptId }));
      return Response.json(enrollment);
    }
    expect(path).toBe('/auth/social/github/register');
    expect(JSON.parse(String(init.body))).toEqual(params);
    return Response.json(session);
  });
  expect(await client.finishSocialLogin('github', attemptId)).toEqual(enrollment);
  expect(client.user).toBeNull();
  expect(client.isLoading).toBe(false);
  await client.registerSocial('github', Object.assign({}, params, { email: 'other@example.test', role: 'admin' }));
  expect(client.user?.userId).toBe('user-a');
});

test('a social login honors the normal profile continuation and rejects malformed enrollment', async () => {
  let result: unknown;
  mock(() => Response.json(result));
  for (result of [{ registrationRequired: true, provider: 'github', email: 'other@example.test' },
    { registrationRequired: true, provider: 'google', email: 'wrong' },
    { registrationRequired: true, provider: 'google', email: 'user@example.test', ...session },
    { linked: true, provider: 'google' }]) {
    await expect(client.finishSocialLogin('google', attemptId)).rejects.toThrow();
    expect(client.user).toBeNull();
  }
  result = profileCompletionResult();
  await client.finishSocialLogin('google', attemptId);
  expect(client.authenticationContinuation).toMatchObject({ profileCompletionRequired: true });
  expect(client.isAuthenticated).toBe(false);
});

test('link is bearer-bound and an acknowledged unlink retires this session without a second logout', async () => {
  const paths: string[] = [];
  let reject = true;
  mock((path, init) => {
    paths.push(path);
    if (path.endsWith('/auth/social/google/finish')) return Response.json(session);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer synthetic-access');
    if (path.endsWith('/links')) return Response.json({ providers: ['google'] });
    const body = JSON.parse(String(init.body));
    if (path.endsWith('/start')) {
      expect(body).toEqual({ intent: 'link', returnTo: '/profile', password: 'synthetic' });
      return Response.json({ url: github });
    }
    if (path.endsWith('/finish')) {
      expect(body).toEqual({ attemptId });
      return Response.json({ linked: true, provider: 'github' });
    }
    expect(path).toBe('/auth/social/github/unlink');
    expect(body).toEqual({ password: 'synthetic' });
    return reject ? Response.json({ code: 'INVALID_CREDENTIALS' }, { status: 403 }) : Response.json({ unlinked: true });
  });
  await client.finishSocialLogin('google', attemptId);
  await expect(client.finishSocialLogin('google', attemptId)).rejects.toThrow();
  expect(await client.listSocialLinks()).toEqual({ providers: ['google'] });
  expect(await client.startSocialLink('github', '/profile', 'synthetic')).toEqual({ url: github });
  expect(await client.finishSocialLink('github', attemptId)).toEqual({ linked: true, provider: 'github' });
  await expect(client.unlinkSocialProvider('github', 'synthetic')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  expect(client.user?.userId).toBe('user-a');
  reject = false;
  expect(await client.unlinkSocialProvider('github', 'synthetic')).toEqual({ unlinked: true });
  expect(client.isAuthenticated).toBe(false);
  expect(client.hasRecoverableSession).toBe(false);
  expect(paths).toHaveLength(6);
});

test('a superseded social exchange cannot publish a late login over the new session', async () => {
  let release!: (value: Response) => void, entered!: () => void;
  const late = new Promise<Response>(resolve => { release = resolve; });
  const pending = new Promise<void>(resolve => { entered = resolve; });
  mock(path => {
    if (path.endsWith('/finish')) { entered(); return late; }
    return Response.json({ ...session, user: completionUser('user-b') });
  });
  const old = client.finishSocialLogin('github', attemptId);
  await pending;
  const rejected = old.then(() => false, () => true);
  const replacement = client.login('user-b', 'synthetic');
  release(Response.json(session));
  expect(await rejected).toBe(true);
  await replacement;
  expect(client.user?.userId).toBe('user-b');
});

test('signed-out SDK calls cannot start or consume an account-link transaction', async () => {
  let count = 0;
  mock(() => { count++; return Response.json(session); });
  for (const action of [
    () => client.listSocialLinks(),
    () => client.startSocialLink('google', '/profile', 'synthetic'),
    () => client.finishSocialLink('google', attemptId),
    () => client.unlinkSocialProvider('google', 'synthetic'),
  ]) {
    await expect(action()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  }
  expect(count).toBe(0);
});
