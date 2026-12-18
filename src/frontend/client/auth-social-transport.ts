/** Browser redirects and account settings for Guardian social sign-in. */
import { normalizeAbsoluteLocalPath } from '../../auth/local-path';
import { parseAuthCompletionResult, parseAuthRegistrationResult } from './auth-completion-parser';
import { createAuthClientError } from './auth-errors';
import {
  isAuthSocialProvider,
  isAuthSocialProviderList,
  type AuthSocialProvider,
  type AuthSocialRegistrationParams,
  type AuthSocialRegistrationRequired,
} from './auth-types';

type SocialRequest = (url: string, init?: RequestInit) => Promise<Response>;

const authorizationEndpoints = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  github: 'https://github.com/login/oauth/authorize',
};

/** The flow cookies are first-party. Do not send a password or proof to a different site. */
function assertSocialOrigin(baseUrl: string) {
  if (typeof location !== 'undefined' && new URL(baseUrl, location.href).origin !== location.origin) {
    throw new Error('Social sign-in requires the same origin as the app.');
  }
}

function socialPath(provider: AuthSocialProvider) {
  if (!isAuthSocialProvider(provider)) throw new TypeError('Unsupported sign-in provider');
  return `/auth/social/${provider}` as const;
}

function invalid() {
  return new Error('Invalid social sign-in response');
}

function parseSocialEnrollment(value: unknown, provider: AuthSocialProvider, attemptId: string): AuthSocialRegistrationRequired | null {
  if (!value || typeof value !== 'object' || !('registrationRequired' in value)) return null;
  if (value.registrationRequired !== true || Object.keys(value).length !== 4
    || !('attemptId' in value) || value.attemptId !== attemptId
    || !('provider' in value) || value.provider !== provider
    || !('email' in value) || typeof value.email !== 'string' || value.email.length > 254
    || !/^[^@\s]+@[^@\s]+$/.test(value.email)) throw invalid();
  return Object.freeze({ registrationRequired: true, provider, attemptId, email: value.email });
}

export class AuthSocialTransport {
  constructor(private readonly baseUrl: string, private readonly authenticatedFetch: SocialRequest) {}

  async start(provider: AuthSocialProvider, returnTo: string, signal: AbortSignal,
    action: { intent: 'login' } | { intent: 'link'; password: string }) {
    const path = normalizeAbsoluteLocalPath(returnTo);
    if (!path || path.startsWith('/auth/social/') || new URL(path, 'https://zero.invalid').searchParams.has('zero_social')) {
      throw new TypeError('Invalid social sign-in return path');
    }
    const data = await this.request(`${socialPath(provider)}/start`, signal,
      { ...action, returnTo: path }, action.intent === 'link');
    if (typeof data.url !== 'string' || Object.keys(data).length !== 1) throw invalid();
    const url = new URL(data.url);
    if (url.username || url.password || url.hash || url.origin + url.pathname !== authorizationEndpoints[provider]) {
      throw invalid();
    }
    return { url: url.href };
  }

  async finish(provider: AuthSocialProvider, attemptId: string, signal: AbortSignal) {
    const data = await this.request(`${socialPath(provider)}/finish`, signal, { attemptId }, false);
    return parseSocialEnrollment(data, provider, attemptId) ?? parseAuthCompletionResult(data);
  }

  async register(provider: AuthSocialProvider, params: AuthSocialRegistrationParams, signal: AbortSignal) {
    // The transaction supplies the verified email. Never copy extra caller fields.
    const { attemptId, username, password, firstName, lastName, mfaEnrollment, nativeContinuation } = params;
    const data = await this.request(`${socialPath(provider)}/register`, signal,
      { attemptId, username, password, firstName, lastName, mfaEnrollment, nativeContinuation }, false);
    return parseAuthRegistrationResult(data);
  }

  async list(signal: AbortSignal) {
    const data = await this.request('/auth/social/links', signal);
    if (!isAuthSocialProviderList(data.providers) || Object.keys(data).length !== 1) throw invalid();
    return { providers: Object.freeze([...data.providers]) };
  }

  async finishLink(provider: AuthSocialProvider, attemptId: string, signal: AbortSignal) {
    const data = await this.request(`${socialPath(provider)}/finish`, signal, { attemptId });
    if (data.linked !== true || data.provider !== provider || Object.keys(data).length !== 2) throw invalid();
    return { linked: true, provider } as const;
  }

  async unlink(provider: AuthSocialProvider, password: string, signal: AbortSignal) {
    const data = await this.request(`${socialPath(provider)}/unlink`, signal, { password });
    if (data.unlinked !== true || Object.keys(data).length !== 1) throw invalid();
    return { unlinked: true } as const;
  }

  private async request(path: string, signal: AbortSignal, body?: unknown, authenticated = true) {
    assertSocialOrigin(this.baseUrl);
    const request = authenticated ? this.authenticatedFetch : fetch;
    const response = await request(this.baseUrl + path, {
      signal, mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body) }),
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) throw createAuthClientError(response, data, 'Social sign-in failed');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid();
    return data as Record<string, unknown>;
  }
}
