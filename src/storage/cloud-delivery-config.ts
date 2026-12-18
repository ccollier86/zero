/** Server-only settings for one immutable delivery origin and its optional credentials. */

import { createPrivateKey, type KeyObject } from 'node:crypto';
import { assertKnownKeys, assertPlainObject, positiveInteger } from './storage-config-validation';

export type CloudPurgeConfig =
  | { readonly type: 'cloudflare'; readonly zoneId: string; readonly apiToken: string }
  | { readonly type: 'cloudfront'; readonly distributionId: string; readonly accessKeyId: string;
      readonly secretAccessKey: string; readonly sessionToken?: string };

export type CloudDeliveryConfig =
  | { readonly type: 'public'; readonly baseUrl: string; readonly purge?: CloudPurgeConfig }
  | { readonly type: 'worker'; readonly baseUrl: string; readonly secret: string; readonly ttlSeconds?: number }
  | { readonly type: 'cloudfront'; readonly baseUrl: string; readonly keyPairId: string;
      readonly privateKey: string; readonly ttlSeconds?: number };

const normalized = new WeakSet<object>();
const keys = new WeakMap<CloudDeliveryConfig, KeyObject>();
const field = 'storage.delivery';
const MAX_GRANT_SECONDS = 120;

/** Accept an opaque relative key only. No percent decoding, query strings, globbing or path normalization. */
export function assertDeliveryPath(path: string): void {
  if (typeof path !== 'string' || path.length > 1024 ||
    path.split('/').some(part => !/^[a-zA-Z0-9._-]+$/u.test(part) || part === '.' || part === '..')) {
    throw new Error('[storage] Invalid delivery path.');
  }
}

/** Capture a fixed public HTTPS origin and optional canonical path prefix. */
function deliveryBase(value: unknown): string {
  if (typeof value === 'string' && value.length <= 1024) {
    const match = /^https:\/\/([A-Za-z0-9.-]+)(?:\/(.*))?$/u.exec(value);
    const host = match?.[1].toLowerCase();
    if (host && host.length <= 253 && /\.[a-z]{2,}$/u.test(host)
      && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
      && !/(?:^|\.)(?:r2\.dev|r2\.cloudflarestorage\.com|amazonaws\.com|localhost)$/u.test(host)) {
      const prefix = match![2]?.replace(/\/$/u, '') ?? '';
      if (prefix) assertDeliveryPath(prefix);
      if (match![2] !== '/') return 'https://' + host + (prefix ? '/' + prefix : '');
    }
  }
  throw new Error('[storage] Expected an HTTPS CDN base URL.');
}

/** Reject missing credentials and malformed fields without including their values in errors. */
function checked(value: unknown, pattern: RegExp, max = 256): string {
  if (typeof value !== 'string' || value.length > max || !pattern.test(value)) {
    throw new Error('[storage] Invalid delivery credentials.');
  }
  return value;
}

/** Validate a narrowly scoped provider invalidation profile. */
function purgeConfig(value: unknown): CloudPurgeConfig {
  const raw = assertPlainObject(value as Record<string, unknown>, field + '.purge');
  if (raw.type === 'cloudflare') {
    assertKnownKeys(raw, new Set(['type', 'zoneId', 'apiToken']), field + '.purge');
    return Object.freeze({
      type: 'cloudflare', zoneId: checked(raw.zoneId, /^[a-f0-9]{32}$/iu),
      apiToken: checked(raw.apiToken, /^[a-zA-Z0-9._-]+$/u, 1024),
    });
  }
  if (raw.type === 'cloudfront') {
    assertKnownKeys(raw, new Set(['type', 'distributionId', 'accessKeyId', 'secretAccessKey', 'sessionToken']), field + '.purge');
    return Object.freeze({
      type: 'cloudfront', distributionId: checked(raw.distributionId, /^[A-Z0-9]+$/u),
      accessKeyId: checked(raw.accessKeyId, /^[A-Za-z0-9]+$/u),
      secretAccessKey: checked(raw.secretAccessKey, /^[!-~]+$/u),
      sessionToken: raw.sessionToken === undefined ? undefined : checked(raw.sessionToken, /^[!-~]+$/u, 8192),
    });
  }
  throw new Error('[storage] Invalid purge provider.');
}

/** Validate PEM keys at setup and retain only one parsed key per live configuration. */
function parseKey(privateKey: unknown): KeyObject {
  try {
    const key = createPrivateKey(checked(privateKey, /^-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/u, 8192));
    if ((key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails?.modulusLength === 2048)
      || (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1')) return key;
  } catch { /* Never expose a PEM or an OpenSSL error. */ }
  throw new Error('[storage] CloudFront requires an RSA 2048 or P-256 private key.');
}

/** Retrieve the parsed key only from an admitted immutable profile. */
export function cloudFrontSigningKey(profile: CloudDeliveryConfig): KeyObject {
  const key = keys.get(profile);
  if (!key) throw new Error('[storage] Missing CloudFront signing key.');
  return key;
}

/** Validate at setup. Frozen snapshots avoid mutable caller settings and repeated key parsing. */
export function validateCloudDeliveryConfig(value: unknown): CloudDeliveryConfig {
  const raw = assertPlainObject(value as Record<string, unknown>, field);
  if (normalized.has(raw)) return raw as CloudDeliveryConfig;
  const baseUrl = deliveryBase(raw.baseUrl);
  let profile: CloudDeliveryConfig;
  if (raw.type === 'public') {
    assertKnownKeys(raw, new Set(['type', 'baseUrl', 'purge']), field);
    profile = Object.freeze({ type: 'public', baseUrl, purge: raw.purge === undefined ? undefined : purgeConfig(raw.purge) });
  } else {
    const ttlSeconds = raw.ttlSeconds === undefined ? MAX_GRANT_SECONDS : positiveInteger(raw.ttlSeconds, field + '.ttlSeconds');
    if (ttlSeconds < 2 || ttlSeconds > MAX_GRANT_SECONDS) throw new Error('[storage] Delivery grants require 2 to 120 seconds.');
    if (raw.type === 'worker') {
      assertKnownKeys(raw, new Set(['type', 'baseUrl', 'ttlSeconds', 'secret']), field);
      const secret = checked(raw.secret, /^[a-zA-Z0-9._~-]{32,}$/u, 512);
      profile = Object.freeze({ type: 'worker', baseUrl, secret, ttlSeconds });
    } else if (raw.type === 'cloudfront') {
      assertKnownKeys(raw, new Set(['type', 'baseUrl', 'ttlSeconds', 'keyPairId', 'privateKey']), field);
      const keyPairId = checked(raw.keyPairId, /^[a-zA-Z0-9_-]+$/u, 128);
      const privateKey = raw.privateKey;
      const key = parseKey(privateKey);
      profile = Object.freeze({ type: 'cloudfront', baseUrl, keyPairId, privateKey: privateKey as string, ttlSeconds });
      keys.set(profile, key);
    } else throw new Error('[storage] Invalid delivery provider.');
  }
  normalized.add(profile);
  return profile;
}
