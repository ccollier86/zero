/** Guardian's opt-in browser providers. Keep secrets out of normalized capabilities. */
import { assertOnlyKeys, assertOptionalBoolean, assertPlainRecord } from './auth-config-validation';
import type { SocialProviderCredentials, SocialProviderId } from './auth-social-providers';

export interface AuthSocialConfig {
  /** true reads GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server. */
  readonly google?: boolean | SocialProviderCredentials;
  /** true reads GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET on the server. */
  readonly github?: boolean | SocialProviderCredentials;
  /** Defaults to the installation's ordinary public registration policy. */
  readonly registration?: boolean;
}

export interface ResolvedAuthSocialConfig {
  readonly providers: readonly SocialProviderId[];
  readonly registration: boolean;
}

export interface SocialRuntime {
  readonly origin: string;
  readonly credentials: Readonly<Partial<Record<SocialProviderId, SocialProviderCredentials>>>;
}

const providers = ['google', 'github'] as const;

/** Resolve one server credential pair, with no secret values in diagnostics. */
function resolveProvider(id: SocialProviderId, value: true | SocialProviderCredentials) {
  const name = id.toUpperCase();
  if (value !== true) {
    assertPlainRecord(value, 'social.' + id);
    assertOnlyKeys(value, ['clientId', 'clientSecret'], 'social.' + id);
  }
  const clientId = value === true ? process.env[name + '_CLIENT_ID'] : value.clientId;
  const clientSecret = value === true ? process.env[name + '_CLIENT_SECRET'] : value.clientSecret;
  if (typeof clientId !== 'string' || !/^[!-~]{1,512}$/.test(clientId)
    || typeof clientSecret !== 'string' || !/^[!-~]{1,1024}$/.test(clientSecret)) {
    throw new Error('[auth] Set ' + name + '_CLIENT_ID and ' + name + '_CLIENT_SECRET or supply social.' + id + ' credentials.');
  }
  return Object.freeze({ clientId, clientSecret });
}

/** Only explicitly enabled adapters can be discovered or mounted. */
export function resolveSocialConfig(input?: AuthSocialConfig | false): ResolvedAuthSocialConfig | undefined {
  if (input === undefined || input === false) return;
  assertPlainRecord(input, 'social');
  assertOnlyKeys(input, [...providers, 'registration'], 'social');
  assertOptionalBoolean(input.registration, 'social.registration');
  const enabled = providers.filter(id => {
    const value = input[id];
    if (value === undefined || value === false) return false;
    resolveProvider(id, value);
    return true;
  });
  if (enabled.length) return Object.freeze({
    providers: Object.freeze(enabled), registration: input.registration ?? true,
  });
}

/** Pin redirects and POST origin to the operator-supplied public web origin. */
export function requireSocialOrigin(webOrigin: string | undefined): string {
  let url: URL | undefined;
  try { url = new URL(webOrigin ?? ''); } catch { /* uniform configuration error below */ }
  if (!url || url.href !== url.origin + '/' || (url.protocol !== 'https:'
    && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('[auth] Social sign-in requires an HTTPS app.publicUrl (standalone webOrigin), or HTTP loopback for development.');
  }
  return url.origin;
}

/** Capture private credentials once for this app. Only configuration flags reach the client. */
export function createSocialRuntime(
  input: AuthSocialConfig | false | undefined,
  resolved: ResolvedAuthSocialConfig | undefined,
  webOrigin: string | undefined,
): SocialRuntime | undefined {
  if (!input || !resolved) return;
  const origin = requireSocialOrigin(webOrigin);
  const credentials: Partial<Record<SocialProviderId, SocialProviderCredentials>> = {};
  for (const id of resolved.providers) {
    const value = input[id];
    if (!value) throw new Error('[auth] Missing social provider credentials.');
    credentials[id] = resolveProvider(id, value);
  }
  return Object.freeze({ origin, credentials: Object.freeze(credentials) });
}
