/** Server-only Google OIDC and GitHub OAuth code adapters. Guardian owns all local authority. */
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { canonicalizeEmail, isValidEmail } from './auth-email-identity';
import { AUTH_REQUEST_LIMITS } from './auth-request-limits';
import { providerJson, type SocialTransport } from './auth-social-providers-http';

export type SocialProviderId = 'google' | 'github';

export interface SocialProviderCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface SocialIdentity {
  readonly provider: SocialProviderId;
  readonly subject: string;
  readonly email: string;
  readonly firstName?: string;
  readonly lastName?: string;
}

export interface SocialAuthorization {
  readonly provider: SocialProviderId;
  readonly credentials: SocialProviderCredentials;
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
}

const endpoints = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
  },
  github: {
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    scope: 'user:email',
  },
};
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
const sendRequest: SocialTransport = request => fetch(request);
const keySets = new WeakMap<SocialTransport, ReturnType<typeof createRemoteJWKSet>>();

function opaque(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && /^[!-~]+$/u.test(value);
}

/** Reject malformed ceremony data before putting any value on the wire. */
function validate(input: SocialAuthorization): void {
  const { provider, credentials, redirectUri, state, nonce, verifier } = input;
  const callback = new URL(redirectUri);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname);
  if ((provider !== 'google' && provider !== 'github')
    || (!opaque(credentials.clientId, 512) || !opaque(credentials.clientSecret, 1024))
    || callback.href !== redirectUri || callback.username || callback.password || /[?#]/u.test(redirectUri)
    || !(callback.protocol === 'https:' || (loopback && callback.protocol === 'http:'))
    || !opaque(state, 512) || state.length < 22 || !opaque(nonce, 512) || nonce.length < 22
    || !opaque(verifier, 128) || !/^[a-zA-Z0-9._~-]{43,128}$/u.test(verifier)) throw new Error();
}

/** The caller stores the verifier/nonce and binds state to a single browser and provider. */
export function socialAuthorizationUrl(input: SocialAuthorization): string {
  try {
    validate(input);
    const { provider, credentials, state, nonce, redirectUri, verifier } = input;
    const endpoint = endpoints[provider];
    const params = new URLSearchParams({
      response_type: 'code', client_id: credentials.clientId, redirect_uri: redirectUri,
      scope: endpoint.scope, state, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    if (provider === 'google') params.set('nonce', nonce);
    return endpoint.authorize + '?' + params;
  } catch {
    throw new Error('Invalid sign-in configuration.');
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.hasOwn(value, 'error')) {
    throw new Error();
  }
  return value as Record<string, unknown>;
}

function mailbox(address: unknown): string {
  if (!isValidEmail(address)) throw new Error();
  return canonicalizeEmail(address);
}

/** Only Google publishes the signing keys. JOSE coalesces refreshes and limits unknown-kid retries. */
function googleKeys(send: SocialTransport) {
  let keys = keySets.get(send);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(GOOGLE_JWKS), {
      [customFetch]: async (_url, { headers, signal }) =>
        Response.json(await providerJson(send, GOOGLE_JWKS, { headers, signal })),
    });
    keySets.set(send, keys);
  }
  return keys;
}

function displayName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > AUTH_REQUEST_LIMITS.displayName
    || /[\x00-\x1f\x7f]/u.test(value)) return;
  return value.trim() || undefined;
}

async function googleIdentity(
  send: SocialTransport, tokens: Record<string, unknown>, clientId: string, nonce: string,
): Promise<SocialIdentity> {
  const token = tokens.id_token;
  if (!opaque(token, AUTH_REQUEST_LIMITS.token)) throw new Error();
  const { payload, protectedHeader } = await jwtVerify(token, googleKeys(send), {
    algorithms: ['RS256'], audience: clientId,
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    requiredClaims: ['sub', 'iat', 'exp', 'nonce', 'email', 'email_verified'],
  });
  // A web-only app accepts no additional audiences or different authorized presenters.
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!opaque(protectedHeader.kid, 256) || audiences.length !== 1
    || (payload.azp !== undefined && payload.azp !== clientId)
    || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp)
    || payload.iat! > Math.floor(Date.now() / 1000) + 30 || payload.exp! <= payload.iat!
    || payload.nonce !== nonce || payload.email_verified !== true || !opaque(payload.sub, 255)) throw new Error();

  // RS256 binds the access token, when present in at_hash, to the first half of SHA-256.
  if (payload.at_hash !== undefined) {
    if (!opaque(tokens.access_token, AUTH_REQUEST_LIMITS.token)) throw new Error();
    const digest = createHash('sha256').update(tokens.access_token).digest();
    if (payload.at_hash !== digest.subarray(0, 16).toString('base64url')) throw new Error();
  }

  const firstName = displayName(payload.given_name);
  const lastName = displayName(payload.family_name);
  return Object.freeze({
    provider: 'google', subject: payload.sub, email: mailbox(payload.email),
    ...(firstName && { firstName }), ...(lastName && { lastName }),
  });
}

/** Ask for email access only. A login name and the public profile email can both change. */
async function githubIdentity(
  send: SocialTransport, tokens: Record<string, unknown>, signal: AbortSignal,
): Promise<SocialIdentity> {
  const token = tokens.access_token;
  if (!opaque(token, AUTH_REQUEST_LIMITS.token)
    || typeof tokens.token_type !== 'string' || tokens.token_type.toLowerCase() !== 'bearer') throw new Error();
  const headers = {
    'user-agent': 'Zero-Guardian', 'x-github-api-version': '2026-03-10',
    authorization: 'Bearer ' + token, accept: 'application/vnd.github+json',
  };
  const profile = record(await providerJson(send, 'https://api.github.com/user', { headers, signal }));
  if (typeof profile.id !== 'number' || !Number.isSafeInteger(profile.id) || profile.id <= 0
    || (profile.type !== undefined && profile.type !== 'User')) throw new Error();
  // Never follow an upstream pagination URL with the bearer token.
  for (let page = 1; page <= 3; page++) {
    const url = 'https://api.github.com/user/emails?per_page=100&page=' + page;
    const data = await providerJson(send, url, { headers, signal });
    if (!Array.isArray(data) || data.length > 100) throw new Error();
    const primary = data.map(record).filter(item => item.primary === true);
    if (!primary.length && data.length === 100) continue;
    if (primary.length !== 1 || primary[0].verified !== true) throw new Error();
    return Object.freeze({ provider: 'github', subject: String(profile.id), email: mailbox(primary[0].email) });
  }
  throw new Error();
}

/** Exchange exactly once after local state consumption. No raw upstream data escapes on failure. */
export async function exchangeSocialCode(
  input: SocialAuthorization, code: string, send: SocialTransport = sendRequest,
): Promise<SocialIdentity> {
  try {
    validate(input);
    if (!opaque(code, AUTH_REQUEST_LIMITS.token)) throw new Error();
    const { provider, credentials: { clientId, clientSecret }, redirectUri, verifier, nonce } = input;
    const signal = AbortSignal.timeout(10_000);
    const body = new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier,
    });
    if (provider === 'google') body.set('grant_type', 'authorization_code');
    const tokens = record(await providerJson(send, endpoints[provider].token, {
      method: 'POST', body, headers: { accept: 'application/json' }, signal,
    }));
    const identity = provider === 'google'
      ? await googleIdentity(send, tokens, clientId, nonce)
      : await githubIdentity(send, tokens, signal);
    signal.throwIfAborted();
    return identity;
  } catch {
    throw new Error('Could not verify the sign-in provider.');
  }
}
