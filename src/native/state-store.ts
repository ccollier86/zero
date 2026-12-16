/** Observable native auth state with access tokens confined to process memory. */

import type { NativeAuthState, NativeAuthStateListener } from './client-types';
import type { NativeAuthError } from './errors';
import type { NativeIdTokenClaims, NativeTokenSet } from './oidc-types';

export class NativeAuthStateStore {
  private snapshot: NativeAuthState = freezeState('uninitialized', null, null, null);
  private accessToken: string | null = null;
  private accessExpiresAt = 0;
  private monotonicExpiry = Infinity;
  private renewalLeadMs = 30_000;
  private slowestRecentMs = 0;
  private readonly listeners = new Set<NativeAuthStateListener>();

  constructor(
    private readonly now: () => number,
    private readonly durable = false,
    private readonly elapsed = () => performance.now(),
  ) {}

  get state(): NativeAuthState {
    return this.snapshot;
  }

  subscribe(listener: NativeAuthStateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setAuthorizing(): void {
    this.clearAccessToken();
    this.publish(freezeState('authorizing', this.snapshot.identity, this.snapshot.activeTenant ?? null, null));
  }

  setAuthenticated(tokens: NativeTokenSet, identity: NativeIdTokenClaims): void {
    this.accessToken = tokens.accessToken;
    const lifetime = tokens.expiresIn * 1000;
    const now = this.now();
    this.accessExpiresAt = tokens.accessExpiresAt ?? now + lifetime;
    if (this.durable) {
      const elapsed = this.elapsed();
      const started = tokens.accessLifetimeStartedAt ?? elapsed;
      this.monotonicExpiry = started + lifetime;
      // A slow validation or commit moves the next renewal earlier. Decay the
      // high-water mark, and keep even short recovered bearers usable.
      this.slowestRecentMs = Math.max(this.slowestRecentMs * 0.8, elapsed - started);
      this.renewalLeadMs = Math.min(
        Math.max(0, Math.min(this.monotonicExpiry - elapsed, this.accessExpiresAt - now) / 2),
        165_000 + Math.random() * 30_000 + Math.min(60_000, 2 * this.slowestRecentMs),
      );
    }
    this.publish(freezeState(
      'authenticated', cloneIdentity(identity), tokens.activeTenant ?? null, null,
    ));
  }

  setAnonymous(): void {
    this.clearAccessToken();
    this.publish(freezeState('anonymous', null, null, null));
  }

  setError(error: NativeAuthError): void {
    this.clearAccessToken();
    this.publishError(error, null, null);
  }

  /** A refresh failure retains the last verified identity and bearer expiry. */
  setRefreshError(error: NativeAuthError): void {
    this.publishError(error, this.snapshot.identity, this.snapshot.activeTenant ?? null);
  }

  rejectAccessToken(token: string): void {
    if (this.accessToken === token) this.clearAccessToken();
  }

  private publishError(
    error: NativeAuthError,
    identity: NativeIdTokenClaims | null,
    activeTenant: NativeAuthState['activeTenant'],
  ): void {
    this.publish(freezeState('error', identity, activeTenant ?? null, {
      code: error.code,
      message: error.message,
      status: error.status,
      ...(error.outcome && { outcome: error.outcome }),
      ...(error.retryAfterMs !== undefined && { retryAfterMs: error.retryAfterMs }),
    }));
  }

  /** A wall-clock rollback cannot lengthen access. Zero margin is for active heartbeats. */
  usableAccessToken(minimumValiditySeconds?: number): string | null {
    const lead = minimumValiditySeconds === undefined ? this.renewalLeadMs : minimumValiditySeconds * 1000;
    return this.accessExpiresAt > this.now() + lead
      && (!this.durable || this.monotonicExpiry > this.elapsed() + lead)
      ? this.accessToken
      : null;
  }

  currentIdentity(): NativeIdTokenClaims | null {
    return this.snapshot.identity;
  }

  private clearAccessToken(): void {
    this.accessToken = null;
    this.accessExpiresAt = 0;
    this.monotonicExpiry = 0;
  }

  private publish(next: NativeAuthState): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch {
        // User observers must never roll back a completed credential transition.
      }
    }
  }
}

function freezeState(
  status: NativeAuthState['status'],
  identity: NativeIdTokenClaims | null,
  activeTenant: import('./client-types').NativeTenantSummary | null,
  error: NativeAuthState['error'],
): NativeAuthState {
  return Object.freeze({
    status,
    identity,
    activeTenant: activeTenant ? Object.freeze({ ...activeTenant }) : null,
    error: error ? Object.freeze(error) : null,
  });
}

function cloneIdentity(identity: NativeIdTokenClaims): NativeIdTokenClaims {
  const aud = Array.isArray(identity.aud) ? [...identity.aud] : identity.aud;
  return Object.freeze({ ...identity, aud });
}
