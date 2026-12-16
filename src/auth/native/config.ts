import { assertNativeRedirectUri } from './redirect-uri';
import { assertNativeIssuer } from './issuer';
import {
  duration,
  resolveNativeRefreshPolicy,
  resolveNativeRequestPolicy,
} from './policy-config';
import type {
  NativeAuthClientConfig,
  NativeAuthConfig,
  ResolvedNativeAuthClientConfig,
  ResolvedNativeAuthConfig,
} from './types';

const CLIENT_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const IDENTITY_SCOPES = new Set(['openid', 'profile', 'email', 'phone', 'profile:write', 'contacts:write', 'blog:read', 'blog:write', 'blog:publish', 'messaging:read', 'messaging:write', 'messaging:support']);
const NATIVE_TTL_MAX = {
  requestTTL: 3_600_000,
  codeTTL: 600_000,
  refreshTokenTTL: 31_536_000_000,
} as const;

export function defineNativeAuthConfig<T extends NativeAuthConfig>(config: T): T {
  return config;
}

export function resolveNativeAuthConfig(
  config: NativeAuthConfig = {}
): ResolvedNativeAuthConfig {
  assertRecord(config, 'config');
  assertOnlyKeys(config, [
    'enabled',
    'issuer',
    'requestTTL',
    'codeTTL',
    'refreshTokenTTL',
    'requestAdmission',
    'refreshRotation',
    'refreshRecovery',
    'clients',
  ], 'config');
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
    fail('enabled must be a boolean.');
  }
  for (const [field, value] of [
    ['issuer', config.issuer],
    ['requestTTL', config.requestTTL],
    ['codeTTL', config.codeTTL],
    ['refreshTokenTTL', config.refreshTokenTTL],
  ] as const) {
    if (value !== undefined && typeof value !== 'string') {
      fail(`${field} must be a string.`);
    }
  }
  if (config.clients !== undefined && !Array.isArray(config.clients)) {
    fail('clients must be an array.');
  }
  const clients = (config.clients ?? []).map(resolveClient);
  const ids = clients.map((client) => client.clientId);
  if (new Set(ids).size !== ids.length) fail('clientId values must be unique.');
  const recovery = config.refreshRecovery;
  if (recovery !== undefined) {
    assertRecord(recovery, 'refreshRecovery');
    assertOnlyKeys(recovery, ['encryptionKey', 'clientIds', 'authorizeFamily', 'authorizeOrphan'], 'refreshRecovery');
    if (typeof recovery.encryptionKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(recovery.encryptionKey)
      || Buffer.from(recovery.encryptionKey, 'base64url').toString('base64url') !== recovery.encryptionKey) {
      fail('refreshRecovery needs a base64url-encoded 32-byte encryption key.');
    }
    if (!Array.isArray(recovery.clientIds)
      || recovery.clientIds.some(id => typeof id !== 'string' || !ids.includes(id))) {
      fail('refreshRecovery clientIds must be registered native clients.');
    }
    if (recovery.authorizeFamily !== undefined && typeof recovery.authorizeFamily !== 'function') {
      fail('refreshRecovery authorizeFamily must be a synchronous function.');
    }
    if (recovery.authorizeOrphan !== undefined
      && (typeof recovery.authorizeOrphan !== 'function' || !recovery.authorizeFamily)) {
      fail('refreshRecovery authorizeOrphan requires synchronous authorizeFamily and authorizeOrphan callbacks.');
    }
  }
  return {
    enabled: config.enabled ?? clients.length > 0,
    issuer: config.issuer === undefined ? undefined : assertNativeIssuer(config.issuer),
    requestTTL: validateTTL(config.requestTTL ?? '15m', 'requestTTL'),
    codeTTL: validateTTL(config.codeTTL ?? '3m', 'codeTTL'),
    refreshTokenTTL: validateTTL(config.refreshTokenTTL ?? '30d', 'refreshTokenTTL'),
    requestAdmission: resolveNativeRequestPolicy(config.requestAdmission),
    refreshRotation: resolveNativeRefreshPolicy(config.refreshRotation),
    clients,
    ...(recovery ? {
      refreshRecovery: {
        encryptionKey: recovery.encryptionKey,
        clientIds: [...new Set(recovery.clientIds)],
        authorizeFamily: recovery.authorizeFamily,
        authorizeOrphan: recovery.authorizeOrphan,
      },
    } : {}),
  };
}

function resolveClient(client: NativeAuthClientConfig): ResolvedNativeAuthClientConfig {
  assertRecord(client, 'client');
  assertOnlyKeys(client, ['clientId', 'name', 'redirectUris', 'scopes', 'assistedDeviceRedirectUri'], 'client');
  if (typeof client.clientId !== 'string') fail('clientId must be a string.');
  if (typeof client.name !== 'string') fail('name must be a string.');
  if (!Array.isArray(client.redirectUris)
    || client.redirectUris.some((value) => typeof value !== 'string')) {
    fail('redirectUris must be an array of strings.');
  }
  if (client.scopes !== undefined
    && (!Array.isArray(client.scopes)
      || client.scopes.some((value) => typeof value !== 'string'))) {
    fail('scopes must be an array of strings.');
  }
  if (!CLIENT_ID.test(client.clientId)) fail('clientId is malformed.');
  if (!client.name.trim() || client.name !== client.name.trim()) fail('name is malformed.');
  const redirectUris = unique(client.redirectUris, 'redirectUris');
  if (redirectUris.length === 0) fail(`${client.clientId} needs a redirect URI.`);
  redirectUris.forEach(assertNativeRedirectUri);
  const scopes = unique(client.scopes ?? ['openid', 'profile', 'email'], 'scopes');
  if (!scopes.includes('openid')) fail(`${client.clientId} must allow openid.`);
  if (scopes.some((scope) => !IDENTITY_SCOPES.has(scope))) fail('scope is unsupported.');
  if ((scopes.includes('profile:write') || scopes.includes('contacts:write')) && !scopes.includes('profile')) {
    fail('profile:write requires profile scope.');
  }
  if (scopes.includes('blog:read') && !scopes.includes('profile')) fail('blog:read requires profile scope.');
  if (scopes.includes('blog:write') && !scopes.includes('blog:read')) fail('blog:write requires blog:read scope.');
  if (scopes.includes('blog:publish') && !scopes.includes('blog:write')) fail('blog:publish requires blog:write scope.');
  if (scopes.includes('messaging:read') && !scopes.includes('profile')) fail('messaging:read requires profile scope.');
  if (scopes.includes('messaging:write') && !scopes.includes('messaging:read')) fail('messaging:write requires messaging:read scope.');
  if (scopes.includes('messaging:support') && !scopes.includes('messaging:write')) fail('messaging:support requires messaging:write scope.');
  const assisted = client.assistedDeviceRedirectUri;
  if (assisted !== undefined && (typeof assisted !== 'string' || !redirectUris.includes(assisted)
    || scopes.some(scope => !['openid', 'email', 'profile'].includes(scope)))) {
    fail('Assisted device enrollment requires an exact registered callback and identity-only scopes.');
  }
  return { clientId: client.clientId, name: client.name, redirectUris, scopes,
    ...(assisted === undefined ? {} : { assistedDeviceRedirectUri: assisted }) };
}

function unique<T extends string>(values: readonly T[], label: string): T[] {
  if (values.some((value) => !value || value !== value.trim())) fail(`${label} is malformed.`);
  if (new Set(values).size !== values.length) fail(`${label} contains duplicates.`);
  return [...values];
}

function validateTTL(value: string, label: keyof typeof NATIVE_TTL_MAX): string {
  duration(value, label, NATIVE_TTL_MAX[label]);
  return value;
}

function fail(message: string): never {
  throw new Error(`[native-auth] ${message}`);
}

function assertRecord<T>(
  value: T,
  label: string,
): asserts value is T & Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    fail(`${label} must be an object.`);
  }
}

function assertOnlyKeys(
  value: object,
  allowed: readonly string[],
  label: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown) fail(`${label} contains unsupported field "${unknown}".`);
}
