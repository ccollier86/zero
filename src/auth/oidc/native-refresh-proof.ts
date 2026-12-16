/** Proof of possession for installation-bound refresh credentials. */
import { createHash } from 'node:crypto';
import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import { NativeTokenError } from './native-token-error';
import {
  challengeNativeProof, nativeChallengeExpiry, nativeChallengeKey, type NativeProofNegotiation,
} from './native-proof-nonce';

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const PROOF_AGE_SECONDS = 60;
const FUTURE_SKEW_SECONDS = 5;

export interface NativeRefreshProof {
  version?: 2;
  nonceVerified?: true;
  nonceReplayHash?: string;
  thumbprint: string;
  replayHash: string;
  expiresAt: number;
  attemptHash: string | null;
  tokenDigest: string;
}

/** Normalize signature, nonce and binding errors without revealing credential state. */
export function invalidRefreshProof(): never {
  throw new NativeTokenError('invalid_dpop_proof', 'Refresh credential proof was rejected.');
}

export type NativeProofTarget = '/oauth/token' | '/oauth/revoke' | '/oauth/tenants' | '/oauth/tenants/switch';

/** Verify the signed request and require server freshness on every negotiated v2 operation. */
export async function readRefreshProof(
  request: Request,
  issuer: string,
  path: NativeProofTarget,
  rawToken: string,
  attempt?: string,
  tenantId?: string,
  negotiation?: NativeProofNegotiation,
): Promise<NativeRefreshProof | undefined> {
  const serialized = request.headers.get('DPoP');
  if (serialized === null && attempt === undefined && !negotiation) return undefined;
  if (!issuer.startsWith('https://') || !serialized || serialized.length > 2_048
    || (path === '/oauth/token' && (attempt === undefined || !validRandomId(attempt)))) {
    invalidRefreshProof();
  }
  try {
    const header = decodeProtectedHeader(serialized);
    const jwk = header.jwk;
    if (header.typ !== 'dpop+jwt' || header.alg !== 'ES256' || !jwk
      || header.zero_native_proof !== (negotiation ? 2 : undefined)
      || Object.keys(header).some(key => !['typ', 'alg', 'jwk', 'zero_native_proof'].includes(key))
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
    if (request.method !== 'POST'
      || payload.htm !== 'POST' || payload.htu !== issuer + path
      || payload.refresh_token_hash !== tokenDigest
      || payload.refresh_attempt_id !== attempt || payload.tenant_id !== tenantId
      || typeof issued !== 'number' || !Number.isSafeInteger(issued)
      || payload.refresh_proof_version !== (negotiation ? 2 : undefined)
      || (!negotiation && payload.nonce !== undefined)
      || typeof payload.jti !== 'string' || !validRandomId(payload.jti)) invalidRefreshProof();
    const thumbprint = await calculateJwkThumbprint(jwk);
    const proof: NativeRefreshProof = {
      thumbprint, tokenDigest,
      replayHash: digest(thumbprint + '.' + payload.jti),
      attemptHash: attempt === undefined ? null : digest(attempt),
      expiresAt: (issued + PROOF_AGE_SECONDS) * 1000,
    };
    const nowMs = Date.now();
    if (negotiation) {
      const key = nativeChallengeKey(negotiation, issuer + path, thumbprint, tokenDigest, proof.attemptHash, tenantId);
      // A future-dated request challenged today must never become usable on
      // its own when server time catches up. Keep the first leg stateless.
      if (payload.nonce === undefined) challengeNativeProof(key, proof.replayHash);
      const expiry = nativeChallengeExpiry(key, payload.nonce, proof.replayHash, nowMs);
      if (!expiry || typeof payload.nonce !== 'string') invalidRefreshProof();
      proof.version = 2;
      proof.nonceVerified = true;
      proof.nonceReplayHash = digest('native-proof-nonce-v2:' + payload.nonce);
      proof.expiresAt = expiry;
    } else {
      const now = Math.floor(nowMs / 1000);
      if (issued <= now - PROOF_AGE_SECONDS || issued > now + FUTURE_SKEW_SECONDS) invalidRefreshProof();
    }
    return proof;
  } catch (error) {
    if (error instanceof NativeTokenError) throw error;
    return invalidRefreshProof();
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

/** Compare the proof with its intended credential without retaining any raw grant. */
export function proofMatchesCredential(proof: NativeRefreshProof, credential: string): boolean {
  return proof.tokenDigest === digest(credential);
}

function coordinate(value: unknown): value is string {
  return typeof value === 'string' && value.length === 43 && BASE64URL.test(value)
    && Buffer.from(value, 'base64url').toString('base64url') === value;
}

function validRandomId(value: string): boolean {
  return value.length >= 22 && value.length <= 86 && BASE64URL.test(value);
}
