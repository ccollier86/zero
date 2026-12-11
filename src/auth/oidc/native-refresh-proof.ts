/** Proof of possession for installation-bound refresh credentials. */
import { createHash } from 'node:crypto';
import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import { NativeTokenError } from './native-token-error';

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const PROOF_AGE_SECONDS = 60;
const FUTURE_SKEW_SECONDS = 5;

export interface NativeRefreshProof {
  thumbprint: string;
  replayHash: string;
  expiresAt: number;
  attemptHash: string | null;
  tokenDigest: string;
}

export function invalidRefreshProof(): never {
  throw new NativeTokenError('invalid_dpop_proof', 'Refresh credential proof was rejected.');
}

export async function readRefreshProof(
  request: Request,
  issuer: string,
  path: '/oauth/token' | '/oauth/revoke' | '/oauth/tenants' | '/oauth/tenants/switch',
  rawToken: string,
  attempt?: string,
  tenantId?: string,
): Promise<NativeRefreshProof | undefined> {
  const serialized = request.headers.get('DPoP');
  if (serialized === null && attempt === undefined) return undefined;
  if (!issuer.startsWith('https://') || !serialized || serialized.length > 2_048
    || (path === '/oauth/token' && (attempt === undefined || !validRandomId(attempt)))) {
    invalidRefreshProof();
  }
  try {
    const header = decodeProtectedHeader(serialized);
    const jwk = header.jwk;
    if (header.typ !== 'dpop+jwt' || header.alg !== 'ES256' || !jwk
      || Object.keys(header).some(key => !['typ', 'alg', 'jwk'].includes(key))
      || Object.keys(jwk).some(key => !['kty', 'crv', 'x', 'y'].includes(key))
      || jwk.kty !== 'EC' || jwk.crv !== 'P-256'
      || !coordinate(jwk.x) || !coordinate(jwk.y)) invalidRefreshProof();
    const key = await importJWK(jwk, 'ES256');
    const { payload } = await jwtVerify(serialized, key, {
      algorithms: ['ES256'],
      typ: 'dpop+jwt',
      requiredClaims: ['iat', 'jti'],
    });
    const tokenDigest = digest(rawToken);
    const issued = payload.iat;
    const now = Math.floor(Date.now() / 1000);
    if (request.method !== 'POST'
      || payload.htm !== 'POST' || payload.htu !== issuer + path
      || payload.refresh_token_hash !== tokenDigest
      || payload.refresh_attempt_id !== attempt || payload.tenant_id !== tenantId
      || typeof issued !== 'number' || !Number.isSafeInteger(issued)
      || issued <= now - PROOF_AGE_SECONDS || issued > now + FUTURE_SKEW_SECONDS
      || typeof payload.jti !== 'string' || !validRandomId(payload.jti)) invalidRefreshProof();
    const thumbprint = await calculateJwkThumbprint(jwk);
    return {
      thumbprint, tokenDigest,
      replayHash: digest(thumbprint + '.' + payload.jti),
      attemptHash: attempt === undefined ? null : digest(attempt),
      expiresAt: (issued + PROOF_AGE_SECONDS) * 1000,
    };
  } catch {
    return invalidRefreshProof();
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

function coordinate(value: unknown): value is string {
  return typeof value === 'string' && value.length === 43 && BASE64URL.test(value)
    && Buffer.from(value, 'base64url').toString('base64url') === value;
}

function validRandomId(value: string): boolean {
  return value.length >= 22 && value.length <= 86 && BASE64URL.test(value);
}
