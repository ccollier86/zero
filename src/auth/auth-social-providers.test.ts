import { describe, expect, test } from 'bun:test';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import {
  exchangeSocialCode, socialAuthorizationUrl, type SocialAuthorization, type SocialProviderId,
} from './auth-social-providers';
import type { SocialTransport } from './auth-social-providers-http';

const clientId = 'client-123';
const clientSecret = 'synthetic-secret';
const state = 'b'.repeat(32);
const nonce = 'c'.repeat(32);
// RFC 7636 Appendix B
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const code = '4/one-time-code';
const email = 'Example+test@Example.TEST';
const google = ceremony('google');
const github = ceremony('github');

function ceremony(provider: SocialProviderId): SocialAuthorization {
  return {
    credentials: { clientId, clientSecret }, provider, state, nonce, verifier,
    redirectUri: 'https://app.example.test/auth/social/' + provider + '/callback',
  };
}

async function mustFail(input: SocialAuthorization, send: SocialTransport, authCode = code) {
  let failure: Error | undefined;
  try {
    await exchangeSocialCode(input, authCode, send);
  } catch (error) {
    failure = error as Error;
  }
  expect(failure?.message).toBe('Could not verify the sign-in provider.');
  expect(failure?.cause).toBeUndefined();
}

function checkRequest(request: Request) {
  expect(request.redirect).toBe('error');
  expect(request.cache).toBe('no-store');
  expect(request.signal.aborted).toBeFalse();
  expect(request.headers.has('cookie')).toBeFalse();
  expect(request.url).not.toContain(clientSecret);
}

async function checkExchange(request: Request, input: SocialAuthorization) {
  checkRequest(request);
  expect(request.method).toBe('POST');
  expect(request.headers.has('authorization')).toBeFalse();
  expect(request.headers.get('accept')).toBe('application/json');
  expect(request.headers.get('content-type')).toStartWith('application/x-www-form-urlencoded');
  expect(Object.fromEntries(new URLSearchParams(await request.text()))).toEqual({
    client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier,
    redirect_uri: input.redirectUri, ...(input.provider === 'google' && { grant_type: 'authorization_code' }),
  });
}

describe('social authorization', () => {
  for (const input of [google, github]) {
    test(input.provider + ' uses a fixed origin, narrow scopes, state and S256 PKCE', () => {
      const url = new URL(socialAuthorizationUrl(input));
      const isGoogle = input.provider === 'google';
      expect(url.origin + url.pathname).toBe(isGoogle
        ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://github.com/login/oauth/authorize');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        response_type: 'code', client_id: clientId, redirect_uri: input.redirectUri, state,
        code_challenge_method: 'S256', code_challenge: challenge,
        ...(isGoogle ? { scope: 'openid email profile', nonce } : { scope: 'user:email' }),
      });
    });
  }

  test('rejects malformed inputs before sending any request and supports loopback development', async () => {
    let sent = 0;
    const send = async () => { sent++; return Response.json({}); };
    for (const patch of [
      { provider: 'other' as SocialProviderId }, { verifier: 'x'.repeat(42) }, { verifier: '!'.repeat(43) },
      { state: '' }, { nonce: '' }, { redirectUri: 'http://app.example.test/callback' },
      { redirectUri: 'https://foo@app.example.test/callback' }, { credentials: { clientId, clientSecret: '' } },
    ]) {
      const input = { ...google, ...patch };
      expect(() => socialAuthorizationUrl(input)).toThrow('Invalid sign-in configuration.');
      await mustFail(input, send);
    }
    for (const value of ['', 'newline\n', 'x'.repeat(8193)]) await mustFail(github, send, value);
    expect(sent).toBe(0);
    expect(socialAuthorizationUrl({ ...google, redirectUri: 'http://localhost:3030/callback' }))
      .toContain('redirect_uri=http%3A%2F%2Flocalhost%3A3030%2Fcallback');
  });

  test('rejects upstream failures, redirects and oversized or malformed responses without leaking details', async () => {
    for (const send of [
      async () => { throw new Error(clientSecret); },
      async () => Response.json({ error: clientSecret, access_token: 'token', token_type: 'bearer' }),
      async () => Response.json({ error_description: clientSecret }, { status: 400 }),
      async () => Response.redirect('https://elsewhere.example.test'),
      async () => new Response(clientSecret, { headers: { 'content-type': 'application/json' } }),
      async () => new Response('{}', { headers: { 'content-type': 'text/html' } }),
      async () => Response.json({ ...githubToken, extra: 'x'.repeat(65536) }),
      async () => Response.json(githubToken, { headers: { 'content-length': '65537' } }),
    ]) {
      let sent = 0;
      await mustFail(github, () => { sent++; return send(); });
      expect(sent).toBe(1);
    }
  });
});

const githubToken = { access_token: 'synthetic-access-token', token_type: 'bearer' };
const profile = { id: 1234567, type: 'User', login: 'mutable-name', email: 'ignored@example.test' };
const primary = { primary: true, verified: true, visibility: 'private', email };
const other = { ...primary, primary: false, email: 'other@example.test' };

describe('GitHub OAuth', () => {
  test('keeps only numeric identity and verified primary email, following only locally built page URLs', async () => {
    const calls: string[] = [];
    const identity = await exchangeSocialCode(github, code, async request => {
      calls.push(request.url);
      if (calls.length === 1) {
        await checkExchange(request, github);
        return Response.json(githubToken);
      }
      checkRequest(request);
      expect(request.method).toBe('GET');
      expect(request.headers.get('authorization')).toBe('Bearer ' + githubToken.access_token);
      expect(request.headers.get('user-agent')).toBe('Zero-Guardian');
      expect(request.headers.get('accept')).toBe('application/vnd.github+json');
      if (calls.length === 2) return Response.json(profile);
      if (calls.length === 3) return Response.json(Array(100).fill(other), {
        headers: { link: '<https://untrusted.example.test/>; rel="next"' },
      });
      return Response.json([other, primary]);
    });
    expect(calls).toEqual([
      'https://github.com/login/oauth/access_token', 'https://api.github.com/user',
      'https://api.github.com/user/emails?per_page=100&page=1',
      'https://api.github.com/user/emails?per_page=100&page=2',
    ]);
    expect(identity).toEqual({ provider: 'github', subject: '1234567', email: email.toLowerCase() });
  });

  test('fails closed on invalid tokens, IDs, types and ambiguous or unverified email data', async () => {
    const cases: unknown[][] = [
      [{}], [{ ...githubToken, token_type: 'other' }], [{ ...githubToken, access_token: 'bad\n' }],
      ...['123', -1, 1.5, 0, Number.MAX_SAFE_INTEGER + 1].map(id => [githubToken, { ...profile, id }]),
      [githubToken, { ...profile, type: 'Bot' }],
      ...[[], [other], [other, { ...primary, verified: false }], [{ ...primary, verified: 'true' }],
        [primary, primary], [{ ...primary, email: 'invalid' }], Array(101).fill(primary),
      ].map(list => [githubToken, profile, list]),
      [githubToken, profile, ...Array(3).fill(Array(100).fill(other))],
    ];
    for (const responses of cases) {
      let count = 0;
      await mustFail(github, async () => Response.json(responses[count++]));
      expect(count).toBe(responses.length);
    }
  });
});

describe('Google OIDC', () => {
  const kid = 'synthetic-rsa';
  const pair = generateKeyPair('RS256', { extractable: true });

  async function sign(patch: JWTPayload = {}, signingKey = pair) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: 'https://accounts.google.com', sub: '00123', aud: clientId, azp: clientId,
      iat: now - 30, exp: now + 300, nonce, email, email_verified: true,
      given_name: ' One ', family_name: 'Two', ...patch,
    };
    return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid }).sign((await signingKey).privateKey);
  }

  async function keys() {
    return Response.json({ keys: [{ ...await exportJWK((await pair).publicKey), kid, alg: 'RS256', use: 'sig' }] });
  }

  test('verifies a signed identity using only pinned Google keys and shares the JWKS cache', async () => {
    const calls: string[] = [];
    let token = await sign({ at_hash: 'NRTPgW5UB6Oct6HB4SQ_Fw' });
    const send: SocialTransport = async request => {
      calls.push(request.url);
      if (request.method === 'POST') {
        await checkExchange(request, google);
        return Response.json({ id_token: token, access_token: 'ignored', refresh_token: 'ignored' });
      }
      checkRequest(request);
      expect(request.headers.has('authorization')).toBeFalse();
      return keys();
    };
    expect(await exchangeSocialCode(google, code, send)).toEqual({
      provider: 'google', subject: '00123', email: email.toLowerCase(), firstName: 'One', lastName: 'Two',
    });
    token = await sign({ iss: 'accounts.google.com', azp: undefined, given_name: 'unsafe\n', family_name: null });
    expect(await exchangeSocialCode(google, code, send)).toEqual({
      provider: 'google', subject: '00123', email: email.toLowerCase(),
    });
    expect(calls).toEqual([
      'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/oauth2/v3/certs',
      'https://oauth2.googleapis.com/token',
    ]);
  });

  test('rejects mismatched access tokens, missing signing keys and redirects to other key servers', async () => {
    const id_token = await sign({ at_hash: 'NRTPgW5UB6Oct6HB4SQ_Fw' });
    const send: SocialTransport = async request => request.method === 'POST'
      ? Response.json({ id_token, access_token: 'different' }) : keys();
    await mustFail(google, send);
    for (const response of [Response.json({ keys: [] }), Response.redirect('https://untrusted.example.test')]) {
      const urls: string[] = [];
      await mustFail(google, async request => {
        urls.push(request.url);
        return request.method === 'POST' ? Response.json({ id_token, access_token: 'ignored' }) : response;
      });
      expect(urls).toEqual(['https://oauth2.googleapis.com/token', 'https://www.googleapis.com/oauth2/v3/certs']);
    }
  });

  test('rejects invalid signatures, missing or incorrect claims and unverified email', async () => {
    let token: string | undefined;
    const send: SocialTransport = async request => request.method === 'POST' ? Response.json({ id_token: token }) : keys();
    await mustFail(google, send);
    token = await sign({}, generateKeyPair('RS256'));
    await mustFail(google, send);
    token = await new SignJWT({}).setProtectedHeader({ alg: 'HS256', kid }).sign(new Uint8Array(32));
    await mustFail(google, send);
    const future = Math.floor(Date.now() / 1000) + 240;
    for (const patch of [
      { iss: 'https://accounts.google.com.example.test' }, { sub: '' }, { sub: undefined }, { sub: 'a'.repeat(256) },
      { aud: 'not-this-app' }, { aud: [clientId, 'other'] }, { azp: 'other' }, { iat: undefined },
      { exp: 1 }, { exp: undefined }, { iat: future }, { nbf: future }, { nonce: 'wrong' }, { nonce: undefined },
      { at_hash: 'missing-access-token' },
      { email: 'invalid' }, { email_verified: false }, { email_verified: 'true' }, { email_verified: undefined },
    ]) {
      token = await sign(patch);
      await mustFail(google, send);
    }
  });
});
