/** Limit bound native responses to their signed and live-family deadlines. */
import { decodeJwt } from 'jose';
import { NativeTokenError } from './native-token-error';

export interface NativeCredentialLifetime {
  accessExpiresAt: number;
  identityExpiresAt: number;
}

/** Inspect only freshly signed issuer outputs. Incoming JWTs still require full verification. */
export function nativeCredentialLifetime(
  accessToken: string, idToken: string, familyExpiresAt: number,
): NativeCredentialLifetime {
  return {
    accessExpiresAt: Math.min(Number(decodeJwt(accessToken).exp) * 1_000, familyExpiresAt),
    identityExpiresAt: Number(decodeJwt(idToken).exp) * 1_000,
  };
}

/** A whole-second estimate must never extend the signed JWT deadline. */
export function accessSecondsRemaining(expiresAt: number, now: number): number {
  return Math.max(0, Math.floor((expiresAt - now) / 1_000));
}

/** Reject unusable output before spending the credential and again before returning it. */
export function requireNativeLifetime(lifetime: NativeCredentialLifetime, now = Date.now()): number {
  const seconds = accessSecondsRemaining(lifetime.accessExpiresAt, now);
  if (!Number.isSafeInteger(seconds) || seconds < 1
    || !Number.isSafeInteger(lifetime.identityExpiresAt) || lifetime.identityExpiresAt <= now) {
    throw new NativeTokenError('temporarily_unavailable', 'Native credentials expired before delivery.', 503);
  }
  return seconds;
}
