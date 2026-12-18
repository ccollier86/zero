/** Deliver one previously authorized immutable representation. No helper here grants Storage access. */

import { createCipheriv, createDecipheriv, createHmac, randomBytes, sign } from 'node:crypto';
import {
  assertDeliveryPath, cloudFrontSigningKey, validateCloudDeliveryConfig, type CloudDeliveryConfig,
} from './cloud-delivery-config';

export { validateCloudDeliveryConfig, type CloudDeliveryConfig, type CloudPurgeConfig } from './cloud-delivery-config';
export { purgeCloudUrl } from './cloud-delivery-purge';

export interface CloudDeliveryGrant {
  readonly url: string;
  /** Epoch milliseconds. New requests require a fresh grant after this instant. */
  readonly expiresAt: number;
}

/** Resolve a public release key only after its publication receipt is current. */
export function publicDeliveryUrl(config: CloudDeliveryConfig, path: string): string {
  const profile = validateCloudDeliveryConfig(config);
  if (profile.type !== 'public') throw new Error('[storage] Expected a public delivery profile.');
  assertDeliveryPath(path);
  return profile.baseUrl + '/' + path;
}

/** Enforce both the previously checked authority deadline and the local grant ceiling. */
function deadline(expiresAtMs: number, ceiling: number, now: number): number {
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now) throw new Error('[storage] Invalid delivery deadline.');
  return Math.min(expiresAtMs, now + ceiling * 1000);
}

/** CloudFront substitutes three base64 characters and preserves the encoded padding. */
function cloudFrontBase64(bytes: Buffer): string {
  return bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '~').replaceAll('=', '_');
}

/** Bind an exact resource or an approved asset subtree to the distribution's trusted key group. */
function cloudFrontPolicy(config: CloudDeliveryConfig, path: string, expiresAtMs: number, subtree: boolean) {
  const profile = validateCloudDeliveryConfig(config);
  if (profile.type !== 'cloudfront') throw new Error('[storage] Expected a restricted CloudFront profile.');
  assertDeliveryPath(path);
  const now = Date.now();
  const epoch = Math.floor(deadline(expiresAtMs, profile.ttlSeconds!, now) / 1000);
  if (epoch * 1000 <= now) throw new Error('[storage] Delivery expires before issuance.');
  const url = profile.baseUrl + '/' + path;
  const policy = Buffer.from(JSON.stringify({ Statement: [{
    Resource: subtree ? url + '/*' : url, Condition: { DateLessThan: { 'AWS:EpochTime': epoch } },
  }] }));
  const fields = {
    Policy: cloudFrontBase64(policy),
    Signature: cloudFrontBase64(sign('sha256', policy, cloudFrontSigningKey(profile))),
    'Key-Pair-Id': profile.keyPairId,
    'Hash-Algorithm': 'SHA256',
  };
  return { fields, url, expiresAt: epoch * 1000 };
}

/** Sign one object. Never log the returned bearer URL or use it for live-revocation workloads. */
export function issueCloudFrontUrl(config: CloudDeliveryConfig, path: string, expiresAtMs: number): CloudDeliveryGrant {
  const { fields, url, expiresAt } = cloudFrontPolicy(config, path, expiresAtMs, false);
  // URLSearchParams re-encodes the CloudFront tilde substitution.
  const query = Object.entries(fields).map(([key, value]) => key + '=' + value).join('&');
  return { url: url + '?' + query, expiresAt };
}

/**
 * Use on the delivery hostname only, after admission of the entire versioned asset.
 * Append each returned header separately. Never pass a drive, tenant or bucket prefix.
 */
export function issueCloudFrontCookies(
  config: CloudDeliveryConfig, assetPrefix: string, expiresAtMs: number,
): { cookies: string[]; expiresAt: number } {
  const { fields, url, expiresAt } = cloudFrontPolicy(config, assetPrefix, expiresAtMs, true);
  if (!assetPrefix.includes('/')) throw new Error('[storage] Missing asset version.');
  const scope = '; Path=' + new URL(url).pathname + '/; Secure; HttpOnly; SameSite=Lax';
  const cookies = Object.entries(fields).map(([key, value]) => 'CloudFront-' + key + '=' + value + scope);
  return { cookies, expiresAt };
}

/** Domain-separate encrypted worker capabilities from service authentication. */
function ticketKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('zero.storage.edge.v1').digest();
}

/** Issue a GET/HEAD capability. Keep the caller's scoped proof out of the public URL. */
export function issueWorkerUrl(
  config: CloudDeliveryConfig, path: string, proof: string, expiresAtMs: number,
): CloudDeliveryGrant {
  const profile = validateCloudDeliveryConfig(config);
  if (profile.type !== 'worker') throw new Error('[storage] Expected a Worker profile.');
  assertDeliveryPath(path);
  if (typeof proof !== 'string' || !proof || Buffer.byteLength(proof) > 4096) throw new Error('[storage] Invalid delivery proof.');
  const issuedAt = Date.now();
  const expiresAt = deadline(expiresAtMs, profile.ttlSeconds!, issuedAt);
  const url = profile.baseUrl + '/' + path;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ticketKey(profile.secret), iv);
  cipher.setAAD(Buffer.from(url));
  const header = Buffer.alloc(16);
  header.writeDoubleBE(issuedAt, 0);
  header.writeDoubleBE(expiresAt, 8);
  const ticket = Buffer.concat([iv, cipher.update(header), cipher.update(proof, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { url: url + '?ticket=' + ticket.toString('base64url'), expiresAt };
}

/**
 * Recover a scoped proof at Zero. The endpoint must check service authentication,
 * GET/HEAD, current session, entitlement, path and object generation on every call.
 */
export function verifyWorkerTicket(
  config: CloudDeliveryConfig, url: string,
): { path: string; proof: string; expiresAt: number } | null {
  const profile = validateCloudDeliveryConfig(config);
  if (profile.type !== 'worker' || typeof url !== 'string' || url.length > 8192 || !url.startsWith(profile.baseUrl + '/')) {
    return null;
  }
  try {
    const start = url.indexOf('?ticket=');
    if (start < 0) return null;
    const path = url.slice(profile.baseUrl.length + 1, start);
    assertDeliveryPath(path);
    const raw = url.slice(start + 8);
    const data = Buffer.from(raw, 'base64url');
    if (data.length <= 44 || data.length > 4140 || data.toString('base64url') !== raw) return null;
    const decipher = createDecipheriv('aes-256-gcm', ticketKey(profile.secret), data.subarray(0, 12));
    decipher.setAAD(Buffer.from(url.slice(0, start)));
    decipher.setAuthTag(data.subarray(-16));
    const payload = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]);
    const issuedAt = payload.readDoubleBE(0);
    const expiresAt = payload.readDoubleBE(8);
    const now = Date.now();
    if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || issuedAt > now
      || expiresAt <= now || expiresAt <= issuedAt || expiresAt - issuedAt > profile.ttlSeconds! * 1000) return null;
    return { path, proof: payload.subarray(16).toString('utf8'), expiresAt };
  } catch {
    return null;
  }
}
