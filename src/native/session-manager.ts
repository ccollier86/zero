/** Native session restoration, persistence, and serialized refresh rotation. */

import type { NativePendingAuthorization, NativeStoredSession, NativeTokenSet } from './oidc-types';
import { isSupersededOperation, supersededOperation } from './lifecycle';
import { NativeApprovalCommitPending, NativeAuthError, toNativeAuthError } from './errors';
import { commitNativeSession, discardNativeSession, persistNativeRefreshAttempt } from './session-commit';
import { assertNativeVaultScope, storedSessionMatchesClient, type NativeSessionContext } from './session-context';
import { isTerminalRefreshRecoveryFailure } from './refresh-failure';
import { performNativeSessionRefresh } from './session-refresh';
import { createOperationSignal, raceWithSignal, runNativeStage, throwIfAborted } from './abort';
import { revokeNativeRefreshTokenBestEffort } from './best-effort-revocation';
import {
  listNativeTenants,
  switchNativeTenant,
} from './token-endpoint';
import type { NativeAuthenticatedFetchOptions, NativeTenantListResult } from './client-types';

export class NativeSessionManager {
  private stored: NativeStoredSession | null = null;
  private lastOwnedGrant?: string;
  private pendingApproval?: {
    revision: string; grantId: string; subject: string; keyThumbprint: string; tenantId?: string;
  };
  private refreshing: { generation: number; promise: Promise<string | null> } | null = null;
  private switching: { tenantId: string; promise: Promise<void> } | null = null;
  private listing: Promise<NativeTenantListResult> | null = null;
  private credentialOperationTail: Promise<void> = Promise.resolve();
  constructor(private readonly input: NativeSessionContext) {}
  async initialize(generation = this.input.lifecycle.capture()): Promise<void> {
    if (!this.input.lifecycle.isCurrent(generation)) return;
    if (this.pendingApproval) {
      await this.refresh(true, generation);
      return;
    }
    const bound = createOperationSignal(undefined, Math.min(5000, this.input.networkTimeoutMs));
    let stored;
    try {
      stored = await raceWithSignal(this.input.vault.loadSession(), bound.signal);
    } catch (error) {
      if (bound.signal.aborted) throw pendingRefresh();
      throw error;
    } finally {
      bound.dispose();
    }
    if (!this.input.lifecycle.isCurrent(generation)) return;
    if (!stored) return this.input.state.setAnonymous();
    assertNativeVaultScope(stored, this.input);
    if (this.lastOwnedGrant && stored.refreshRecovery?.grantId !== this.lastOwnedGrant) {
      throw supersededOperation();
    }
    this.stored = stored;
    this.lastOwnedGrant = stored.refreshRecovery?.grantId;
    try {
      await this.refresh(true, generation);
    } catch (error) {
      if (!isSupersededOperation(error)) throw error;
    }
  }
  async establish(
    tokens: NativeTokenSet,
    identity: NativeStoredSession['identity'],
    generation: number,
  ): Promise<void> {
    await commitNativeSession(this.commitInput(), tokens, identity, generation);
  }
  async establishAuthorization(
    tokens: NativeTokenSet,
    identity: NativeStoredSession['identity'],
    generation: number,
    enrollment?: NativePendingAuthorization['enrollment'],
    signal?: AbortSignal,
  ): Promise<void> {
    this.input.lifecycle.assertCurrent(generation);
    // A rejected first approval must never own a later login in the same vault.
    this.lastOwnedGrant ??= enrollment?.binding.grantId;
    await commitNativeSession(
      this.commitInput(), tokens, identity, generation, true, enrollment?.binding,
      signal, enrollment?.revision,
    );
  }
  async accessToken(options?: NativeAuthenticatedFetchOptions): Promise<string | null> {
    if (this.switching) return this.switching.promise.then(() => this.input.state.usableAccessToken(0));
    const current = this.input.state.usableAccessToken();
    if (current) return current;
    if (options?.useUnexpiredAccessToken) {
      const unexpired = this.input.state.usableAccessToken(0);
      if (unexpired) {
        // The heartbeat can use this bearer while the shared refresh owner starts
        // early. After a failed refresh, the caller's recovery backoff owns retries.
        if (this.input.state.state.status === 'authenticated') void this.refresh(true).catch(() => undefined);
        return unexpired;
      }
    }
    return this.refresh(true);
  }

  refreshAfterUnauthorized(rejectedToken: string): Promise<string | null> {
    const current = this.input.state.usableAccessToken(0);
    if (current && current !== rejectedToken) return Promise.resolve(current);
    this.rejectAccessToken(rejectedToken);
    return this.refresh(true);
  }

  rejectAccessToken(token: string): void {
    this.input.state.rejectAccessToken(token);
  }
  refresh(force = false, generation = this.input.lifecycle.capture()): Promise<string | null> {
    if (this.switching) {
      return this.switching.promise.then(() => this.input.state.usableAccessToken(0));
    }
    if (!force) {
      const current = this.input.state.usableAccessToken();
      if (current) return Promise.resolve(current);
    }
    if (!this.stored && !this.pendingApproval) return Promise.resolve(null);
    if (!this.refreshing || this.refreshing.generation !== generation) {
      const promise = this.runCredentialOperation(
        generation, (signal) => this.performRefresh(generation, signal),
      ).finally(() => {
        if (this.refreshing?.promise === promise) this.refreshing = null;
      });
      this.refreshing = { generation, promise };
    }
    return this.refreshing.promise;
  }
  /** Retire this process only when the shared vault no longer belongs to this client. */
  forgetLocal(): void {
    this.stored = null;
  }

  async clearLocal(expected?: NativeStoredSession | string): Promise<void> {
    const grant = this.stored?.refreshRecovery?.grantId ?? this.lastOwnedGrant;
    const candidate = this.pendingApproval?.grantId;
    this.pendingApproval = undefined;
    this.stored = null;
    if (grant && typeof expected === 'object' && expected.refreshRecovery?.grantId !== grant
      && (!candidate || expected.refreshRecovery?.grantId !== candidate)) {
      throw supersededOperation();
    }
    if (expected || !this.input.vault.transactional) await this.input.vault.clearSession(expected);
  }
  listTenants(): Promise<NativeTenantListResult> {
    if (this.listing) return this.listing;
    const generation = this.input.lifecycle.capture();
    const promise = this.runCredentialOperation(
      generation, (signal) => this.performTenantList(generation, signal),
    ).finally(() => {
      if (this.listing === promise) this.listing = null;
    });
    this.listing = promise;
    return promise;
  }

  private async performTenantList(generation: number, signal: AbortSignal): Promise<NativeTenantListResult> {
    const current = await this.currentForTenantOperation(generation, signal);
    const bounded = createOperationSignal(
      signal, this.input.networkTimeoutMs, 'Tenant list request timed out.',
    );
    try {
      return await raceWithSignal(listNativeTenants(
        this.input,
        current.refreshToken,
        bounded.signal,
        this.proofFor(current, generation),
      ), bounded.signal);
    } finally {
      bounded.dispose();
    }
  }

  switchTenant(tenantId: string): Promise<void> {
    const normalized = tenantId.trim();
    if (!normalized || normalized !== tenantId || normalized.length > 200) {
      return Promise.reject(new NativeAuthError(
        'tenantId is malformed.', 'NATIVE_TENANT_ID_INVALID',
      ));
    }
    if (this.switching) {
      if (this.switching.tenantId === normalized) return this.switching.promise;
      return Promise.reject(new NativeAuthError(
        'Another tenant switch is already in progress.',
        'NATIVE_TENANT_SWITCH_IN_PROGRESS',
      ));
    }
    const generation = this.input.lifecycle.capture();
    const promise = this.runCredentialOperation(
      generation, (signal) => this.performTenantSwitch(normalized, generation, signal),
    ).finally(() => {
      if (this.switching?.promise === promise) this.switching = null;
    });
    this.switching = { tenantId: normalized, promise };
    return promise;
  }

  private async performTenantSwitch(tenantId: string, generation: number, signal: AbortSignal): Promise<void> {
    const previous = await this.currentForTenantOperation(generation, signal);
    const proof = this.proofFor(previous, generation);
    this.input.state.setAuthorizing();
    let tokens: NativeTokenSet | null = null;
    try {
      const bounded = createOperationSignal(
        signal, this.input.networkTimeoutMs, 'Tenant switch request timed out.',
      );
      let identity: NativeStoredSession['identity'];
      try {
        tokens = await raceWithSignal(switchNativeTenant(
          this.input,
          previous.refreshToken,
          tenantId,
          bounded.signal,
          proof,
        ), bounded.signal);
        if (!tokens.refreshToken || !tokens.idToken || !tokens.activeTenant) {
          throw new NativeAuthError(
            'Tenant switch response omitted session data.',
            'OIDC_TENANT_RESPONSE_INVALID',
          );
        }
        identity = await raceWithSignal(this.input.validator.validate({
          token: tokens.idToken,
          accessToken: tokens.accessToken,
          expectedSubject: previous.subject,
        }), bounded.signal);
      } finally {
        bounded.dispose();
      }
      await commitNativeSession(this.commitInput(), tokens, identity, generation, true, previous.refreshRecovery, signal);
    } catch (error) {
      const authError = toNativeAuthError(error, 'NATIVE_TENANT_SWITCH_FAILED');
      // A blocked signer cannot establish a tenant change. Preserve the
      // source credential for repair, including on older bound clients.
      const signerBlocked = authError.outcome === 'key_lost' || authError.outcome === 'storage_locked';
      const uncertainSwitch = previous.refreshRecovery?.grantId && !isTerminalRefreshRecoveryFailure(authError);
      if ((previous.refreshRecovery && signerBlocked) || uncertainSwitch) {
        if (!this.input.lifecycle.isCurrent(generation)) throw supersededOperation();
        const reported = !authError.outcome || authError.code === 'OIDC_TOKEN_REQUEST_FAILED'
          ? pendingRefresh(authError.retryAfterMs) : authError;
        this.input.state.setError(reported);
        throw reported;
      }
      if (tokens?.refreshToken) this.revokeUncommitted(tokens.refreshToken, previous);
      if (!this.input.lifecycle.isCurrent(generation)) throw error;
      this.input.state.setError(authError);
      await discardNativeSession(this.commitInput(), previous, generation, signal).catch(() => undefined);
      throw authError;
    }
  }
  private performRefresh(generation: number, signal: AbortSignal): Promise<string> {
    this.input.lifecycle.assertCurrent(generation);
    const previous = this.stored;
    if (!previous) throw new Error('Native session disappeared during refresh.');
    return performNativeSessionRefresh({
      context: this.input,
      previous,
      generation,
      signal,
      saveAttempt: async (binding, abort) => {
        await persistNativeRefreshAttempt(this.commitInput(), previous, binding, generation, abort);
      },
      establish: (tokens, identity, binding, abort) =>
        commitNativeSession(this.commitInput(), tokens, identity, generation, false, binding, abort),
      discard: () => discardNativeSession(this.commitInput(), previous, generation, signal),
    });
  }

  private async currentForTenantOperation(generation: number, signal: AbortSignal): Promise<NativeStoredSession> {
    this.input.lifecycle.assertCurrent(generation);
    // Resolve a possibly spent predecessor before using the credential on a
    // different endpoint. This is already inside the credential operation queue.
    if (this.stored?.refreshRecovery?.attemptId) await this.performRefresh(generation, signal);
    this.input.lifecycle.assertCurrent(generation);
    if (!this.stored) throw sessionRequired();
    return this.stored;
  }

  private proofFor(session: NativeStoredSession, generation: number) {
    return session.refreshRecovery && {
      signer: this.input.refreshProof,
      binding: session.refreshRecovery,
      beforeDispatch: () => this.input.lifecycle.assertCurrent(generation),
    };
  }

  /** Serialize every operation that reads or consumes the rotating proof. */
  private async runCredentialOperation<T>(
    generation: number, operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const bounded = createOperationSignal(undefined, this.input.networkTimeoutMs);
    const { signal } = bounded;
    const storage = this.input.vault.transactional;
    const previousError = this.input.state.state.error;
    const queueTimer = setTimeout(() => bounded.abort(), 5_000);
    const run = async () => {
      throwIfAborted(signal);
      this.input.lifecycle.assertCurrent(generation);
      if (!storage) {
        clearTimeout(queueTimer);
        return operation(signal);
      }
      return raceWithSignal(storage.run(signal, async () => {
        clearTimeout(queueTimer);
        await this.reloadCredential(generation, signal);
        throwIfAborted(signal);
        this.input.lifecycle.assertCurrent(generation);
        return operation(signal);
      }), signal);
    };
    const pending = this.credentialOperationTail.then(run, run);
    this.credentialOperationTail = pending.then(() => undefined, () => undefined);
    try {
      return await raceWithSignal(pending, signal);
    } catch (error) {
      if (!this.input.lifecycle.isCurrent(generation)) throw supersededOperation();
      if (signal.aborted) {
        // A cleanup deadline cannot change an issuer denial to a retryable failure.
        const denied = this.input.state.state.error;
        if (denied !== previousError && denied
          && (denied.outcome === 'denied' || denied.outcome === 'approval_required')) {
          throw new NativeAuthError(denied.message, denied.code, denied.status);
        }
        const reported = pendingRefresh();
        this.input.state.setRefreshError(reported);
        throw reported;
      }
      if (storage && isSupersededOperation(error)) {
        this.stored = null;
        this.input.state.setAnonymous();
      } else if (storage && !(error instanceof NativeAuthError)) {
        const reported = pendingRefresh();
        this.input.state.setRefreshError(reported);
        throw reported;
      } else if (error instanceof NativeAuthError && error.outcome === 'key_lost') {
        if (this.input.state.state.error?.code !== error.code) this.input.state.setError(error);
      } else if (error instanceof NativeAuthError && error.outcome === 'storage_locked') {
        this.input.state.setRefreshError(error);
      }
      throw error;
    } finally {
      clearTimeout(queueTimer);
      bounded.dispose();
    }
  }

  /** Re-read after exclusive acquisition without crossing a sign-in or tenant boundary. */
  private async reloadCredential(generation: number, signal: AbortSignal): Promise<void> {
    const { session: current, revision } = await runNativeStage(signal, () => this.input.vault.sessionSnapshot());
    this.input.lifecycle.assertCurrent(generation);
    const prior = this.stored;
    const pending = this.pendingApproval;
    if (pending) {
      // The original revision may still be waiting on a delayed CAS. Never
      // use the prior login, even if the subject and installation key match.
      if (revision === pending.revision) throw new NativeApprovalCommitPending();
      if (!current || !storedSessionMatchesClient(current, this.input.issuer, this.input.clientId)
        || current.refreshRecovery?.grantId !== pending.grantId
        || current.refreshRecovery.keyThumbprint !== pending.keyThumbprint
        || current.subject !== pending.subject || current.activeTenant?.tenantId !== pending.tenantId) {
        throw supersededOperation();
      }
      this.pendingApproval = undefined;
      this.lastOwnedGrant = pending.grantId;
      this.stored = current;
      return;
    }
    if (!current || !prior || !storedSessionMatchesClient(current, this.input.issuer, this.input.clientId)
      || current.subject !== prior.subject
      || current.activeTenant?.tenantId !== prior.activeTenant?.tenantId
      || (prior.refreshRecovery?.grantId
        ? prior.refreshRecovery.grantId !== current.refreshRecovery?.grantId
        : prior.refreshToken !== current.refreshToken)) throw supersededOperation();
    this.stored = current;
  }

  private commitInput() {
    return {
      context: this.input,
      current: () => this.stored,
      deferApproval: (session: NativeStoredSession, revision: string) => {
        const binding = session.refreshRecovery;
        if (!binding?.grantId) throw supersededOperation();
        this.pendingApproval = {
          revision, grantId: binding.grantId, keyThumbprint: binding.keyThumbprint,
          subject: session.subject, tenantId: session.activeTenant?.tenantId,
        };
        this.stored = null;
      },
      replaceCurrent: (session: NativeStoredSession | null) => {
        if (session) {
          this.lastOwnedGrant = session.refreshRecovery?.grantId;
          this.pendingApproval = undefined;
        }
        this.stored = session;
      },
    };
  }

  private revokeUncommitted(refreshToken: string, previous: NativeStoredSession): void {
    revokeNativeRefreshTokenBestEffort(this.input, refreshToken, previous.refreshRecovery && {
      signer: this.input.refreshProof, binding: previous.refreshRecovery,
    });
  }
}

function sessionRequired(): NativeAuthError {
  return new NativeAuthError(
    'An authenticated native session is required.', 'NATIVE_SESSION_REQUIRED', 401,
  );
}

/** A deadline never proves that a pending credential write or issuer request failed. */
function pendingRefresh(retryAfterMs?: number): NativeAuthError {
  return new NativeAuthError('Could not confirm sign-in renewal. Try again.', 'NATIVE_REFRESH_RECOVERY_PENDING', undefined, { retryAfterMs });
}
