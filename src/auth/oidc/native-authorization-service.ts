/** Small facade over focused native authorization and token operations. */

import { installAssistedBinding, issueAssistedDeviceGrant, type AssistedDeviceIssuer } from './assisted-device-grant';
import { OBS_CODES } from '../../observability/codes';
import { withAuthCommitAdmission } from '../auth-commit-admission';
import type { ReactiveDB } from '../../sync/reactive-db';
import type { TokenService } from '../token-service';
import type { UserStore } from '../user-store';
import { parseNativeAuthContinuation } from '../native';
import type { AuthContext } from '../types';
import type { NativeAuthorizationRequestRecord } from './native-auth-records';
import { authorizationErrorTarget } from './native-authorization-error-target';
import type {
  NativeCodeExchangeInput,
  NativeRefreshInput,
  NativeTenantListInput,
  NativeTenantSwitchInput,
} from './native-auth-service-types';
import {
  approveNativeRequest,
  denyNativeRequest,
  getNativeRequest,
  startNativeAuthorization,
} from './native-authorization-requests';
import { exchangeNativeCode } from './native-code-exchange';
import type { NativeCodeStore } from './native-code-store';
import { invalidRefreshProof, proofMatchesCredential, readRefreshProof, type NativeRefreshProof } from './native-refresh-proof';
import type { NativeProofInput } from './native-form-proof';
import { rotateNativeRefresh, revokeNativeSession } from './native-refresh-flow';
import type { NativeRequestStore } from './native-request-store';
import type {
  NativeAuthorizationServiceConfig,
  NativeServiceContext,
} from './native-service-context';
import { authorizationClient } from './native-service-policy';
import type { NativeSessionStore } from './native-session-store';
import { NativeTenantAuthorityService } from './native-tenant-authority';
import { listNativeTenants, switchNativeTenant } from './native-tenant-sessions';
import type { AuthAuditService } from '../auth-audit-service';
import type { AuthAuditRequestContext } from '../auth-audit-types';
import { emitPlatformCode } from '../../observability/sink';
import type { AuthPlatformCodeEmitter } from '../auth-observability';
import {
  captureNativePageAuthorityProof,
  isNativePageAuthorityProofCurrent,
} from './native-page-authority-proof';

/** Privileged backend-only revocation for a verified device binding. */
export interface NativeSessionAdministration {
  revokeBoundFamily(input: { db: ReactiveDB; ownerUserId: string; familyId: string }): number;
}

export class NativeAuthorizationService {
  private readonly context: NativeServiceContext;
  private readonly verified = new WeakMap<NativeRefreshProof, Omit<NativeProofInput, 'credential'>>();
  private cleanupTimer?: ReturnType<typeof setInterval>;
  private cleanupController?: AbortController;
  constructor(
    config: NativeAuthorizationServiceConfig,
    requests: NativeRequestStore,
    codes: NativeCodeStore,
    sessions: NativeSessionStore,
    users: UserStore,
    tokens: TokenService,
    authority: NativeTenantAuthorityService = new NativeTenantAuthorityService('single', null),
    audit?: AuthAuditService,
    requiresMfaAssurance: (userId: string) => boolean = () => false,
    emitCode: AuthPlatformCodeEmitter = emitPlatformCode,
  ) {
    this.context = {
      config,
      requests,
      codes,
      sessions,
      users,
      tokens,
      authority,
      audit,
      requiresMfaAssurance,
      emitCode,
    };
    const assertCurrentProfile = () => tokens.assertCurrentProfile();
    requests.setRuntimeProfileGuard(assertCurrentProfile);
    codes.setRuntimeProfileGuard(assertCurrentProfile);
    sessions.setRuntimeProfileGuard(assertCurrentProfile);
  }
  readonly nativeSessions = Object.freeze<NativeSessionAdministration>({
    revokeBoundFamily: ({ db, ownerUserId, familyId }) =>
      this.context.sessions.revokeOwnedBoundFamily(db, ownerUserId, familyId),
  });

  readonly assistedDeviceIssuer: AssistedDeviceIssuer = {
    install: (id, bind) => { this.assertCurrentProfile(); return installAssistedBinding(this.context, id, bind); },
    issue: input => {
      this.assertCurrentProfile();
      return issueAssistedDeviceGrant(this.context, input);
    },
  };
  start(url: URL, request?: Request, peerAddress?: string | null) {
    this.assertCurrentProfile();
    return startNativeAuthorization(this.context, url, request, peerAddress);
  }
  getRequest(rawRequestId: string): NativeAuthorizationRequestRecord | null {
    this.assertCurrentProfile();
    return getNativeRequest(this.context, rawRequestId);
  }
  getClientName(clientId: string): string {
    this.assertCurrentProfile();
    return authorizationClient(this.context, clientId).name;
  }
  getErrorTarget(url: URL, rawRequestId?: string | null) {
    this.assertCurrentProfile();
    return authorizationErrorTarget(this.context, url, rawRequestId);
  }
  beginRegistration(rawRequestId: string): boolean {
    this.assertCurrentProfile();
    return this.context.requests.beginRegistration(rawRequestId);
  }
  consumeTerminal(rawRequestId: string): NativeAuthorizationRequestRecord | null {
    this.assertCurrentProfile();
    return this.context.requests.consumeTerminal(rawRequestId);
  }
  claimContinuationForUser(value: unknown, userId: string): string | null {
    this.assertCurrentProfile();
    const parsed = parseNativeAuthContinuation(value);
    if (!parsed || !this.context.requests.claimForUser(parsed.requestId, userId)) return null;
    return parsed.continuation;
  }
  validateContinuationForUser(value: unknown, userId: string): string | null {
    this.assertCurrentProfile();
    const parsed = parseNativeAuthContinuation(value);
    if (!parsed || !this.context.requests.matchesUser(parsed.requestId, userId)) return null;
    return parsed.continuation;
  }
  claimContinuationForAuth(value: unknown, auth: AuthContext): string | null {
    this.assertCurrentProfile();
    const parsed = parseNativeAuthContinuation(value);
    const proof = captureNativePageAuthorityProof(this.context, auth);
    if (!parsed || !proof || !this.context.requests.claimForAuthority(
      parsed.requestId,
      auth.userId,
      proof.authority,
      () => isNativePageAuthorityProofCurrent(this.context, proof),
    )) return null;
    return parsed.continuation;
  }
  validateContinuationForAuth(value: unknown, auth: AuthContext): string | null {
    this.assertCurrentProfile();
    const parsed = parseNativeAuthContinuation(value);
    const proof = captureNativePageAuthorityProof(this.context, auth);
    if (!parsed || !proof || !isNativePageAuthorityProofCurrent(this.context, proof)
      || !this.context.requests.matchesAuthority(
      parsed.requestId, auth.userId, proof.authority,
    )) return null;
    return parsed.continuation;
  }
  validateAvailableContinuation(value: unknown): string | null {
    this.assertCurrentProfile();
    const parsed = parseNativeAuthContinuation(value);
    if (!parsed || !this.context.requests.isAvailable(parsed.requestId)) return null;
    return parsed.continuation;
  }
  releaseContinuationForUser(value: unknown, userId: string): boolean {
    this.assertCurrentProfile();
    const parsed = parseNativeAuthContinuation(value);
    return Boolean(parsed && this.context.requests.releaseForUser(parsed.requestId, userId));
  }
  approve(rawRequestId: string, auth: AuthContext) {
    this.assertCurrentProfile();
    return approveNativeRequest(this.context, rawRequestId, auth);
  }

  deny(rawRequestId: string, auth: AuthContext) {
    this.assertCurrentProfile();
    return denyNativeRequest(this.context, rawRequestId, auth);
  }
  exchangeCode(input: NativeCodeExchangeInput) {
    this.assertCurrentProfile();
    this.assertProof(input.refreshProof, {
      path: '/oauth/token', grantType: 'authorization_code', clientId: input.clientId, credential: input.code,
    });
    return exchangeNativeCode(this.context, input);
  }

  /** Verify negotiated proof without exposing key material to the HTTP plugin. */
  async readNativeCredentialProof(request: Request, input: NativeProofInput, version: 1 | 2, attempt?: string) {
    this.assertCurrentProfile();
    const { path, clientId, grantType, credential, tenantId } = input;
    const { issuer, native } = this.context.config;
    const recovery = native.refreshRecovery;
    if (version === 2 && (!recovery || (grantType === 'authorization_code' && !recovery.clientIds.includes(clientId)))) {
      invalidRefreshProof();
    }
    // A paused enrollment list must not strand previously bound refresh families.
    const proof = await readRefreshProof(request, issuer, path, credential, attempt, tenantId, version === 2 && recovery ? {
      grantType, clientId, encryptionKey: recovery.encryptionKey,
    } : undefined);
    if (!proof) invalidRefreshProof();
    this.verified.set(Object.freeze(proof), { path, clientId, grantType, tenantId });
    return proof;
  }

  /** Only this service's signature verifier can admit a proof for this operation. */
  private assertProof(proof: NativeRefreshProof | undefined, input: NativeProofInput): void {
    if (!proof) return;
    const verified = this.verified.get(proof);
    if (!verified || verified.path !== input.path || verified.grantType !== input.grantType
      || verified.clientId !== input.clientId || verified.tenantId !== input.tenantId
      || !proofMatchesCredential(proof, input.credential)) invalidRefreshProof();
  }

  refresh(input: NativeRefreshInput) {
    this.assertCurrentProfile();
    this.assertProof(input.refreshProof, {
      path: '/oauth/token', grantType: 'refresh_token', clientId: input.clientId, credential: input.refreshToken,
    });
    return rotateNativeRefresh(this.context, input);
  }
  listTenants(input: NativeTenantListInput) {
    this.assertCurrentProfile();
    this.assertProof(input.refreshProof, {
      path: '/oauth/tenants', clientId: input.clientId, credential: input.refreshToken,
    });
    return listNativeTenants(this.context, input);
  }
  switchTenant(input: NativeTenantSwitchInput) {
    this.assertCurrentProfile();
    this.assertProof(input.refreshProof, {
      path: '/oauth/tenants/switch', clientId: input.clientId, credential: input.refreshToken, tenantId: input.tenantId,
    });
    return switchNativeTenant(this.context, input);
  }
  revoke(
    rawToken: string,
    clientId: string,
    auditRequest?: AuthAuditRequestContext,
    proof?: NativeRefreshProof,
  ): void {
    this.assertCurrentProfile();
    this.assertProof(proof, { path: '/oauth/revoke', clientId, credential: rawToken });
    revokeNativeSession(this.context, rawToken, clientId, auditRequest, proof);
  }

  startRefreshRecoveryCleanup(): void {
    if (this.cleanupController) return;
    const controller = new AbortController();
    this.cleanupController = controller;
    const { sessions, users, emitCode } = this.context;
    let pending = false;
    const run = async () => {
      if (controller.signal.aborted || pending) return;
      pending = true;
      try {
        if (!sessions.needsRefreshRecoveryCleanup()) return;
        await withAuthCommitAdmission(users, () => {
          if (!controller.signal.aborted) sessions.cleanupRefreshRecovery();
        }, controller.signal);
      } catch {
        if (!controller.signal.aborted) emitCode(OBS_CODES.AUTH_NATIVE_REFRESH_CLEANUP_FAILED);
      } finally {
        pending = false;
      }
    };
    void run();
    this.cleanupTimer = setInterval(() => void run(), 30_000);
    this.cleanupTimer.unref?.();
  }

  stopRefreshRecoveryCleanup(): void {
    this.cleanupController?.abort();
    this.cleanupController = undefined;
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = undefined;
  }

  private assertCurrentProfile(): void {
    this.context.tokens.assertCurrentProfile();
  }
}

export type { NativeAuthorizationServiceConfig } from './native-service-context';
