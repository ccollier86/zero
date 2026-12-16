/** Verify the issuer's bounded native challenge independently of device time. */
import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { challengeNativeProof, nativeChallengeExpiry, nativeChallengeKey } from './native-proof-nonce';
import { NativeTokenError } from './native-token-error';

test('native challenge enforces issuer, grant, fresh proof ID and exact server expiry', () => {
  const negotiation = {
    clientId: 'test-viewer', grantType: 'refresh_token' as const,
    encryptionKey: randomBytes(32).toString('base64url'),
  };
  const target = 'https://example.test/auth/oauth/token';
  const key = nativeChallengeKey(negotiation, target, 'installation', 'credential', 'attempt');
  let nonce: string;
  try {
    challengeNativeProof(key, 'first');
  } catch (error) {
    if (!(error instanceof NativeTokenError) || !error.dpopNonce) throw error;
    nonce = error.dpopNonce;
  }
  const now = Date.now();
  const expiry = nativeChallengeExpiry(key, nonce, 'second', now)!;
  expect(expiry).toBeGreaterThan(now);
  expect(expiry).toBeLessThanOrEqual(now + 60_000);
  expect(nativeChallengeExpiry(key, nonce, 'second', expiry - 1)).toBe(expiry);
  expect(nativeChallengeExpiry(key, nonce, 'second', expiry)).toBeUndefined();
  expect(nativeChallengeExpiry(key, nonce, 'second', expiry - 60_001)).toBeUndefined();
  expect(nativeChallengeExpiry(key, nonce, 'first', now)).toBeUndefined();
  const otherIssuer = nativeChallengeKey(negotiation, target + '/other', 'installation', 'credential', 'attempt');
  const otherGrant = nativeChallengeKey({ ...negotiation, grantType: 'authorization_code' },
    target, 'installation', 'credential', 'attempt');
  expect(nativeChallengeExpiry(otherIssuer, nonce, 'second', now)).toBeUndefined();
  expect(nativeChallengeExpiry(otherGrant, nonce, 'second', now)).toBeUndefined();
});
