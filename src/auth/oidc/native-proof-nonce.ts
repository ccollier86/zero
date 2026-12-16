/** Short-lived, operation-bound challenges for v2 native credentials. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { NativeTokenError } from './native-token-error';

const LIFETIME_MS = 60_000;
// Issuer expiry (8), random salt (16), challenged proof tag (16), MAC (32).
const NONCE_LENGTH = 96;

export interface NativeProofNegotiation {
  grantType?: 'authorization_code' | 'refresh_token';
  clientId: string;
  encryptionKey: string;
}

/** Derive a separate MAC key per issuer, operation, credential and installation. */
export function nativeChallengeKey(
  negotiation: NativeProofNegotiation,
  target: string,
  thumbprint: string,
  tokenDigest: string,
  attemptHash: string | null,
  tenantId?: string,
): Buffer {
  return createHmac('sha256', Buffer.from(negotiation.encryptionKey, 'base64url'))
    .update(JSON.stringify([
      'zero-native-proof-nonce-v2', 'POST', target, negotiation.grantType,
      negotiation.clientId, thumbprint, tokenDigest, attemptHash, tenantId,
    ])).digest();
}

/** Tag the challenged proof ID so the next signature must use a fresh one. */
function challengedProofTag(key: Buffer, replayHash: string): Buffer {
  return createHmac('sha256', key).update('proof:').update(replayHash).digest().subarray(0, 16);
}

/** Authenticate the opaque challenge bytes independently of the client clock. */
function challengeMac(key: Buffer, payload: Buffer): Buffer {
  return createHmac('sha256', key).update('challenge:').update(payload).digest();
}

/** Issue a stateless challenge without consuming a grant or retaining request data. */
export function challengeNativeProof(key: Buffer, replayHash: string): never {
  const expires = Buffer.alloc(8);
  expires.writeBigUInt64BE(BigInt(Date.now() + LIFETIME_MS));
  const payload = Buffer.concat([expires, randomBytes(16), challengedProofTag(key, replayHash)]);
  const nonce = Buffer.concat([payload, challengeMac(key, payload)]).toString('base64url');
  throw new NativeTokenError('use_dpop_nonce', 'A fresh installation proof is required.', 400, undefined, nonce);
}

/** Return the server expiry only for an authentic, current, newly signed answer. */
export function nativeChallengeExpiry(
  key: Buffer, nonce: unknown, replayHash: string, now: number,
): number | undefined {
  if (typeof nonce !== 'string' || nonce.length !== NONCE_LENGTH || !/^[\w-]+$/.test(nonce)) return;
  const bytes = Buffer.from(nonce, 'base64url');
  const payload = bytes.subarray(0, 40);
  if (!timingSafeEqual(challengeMac(key, payload), bytes.subarray(40))
    || timingSafeEqual(challengedProofTag(key, replayHash), payload.subarray(24))) return;
  const expires = Number(payload.readBigUInt64BE());
  if (expires > now && expires <= now + LIFETIME_MS) return expires;
}
