/**
 * Stable browser auth façade for Zero.
 *
 * Route families, session state, and public contracts live in focused modules;
 * this class composes them while preserving the established AuthClient API.
 */

import { AuthAccountTransport, changePasswordThroughTransport } from './auth-account-transport';
import { AuthApiKeyTransport } from './auth-api-key-transport';
import type { AuthApiKeySdkSurface } from './auth-api-key-types';
import { AuthSocialTransport } from './auth-social-transport';
import { runAuthenticationExchange, type AuthAuthenticationAttempt } from './auth-authentication-attempt';
import { AuthActionTransport } from './auth-action-transport';
import { AuthAdminTransport } from './auth-admin-transport';
import { AuthAuthorizationController } from './auth-authorization-controller';
import { AuthAuthorizationTransport } from './auth-authorization-transport';
import {
  AuthDomainOnboardingTransport,
  AuthTenantDomainTransport,
} from './auth-domain-transport';
import type {
  AuthAuthorizationSnapshot,
  AuthAuthorizationState,
} from './auth-authorization-types';
import type {
  AuthDomainOnboardingAdmissionResult,
  AuthDomainOnboardingCompletion,
  AuthTenantDomainAdministration,
  AuthTenantDomainChallengeResult,
  AuthTenantDomainClaimResult,
  AuthTenantDomainPolicyUpdate,
  AuthTenantDomainReleaseInput,
  AuthTenantDomainReleaseResult,
} from './auth-domain-types';
import { AuthApplicationAdministrationTransport } from './auth-application-administration-transport';
import type { AuthApplicationAdminSdkSurface } from './auth-application-administration-types';
import { AuthAuditTransport } from './auth-audit-transport';
import type { AuthAuditSdkSurface } from './auth-audit-types';
import {
  AuthClientError,
  createAuthClientError,
  resolveAuthRequestUrl,
} from './auth-errors';
import { AuthMfaTransport } from './auth-mfa-transport';
import { AuthPropertyTransport } from './auth-property-transport';
import { AuthUserProfileTransport } from './auth-user-profile-transport';
import { AuthUserContactTransport } from './auth-user-contact-transport';
import { AuthUserProfileCompletionTransport } from './auth-user-profile-completion-transport';
import { AuthUserAvatarTransport } from './auth-user-avatar-transport';
export type * from '../../auth/auth-user-profile-types';
export type * from '../../auth/auth-user-contact-types';
export type * from '../../auth/auth-user-profile-completion-types';
export type * from '../../auth/auth-user-avatar-types';
import { AuthSessionRecoveryRequest } from './auth-session-recovery-request';
import { reportAuthClientActionFailure } from './auth-action-observability';
import {
  composeAuthorizationScopeSignal,
  guardResponseAuthorizationScope,
} from './auth-response-scope';
import { AuthPlatformAdministrationTransport } from './auth-platform-administration-transport';
import type { AuthPlatformAdminSdkSurface } from './auth-platform-administration-types';
import {
  type AuthCredentialIssuanceLease,
  AuthSessionController,
  AuthSessionSynchronizationError,
} from './auth-session';
import {
  AuthTenantTransport,
  type AuthTenantScopeAttempt,
} from './auth-tenant-transport';
import { AuthTenantAdministrationTransport } from './auth-tenant-administration-transport';
import { AuthTenantOnboardingTransport } from './auth-tenant-onboarding-transport';
import type { BrowserAuthCoordinationEnvironment } from './auth-browser-coordination';
import type { AuthStore } from './auth-store';
import type {
  AuthActionTokenInfo,
  AuthCompletionResult,
  AuthEmailVerificationRequiredResult,
  AuthMfaMethod,
  AuthMfaMethodType,
  AuthMfaSetupStartResult,
  AuthMfaSetupVerifyResult,
  AuthPasswordUpdatedResult,
  AuthPublicConfig,
  AuthSocialProvider,
  AuthSocialLoginResult,
  AuthSocialRegistrationParams,
  AuthRegistrationResult,
  AuthSessionRecoveryResult,
  AuthSessionResult,
  AuthSessionTransitionState,
  AuthTenantListResult,
  AuthTenantCreateParams,
  AuthTenantSummary,
  AuthTenantAddMemberParams,
  AuthTenantAdministrationConfig,
  AuthTenantMemberListParams,
  AuthTenantMemberMutationResult,
  AuthTenantMemberPage,
  AuthTenantOwnershipTransferResult,
  AuthTenantUpdateMemberParams,
  AuthTenantAcceptInvitationParams,
  AuthTenantInvitationAcceptanceResult,
  AuthTenantInvitationInspection,
  AuthTenantInvitationListParams,
  AuthTenantInvitationPage,
  AuthTenantIssueInvitationParams,
  AuthTenantIssueInvitationResult,
  AuthTenantDenyJoinRequestParams,
  AuthTenantJoinRequestListParams,
  AuthTenantJoinRequestPage,
  AuthTenantReviewJoinRequestParams,
  AuthUser,
  RegisterParams,
} from './auth-types';
import type {
  AuthAdminConfig,
  AuthAdminCreateUserParams,
  AuthAdminMfaResetResult,
  AuthAdminUpdateUserParams,
  AuthAdminUserListParams,
  AuthAdminUserListResult,
  AuthAdminUserMfaStatus,
} from './auth-admin-types';

export {
  AUTH_DISABLED_MESSAGE,
  AuthClientError,
  createAuthDisabledError,
} from './auth-errors';
export { AuthSessionSynchronizationError } from './auth-session';
export {
  isAuthEmailVerificationRequiredResult,
  isAuthProfileCompletionRequiredResult,
  isAuthTenantOnboardingRequiredResult,
  isAuthTenantSelectionRequiredResult,
} from './auth-types';
export type { AuthStore } from './auth-store';
export type {
  AuthApiKeyApplicationAdminSdkSurface,
  AuthApiKeyCreatedVia,
  AuthApiKeyIssueInput,
  AuthApiKeyListQuery,
  AuthApiKeyPage,
  AuthApiKeyPlatformAdminSdkSurface,
  AuthApiKeyScopeKind,
  AuthApiKeySdkSurface,
  AuthApiKeySelfSdkSurface,
  AuthApiKeyStatus,
  AuthApiKeySummary,
  AuthApiKeyTenantAdminSdkSurface,
  AuthPlatformApiKeyListQuery,
  IssuedAuthApiKey,
} from './auth-api-key-types';
export {
  hasAnyAuthorizationPermission,
  hasAuthorizationPermission,
  hasEveryAuthorizationPermission,
} from './auth-authorization-types';
export type {
  AuthAuthorizationIdentitySnapshot,
  AuthAuthorizationScopeSnapshot,
  AuthAuthorizationSnapshot,
  AuthAuthorizationState,
  AuthAuthorizationStatus,
} from './auth-authorization-types';
export type {
  AuthDomainOnboardingAdmissionResult,
  AuthDomainOnboardingCompletion,
  AuthDomainOnboardingPendingRequest,
  AuthDomainOnboardingStatus,
  AuthDomainOnboardingTenantSummary,
  AuthTenantDomainAdministration,
  AuthTenantDomainChallengeResult,
  AuthTenantDomainClaim,
  AuthTenantDomainClaimResult,
  AuthTenantDomainClaimStatus,
  AuthTenantDomainDnsChallenge,
  AuthTenantDomainPolicy,
  AuthTenantDomainPolicyUpdate,
  AuthTenantDomainReleaseInput,
  AuthTenantDomainReleaseResult,
  AuthTenantDomainRequestRole,
} from './auth-domain-types';
export type {
  AuthApplicationAdministrationConfig,
  AuthApplicationAdminSdkSurface,
  AuthApplicationOwnershipTransferResult,
  AuthApplicationRoleDescriptor,
  AuthApplicationRoleMutationResult,
  AuthApplicationUser,
  AuthApplicationUserIdentity,
  AuthApplicationUserListParams,
  AuthApplicationUserPage,
  AuthApplicationUserStatus,
} from './auth-application-administration-types';
export type {
  AuthPlatformAddMemberParams,
  AuthPlatformAdministrationConfig,
  AuthPlatformAdminSdkSurface,
  AuthPlatformIssueInvitationParams,
  AuthPlatformRoleSelection,
  AuthPlatformTenant,
  AuthPlatformTenantCreateParams,
  AuthPlatformTenantCreateResult,
  AuthPlatformTenantListParams,
  AuthPlatformTenantOwnershipTransferResult,
  AuthPlatformMutableTenantStatus,
  AuthPlatformTenantPage,
  AuthPlatformTenantStatus,
  AuthPlatformTenantUpdateParams,
  AuthPlatformTenantUpdateResult,
  AuthPlatformUpdateMemberInput,
  AuthPlatformUpdateMemberParams,
} from './auth-platform-administration-types';
export type {
  AuthAuditActorProvenance,
  AuthAuditEvent,
  AuthAuditExport,
  AuthAuditMetadata,
  AuthAuditMetadataValue,
  AuthAuditOutcome,
  AuthAuditPage,
  AuthAuditPruneResult,
  AuthAuditQuery,
  AuthAuditReadScope,
  AuthAuditScopeKind,
  AuthAuditSdkSurface,
} from './auth-audit-types';
export type {
  AuthActionTokenInfo,
  AuthCompletionResult,
  AuthEmailVerificationRequiredResult,
  AuthMfaChallenge,
  AuthMfaChallengeRequiredResult,
  AuthMfaMethod,
  AuthMfaMethodType,
  AuthMfaSetupRequiredResult,
  AuthMfaSetupStartResult,
  AuthMfaSetupVerifyResult,
  AuthPasswordUpdatedResult,
  AuthProfileCompletionRequiredResult,
  AuthPublicConfig,
  AuthSocialProvider,
  AuthSocialLoginResult,
  AuthSocialRegistrationParams,
  AuthSocialRegistrationRequired,
  AuthRegistrationResult,
  AuthRegistrationTenant,
  AuthSessionRecoveryResult,
  AuthSessionResult,
  AuthSessionTransitionOperation,
  AuthSessionTransitionState,
  AuthTenantListResult,
  AuthTenantCreateParams,
  AuthTenantOnboardingRequiredResult,
  AuthTenantSelectionRequiredResult,
  AuthTenantSummary,
  AuthTenantAddMemberParams,
  AuthTenantAdministrationConfig,
  AuthTenantMember,
  AuthTenantMemberIdentity,
  AuthTenantMemberListParams,
  AuthTenantMemberMutationResult,
  AuthTenantMemberPage,
  AuthTenantMembershipStatus,
  AuthTenantOwnershipTransferResult,
  AuthTenantRoleDescriptor,
  AuthTenantUpdateMemberParams,
  AuthTenantAcceptInvitationParams,
  AuthTenantInvitation,
  AuthTenantInvitationAcceptanceResult,
  AuthTenantInvitationInspection,
  AuthTenantInvitationListParams,
  AuthTenantInvitationPage,
  AuthTenantInvitationStatus,
  AuthTenantIssueInvitationParams,
  AuthTenantIssueInvitationResult,
  AuthTenantJoinRequest,
  AuthTenantJoinRequestApprovalPolicy,
  AuthTenantJoinRequestApprovalRole,
  AuthTenantJoinRequestListParams,
  AuthTenantJoinRequestPage,
  AuthTenantJoinRequestRoleSelection,
  AuthTenantJoinRequestStatus,
  AuthTenantDenyJoinRequestParams,
  AuthTenantReviewJoinRequestParams,
  AuthUser,
  AuthUserPropertyConfig,
  RegisterParams,
} from './auth-types';
export type {
  AuthAdminConfig,
  AuthAdminCreateUserParams,
  AuthAdminMfaRequirement,
  AuthAdminMfaResetResult,
  AuthAdminSdkSurface,
  AuthAdminUpdateUserParams,
  AuthAdminUserListParams,
  AuthAdminUserListResult,
  AuthAdminUserMfaStatus,
  AuthAdminUserPage,
  AuthAdminUserPropertyConfig,
} from './auth-admin-types';

export interface AuthAuthorizationScopeLifecycle {
  beginTransition(): void;
  completeTransition(): Promise<void> | void;
  abortTransition(): Promise<void> | void;
  reconcileTransition?(): Promise<void> | void;
  beginRequest(): number;
  assertRequestCurrent(epoch: number): void;
  registerRequestCancellation?(
    epoch: number,
    cancel: () => void,
  ): () => void;
}

export interface AuthClientOptions {
  /** SDK-owned cache/transport barrier for tenant authorization changes. */
  authorizationScopeLifecycle?: AuthAuthorizationScopeLifecycle;
  /** @internal Deterministic browser primitive injection for SDK tests/hosts. */
  browserAuthCoordination?: BrowserAuthCoordinationEnvironment;
  /** Browser authorization hint revalidation interval. Set to 0 to disable polling. */
  authorizationRevalidationIntervalMs?: number;
}

type AuthenticatedTransportResult = { status: number };

const authenticatedResponseScopeAssertions = new WeakMap<Response, () => void>();

/**
 * Manages browser authentication state and delegates route families to focused
 * transports. Access tokens remain in memory; refresh tokens are persisted and
 * rotated by the session controller.
 */
export class AuthClient {
  readonly store: AuthStore;
  /** User, tenant, application, and platform API-key management namespaces. */
  readonly apiKeys: AuthApiKeySdkSurface;
  /** Single/advanced application-role control plane. */
  readonly applicationAdmin: AuthApplicationAdminSdkSurface;
  /** Authorized durable auth/control-plane audit access. */
  readonly audit: AuthAuditSdkSurface;
  /** Protected administration-organization and customer-tenant control plane. */
  readonly platformAdmin: AuthPlatformAdminSdkSurface;
  private readonly session: AuthSessionController;
  private readonly authorizationController: AuthAuthorizationController;
  private readonly account: AuthAccountTransport;
  private readonly social: AuthSocialTransport;
  private readonly actions: AuthActionTransport;
  private readonly mfa: AuthMfaTransport;
  private readonly properties: AuthPropertyTransport;
  /** Global own-profile operations; never an arbitrary user or tenant selector. */
  readonly profile: AuthUserProfileTransport;
  /** Contact proof/change ceremonies; independent from cosmetic profile mutations. */
  readonly contacts: AuthUserContactTransport;
  /** Restricted first-use profile continuation, not an authenticated profile mutation. */
  readonly profileCompletion: AuthUserProfileCompletionTransport;
  /** Staged private profile media; all steps remain in one captured Guardian scope. */
  readonly avatars: AuthUserAvatarTransport;
  private readonly tenants: AuthTenantTransport;
  private readonly tenantAdministration: AuthTenantAdministrationTransport;
  private readonly tenantOnboarding: AuthTenantOnboardingTransport;
  private readonly tenantDomains: AuthTenantDomainTransport;
  private readonly domainOnboarding: AuthDomainOnboardingTransport;
  private readonly admin: AuthAdminTransport;
  private recoveryPromise: Promise<AuthSessionRecoveryResult> | null = null;
  private recoveryAuthorizationRequest: AuthSessionRecoveryRequest | null = null;
  private recoveryAuthorizationRejectedRevision: number | null = null;
  private recoveryAuthorizationRejectedScope: string | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly options: AuthClientOptions = {},
  ) {
    this.session = new AuthSessionController(baseUrl, {
      scopeLifecycle: options.authorizationScopeLifecycle,
      coordination: options.browserAuthCoordination,
    });
    this.store = this.session.store;
    const authorizationTransport = new AuthAuthorizationTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
    });
    this.authorizationController = new AuthAuthorizationController({
      load: (signal) => authorizationTransport.getCurrent(signal),
      readSession: () => ({
        user: this.session.user,
        activeTenant: this.session.activeTenant,
        accessToken: this.session.accessToken,
        isLoading: this.session.isLoading,
        transition: this.session.sessionTransition,
      }),
      subscribeSession: (callback) => this.session.subscribe(callback),
      expireSession: () => {
        if (this.recoveryPromise) {
          this.recoveryAuthorizationRejectedRevision = this.session.revision;
          this.recoveryAuthorizationRejectedScope = this.session.captureAuthorizationScope();
          // Explicit recovery already owns signed-out page-cookie cleanup.
          // Its local expiry receipt must not enqueue a second logout writer.
          this.session.expireSession();
          return;
        }
        const scope = this.session.captureAuthorizationScope();
        void this.session.expireRejectedPageSessionAtRevision(this.session.revision, scope)
          .then((confirmed) => {
            if (confirmed === false) {
              reportAuthClientActionFailure('rejectedSessionPageCleanup',
                new Error('Page-session cleanup was not confirmed'), { codeOnly: true });
            }
          }).catch((cause) => {
            if (this.session.captureAuthorizationScope() === scope) {
              reportAuthClientActionFailure('rejectedSessionPageCleanup', cause, { codeOnly: true });
            }
          });
      },
      revalidateIntervalMs: options.authorizationRevalidationIntervalMs,
    });

    this.social = new AuthSocialTransport(baseUrl, (url, init) => this.fetchWithAuth(url, init));
    this.account = new AuthAccountTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      beginAuthentication: () => this.beginAuthenticationAttempt(),
      failAuthentication: (message, attempt) => {
        attempt.assertCurrent();
        this.session.failAuthentication(message);
      },
      completeAuthentication: (result, attempt) => (
        this.completeAuthenticationAttempt(result, attempt)
      ),
      updateTokens: (accessToken, refreshToken, response) => (
        this.session.updateTokens(
          accessToken,
          refreshToken,
          undefined,
          () => this.assertAuthenticatedResponseCurrent(response),
        )
      ),
    });
    this.apiKeys = new AuthApiKeyTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
    });
    this.actions = new AuthActionTransport({
      baseUrl,
      beginAuthentication: () => this.beginAuthenticationAttempt(),
      failAuthentication: (message, attempt) => {
        attempt.assertCurrent();
        this.session.failAuthentication(message);
      },
      completeAuthentication: (result, attempt) => (
        this.completeAuthenticationAttempt(result, attempt)
      ),
    });
    this.mfa = new AuthMfaTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      optionalAuthenticatedFetch: (url, init) => {
        return this.fetchWithOptionalAuth(url, init);
      },
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
      beginAuthentication: (markLoading) => this.beginAuthenticationAttempt(markLoading),
      failAuthentication: (message, attempt) => {
        attempt.assertCurrent();
        this.session.failAuthentication(message);
      },
      completeAuthentication: (result, attempt) => (
        this.completeAuthenticationAttempt(result, attempt)
      ),
    });
    this.properties = new AuthPropertyTransport({
      baseUrl,
      authorityKey: () => this.authorizationScopeKey,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      patchProperties: (response, values) => {
        this.assertAuthenticatedResponseCurrent(response);
        this.session.patchProperties(values);
      },
      replaceProperties: (response, values) => {
        this.assertAuthenticatedResponseCurrent(response);
        this.session.replaceProperties(values);
      },
      removeProperty: (response, key) => {
        this.assertAuthenticatedResponseCurrent(response);
        this.session.deleteProperty(key);
      },
    });
    this.profile = new AuthUserProfileTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
    });
    this.profileCompletion = new AuthUserProfileCompletionTransport({
      baseUrl, beginAuthentication: loading => this.beginAuthenticationAttempt(loading),
      readContinuation: () => this.authenticationContinuation,
      completeAuthentication: (result, attempt) => this.completeAuthenticationAttempt(result, attempt),
    });
    this.avatars = new AuthUserAvatarTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      assertResponseCurrent: response => this.assertAuthenticatedResponseCurrent(response),
      runScoped: async (operation, signal) => {
        const attempt = this.beginAuthorizationScopeAttempt(), userId = this.user?.userId;
        const composed = composeAuthorizationScopeSignal(signal, attempt.signal);
        try {
          if (!userId || !this.isAuthenticated) throw new DOMException('Avatar scope is unavailable.', 'AbortError');
          attempt.assertCurrent(); composed.signal.throwIfAborted();
          const result = await operation({ userId, signal: composed.signal, assertCurrent: attempt.assertCurrent });
          attempt.assertCurrent(); composed.signal.throwIfAborted(); return result;
        } finally { composed.dispose(); attempt.dispose(); }
      },
    });
    this.contacts = new AuthUserContactTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      assertResponseCurrent: response => this.assertAuthenticatedResponseCurrent(response),
      runEmailCompletion: (request, signal) => this.runScopeChangingOperation(async attempt => {
        const userId = this.user?.userId;
        if (!attempt.signal) throw new DOMException('Contact verification scope is unavailable.', 'AbortError');
        const composed = composeAuthorizationScopeSignal(signal, attempt.signal);
        try {
          attempt.assertCurrent();
          composed.signal.throwIfAborted();
          const result = await request(composed.signal);
          attempt.assertCurrent();
          composed.signal.throwIfAborted();
          if (result.requiresSignIn && userId === result.userId && this.user?.userId === userId) {
            // A token may belong to A while B is signed in. Only the proved
            // owner's unchanged browser family can be intentionally retired.
            attempt.consumeStartingScope();
            await this.logout();
          }
          return result;
        } finally { composed.dispose(); }
      }),
    });
    this.tenants = new AuthTenantTransport({
      baseUrl,
      getRefreshToken: () => {
        const proof = this.session.refreshToken;
        if (!proof && this.session.hasRecoverableSession) {
          throw new AuthClientError('Browser session recovery is pending', 503, 'AUTH_RECOVERY_PENDING', null);
        }
        return proof;
      },
      getRevision: () => this.session.revision,
      runCredentialOperation: (operation) => (
        this.session.runCredentialOperation(operation)
      ),
      commitScopeAuthentication: (result) => (
        this.session.commitScopeAuthentication(result)
      ),
      expireSessionAtRevision: (revision) => (
        this.session.expireSessionAtRevision(revision)
      ),
      beginScopeTransition: (operation) => this.session.beginScopeTransition(operation),
      completeScopeTransition: () => this.session.completeScopeTransition(),
      abortScopeTransition: () => this.session.abortScopeTransition(),
    });
    this.tenantAdministration = new AuthTenantAdministrationTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
      expireSession: (response) => {
        this.assertAuthenticatedResponseCurrent(response);
        this.session.expireSession();
      },
    });
    this.platformAdmin = new AuthPlatformAdministrationTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
      expireSession: (response) => {
        this.assertAuthenticatedResponseCurrent(response);
        this.session.expireSession();
      },
    });
    this.applicationAdmin = new AuthApplicationAdministrationTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
      refreshAuthorization: async (response) => {
        const assertCurrent = () => this.assertAuthenticatedResponseCurrent(response);
        let responseScopeInvalidated = false;
        const consumeResponseScope = () => {
          assertCurrent();
          responseScopeInvalidated = true;
        };
        assertCurrent();
        // The server mutation is already committed. A best-effort refresh
        // gives Sync/ephemeral clients a fresh bearer and reconnect signal;
        // HTTP authority is live even if a transient refresh cannot complete.
        await this.session.refresh(assertCurrent, consumeResponseScope);
        return !responseScopeInvalidated;
      },
    });
    this.audit = new AuthAuditTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
    });
    this.tenantOnboarding = new AuthTenantOnboardingTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      optionalAuthenticatedFetch: (url, init) => this.fetchWithOptionalAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
      beginAuthentication: () => this.beginAuthenticationAttempt(),
      failAuthentication: (message, attempt) => {
        attempt.assertCurrent();
        this.session.failAuthentication(message);
      },
      completeAuthentication: (result, attempt) => (
        this.completeAuthenticationAttempt(result, attempt)
      ),
    });
    this.tenantDomains = new AuthTenantDomainTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
    });
    this.domainOnboarding = new AuthDomainOnboardingTransport({
      baseUrl,
      optionalAuthenticatedFetch: (url, init) => this.fetchWithOptionalAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
    });
    this.admin = new AuthAdminTransport({
      baseUrl,
      authenticatedFetch: (url, init) => this.fetchWithAuth(url, init),
      createResponseError: createAuthClientError,
      assertResponseCurrent: (response) => this.assertAuthenticatedResponseCurrent(response),
      createTimeoutError: () => new AuthClientError(
        'Admin auth request timed out. Check the server and try again.',
        408,
        'ADMIN_REQUEST_TIMEOUT',
        null,
      ),
    });
  }

  get user(): AuthUser | null {
    return this.session.user;
  }

  get isAuthenticated(): boolean {
    return this.session.isAuthenticated;
  }

  get activeTenant(): AuthTenantSummary | null {
    return this.session.activeTenant;
  }

  get isLoading(): boolean {
    return this.session.isLoading;
  }

  get isRestoring(): boolean {
    return this.session.isRestoring;
  }

  get error(): string | null {
    return this.session.error;
  }

  /** In-memory interactive result retained across an authorization remount. */
  get authenticationContinuation(): AuthCompletionResult | null {
    return this.session.authenticationContinuation;
  }

  /** Current authorization-scope transition/recovery phase. */
  get sessionTransition(): AuthSessionTransitionState {
    return this.session.sessionTransition;
  }

  clearAuthenticationContinuation(): void {
    this.session.clearAuthenticationContinuation();
  }

  get accessToken(): string | null {
    return this.session.accessToken;
  }

  /** Retained proof can be retried even before its user loads; not authorization. */
  get hasRecoverableSession(): boolean {
    return this.session.hasRecoverableSession;
  }

  /** @internal Automatic refresh has stopped. Only explicit recovery may retry. */
  /** @internal Deferred before dispatch. Reconnect can use ordinary document restore. */
  get isRefreshDeferredOffline(): boolean {
    return this.session.isRefreshDeferredOffline;
  }

  get requiresRefreshRecovery(): boolean {
    return this.session.requiresRefreshRecovery;
  }

  /** @internal Actual acknowledged page-cookie cleanup for the current anonymous revision. */
  get hasAcknowledgedPageSessionCleanup(): boolean {
    return this.session.hasAcknowledgedPageSessionCleanup;
  }

  /** @internal Opaque browser-local authorization family for UI cache fences. */
  get authorizationScopeKey(): string | null {
    return this.session.authorizationScopeKey;
  }

  /** Last server-validated browser authorization hint, or null while unavailable. */
  get authorization(): AuthAuthorizationSnapshot | null {
    return this.authorizationController.getSnapshot().snapshot;
  }

  /** Observable load/revocation state for the current authorization hint. */
  get authorizationState(): AuthAuthorizationState {
    return this.authorizationController.getSnapshot();
  }

  /** Load the snapshot when absent, otherwise return the current matching value. */
  getAuthorization(): Promise<AuthAuthorizationSnapshot | null> {
    return this.authorizationController.ensureCurrent();
  }

  /** Force a live identity/scope read; callers may bound and cancel their own operation. */
  refreshAuthorization(signal?: AbortSignal): Promise<AuthAuthorizationSnapshot | null> {
    return this.authorizationController.refresh(signal);
  }

  subscribeAuthorization(callback: () => void): () => void {
    return this.authorizationController.subscribe(callback);
  }

  /** @internal Purge a stale same-session authorization hint immediately. */
  invalidateAuthorization(): void {
    this.authorizationController.invalidate();
  }

  login(username: string, password: string): Promise<AuthCompletionResult> {
    return this.account.login(username, password);
  }

  register(params: RegisterParams): Promise<AuthRegistrationResult> {
    return this.account.register(params);
  }

  private beginSocialLoginAttempt() {
    if (this.user || this.hasRecoverableSession || this.isLoading || this.authenticationContinuation) {
      throw new Error('Sign out or finish the current sign-in attempt first.');
    }
    // The enrollment form owns its pending state. Keep it mounted for retry.
    return this.beginAuthenticationAttempt(false);
  }

  async startSocialLogin(provider: AuthSocialProvider, returnTo: string) {
    return runAuthenticationExchange(this.beginSocialLoginAttempt(), async attempt => {
      const result = await this.social.start(provider, returnTo, attempt.signal, { intent: 'login' });
      attempt.assertCurrent();
      return result;
    });
  }

  async finishSocialLogin(provider: AuthSocialProvider, attemptId: string): Promise<AuthSocialLoginResult> {
    return runAuthenticationExchange(this.beginSocialLoginAttempt(), async attempt => {
      const result = await this.social.finish(provider, attemptId, attempt.signal);
      attempt.assertCurrent();
      if ('registrationRequired' in result) return result;
      return this.completeAuthenticationAttempt(result, attempt);
    });
  }

  async registerSocial(provider: AuthSocialProvider, params: AuthSocialRegistrationParams): Promise<AuthRegistrationResult> {
    return runAuthenticationExchange(this.beginSocialLoginAttempt(), async attempt => {
      const result = await this.social.register(provider, params, attempt.signal);
      attempt.assertCurrent();
      return this.completeAuthenticationAttempt(result, attempt);
    });
  }

  private requireSocialActor() {
    if (!this.user || !this.isAuthenticated) {
      throw new AuthClientError('Sign in to manage connected accounts.', 401, 'UNAUTHORIZED', null);
    }
  }

  async listSocialLinks() {
    this.requireSocialActor();
    return this.runAuthorizationScopeOperation(async attempt => {
      const request = new AuthSessionRecoveryRequest();
      const cancel = () => request.cancel();
      attempt.signal.addEventListener('abort', cancel, { once: true });
      try { return await request.run(signal => this.social.list(signal)); }
      finally { attempt.signal.removeEventListener('abort', cancel); }
    });
  }

  async startSocialLink(provider: AuthSocialProvider, returnTo: string, password: string) {
    this.requireSocialActor();
    return this.runOwnedAccountMutation(async (request, lease, assertCurrent) => {
      const result = await new AuthSocialTransport(this.baseUrl, request)
        .start(provider, returnTo, lease.signal, { intent: 'link', password });
      assertCurrent();
      return result;
    });
  }

  async finishSocialLink(provider: AuthSocialProvider, attemptId: string) {
    this.requireSocialActor();
    return this.runOwnedAccountMutation(async (request, lease, assertCurrent) => {
      const result = await new AuthSocialTransport(this.baseUrl, request).finishLink(provider, attemptId, lease.signal);
      assertCurrent();
      return result;
    });
  }

  async unlinkSocialProvider(provider: AuthSocialProvider, password: string) {
    this.requireSocialActor();
    return this.runOwnedAccountMutation(async (request, lease, assertCurrent, consume) => {
      const result = await new AuthSocialTransport(this.baseUrl, request).unlink(provider, password, lease.signal);
      assertCurrent();
      await lease.retireSession(consume);
      return result;
    });
  }

  getConfig(signal?: AbortSignal): Promise<AuthPublicConfig> {
    return this.account.getConfig(signal);
  }

  forgotPassword(email: string, nativeContinuation?: string): Promise<void> {
    return this.account.forgotPassword(email, nativeContinuation);
  }

  resendVerificationEmail(email: string, nativeContinuation?: string): Promise<void> {
    return this.account.resendVerificationEmail(email, nativeContinuation);
  }

  verifyEmail(token: string): Promise<AuthCompletionResult> {
    return this.actions.verifyEmail(token);
  }

  inspectActionToken(token: string, signal?: AbortSignal): Promise<AuthActionTokenInfo> {
    return this.runAuthorizationScopeOperation(attempt => (
      this.actions.inspectActionToken(token, signal ? AbortSignal.any([signal, attempt.signal]) : attempt.signal)
    ));
  }

  resetPassword(token: string, newPassword: string): Promise<AuthCompletionResult> {
    return this.actions.resetPassword(token, newPassword);
  }

  setupPassword(token: string, newPassword: string): Promise<AuthCompletionResult> {
    return this.actions.setupPassword(token, newPassword);
  }

  listMfaMethods(): Promise<{ methods: AuthMfaMethod[]; required: boolean }> {
    return this.mfa.listMfaMethods();
  }

  startMfaSetup(params: {
    setupToken?: string;
    method: AuthMfaMethodType;
    label?: string;
  }): Promise<AuthMfaSetupStartResult> {
    return this.mfa.startMfaSetup(params);
  }

  verifyMfaSetup(params: {
    verificationToken: string;
    code: string;
  }): Promise<AuthMfaSetupVerifyResult> {
    return this.mfa.verifyMfaSetup(params);
  }

  verifyMfaChallenge(params: {
    challengeToken: string;
    code: string;
  }): Promise<AuthCompletionResult> {
    return this.mfa.verifyMfaChallenge(params);
  }

  selectTenant(continuation: string, tenantId: string): Promise<AuthSessionResult> {
    return this.runScopeChangingOperation((attempt) => (
      this.tenants.selectTenant(continuation, tenantId, attempt)
    ));
  }

  listTenants(): Promise<AuthTenantListResult> {
    return this.runAuthorizationScopeOperation((attempt) => (
      this.tenants.listTenants(attempt.signal, attempt.assertCurrent)
    ));
  }

  createTenant(params: AuthTenantCreateParams): Promise<AuthSessionResult> {
    return this.runScopeChangingOperation((attempt) => (
      this.tenants.createTenant(params, attempt)
    ));
  }

  switchTenant(tenantId: string): Promise<AuthSessionResult> {
    return this.runScopeChangingOperation((attempt) => (
      this.tenants.switchTenant(tenantId, attempt)
    ));
  }

  getTenantAdministrationConfig(): Promise<AuthTenantAdministrationConfig> {
    return this.tenantAdministration.getConfig();
  }

  listTenantMembers(
    params: AuthTenantMemberListParams = {},
  ): Promise<AuthTenantMemberPage> {
    return this.tenantAdministration.listMembers(params);
  }

  addTenantMember(
    params: AuthTenantAddMemberParams,
  ): Promise<AuthTenantMemberMutationResult> {
    return this.tenantAdministration.addMember(params);
  }

  updateTenantMember(
    membershipId: string,
    params: AuthTenantUpdateMemberParams,
  ): Promise<AuthTenantMemberMutationResult> {
    return this.tenantAdministration.updateMember(membershipId, params);
  }

  removeTenantMember(membershipId: string): Promise<AuthTenantMemberMutationResult> {
    return this.tenantAdministration.removeMember(membershipId);
  }

  transferTenantOwnership(
    membershipId: string,
  ): Promise<AuthTenantOwnershipTransferResult> {
    return this.tenantAdministration.transferOwnership(membershipId);
  }

  inspectTenantInvitation(token: string): Promise<AuthTenantInvitationInspection> {
    return this.tenantOnboarding.inspectInvitation(token);
  }

  acceptTenantInvitation(
    params: AuthTenantAcceptInvitationParams,
  ): Promise<AuthTenantInvitationAcceptanceResult> {
    return this.tenantOnboarding.acceptInvitation(params);
  }

  submitTenantJoinRequest(
    tenantSlug: string,
    continuation?: string,
  ): Promise<{ submitted: true }> {
    return this.tenantOnboarding.submitJoinRequest({ tenantSlug, continuation });
  }

  listTenantInvitations(
    params: AuthTenantInvitationListParams = {},
  ): Promise<AuthTenantInvitationPage> {
    return this.tenantOnboarding.listInvitations(params);
  }

  issueTenantInvitation(
    params: AuthTenantIssueInvitationParams,
  ): Promise<AuthTenantIssueInvitationResult> {
    return this.tenantOnboarding.issueInvitation(params);
  }

  revokeTenantInvitation(invitationId: string) {
    return this.tenantOnboarding.revokeInvitation(invitationId);
  }

  listTenantJoinRequests(
    params: AuthTenantJoinRequestListParams = {},
  ): Promise<AuthTenantJoinRequestPage> {
    return this.tenantOnboarding.listJoinRequests(params);
  }

  approveTenantJoinRequest(
    joinRequestId: string,
    params: AuthTenantReviewJoinRequestParams,
  ) {
    return this.tenantOnboarding.approveJoinRequest(joinRequestId, params);
  }

  denyTenantJoinRequest(
    joinRequestId: string,
    params: AuthTenantDenyJoinRequestParams,
  ) {
    return this.tenantOnboarding.denyJoinRequest(joinRequestId, params);
  }

  getTenantDomainAdministration(signal?: AbortSignal): Promise<AuthTenantDomainAdministration> {
    return this.tenantDomains.getAdministration(signal);
  }

  createTenantDomainClaim(domain: string): Promise<AuthTenantDomainChallengeResult> {
    return this.tenantDomains.createClaim(domain);
  }

  issueTenantDomainChallenge(
    claimId: string,
    expectedRevision: string,
  ): Promise<AuthTenantDomainChallengeResult> {
    return this.tenantDomains.issueChallenge(claimId, expectedRevision);
  }

  verifyTenantDomainClaim(
    claimId: string,
    expectedRevision: string,
  ): Promise<AuthTenantDomainClaimResult> {
    return this.tenantDomains.verifyClaim(claimId, expectedRevision);
  }

  updateTenantDomainPolicy(
    claimId: string,
    update: AuthTenantDomainPolicyUpdate,
  ): Promise<AuthTenantDomainClaimResult> {
    return this.tenantDomains.updatePolicy(claimId, update);
  }

  releaseTenantDomainClaim(
    claimId: string,
    input: AuthTenantDomainReleaseInput,
  ): Promise<AuthTenantDomainReleaseResult> {
    return this.tenantDomains.releaseClaim(claimId, input);
  }

  startDomainOnboarding(identityContinuation?: string): Promise<{ accepted: true }> {
    return this.domainOnboarding.start(identityContinuation);
  }

  completeDomainOnboarding(proofToken: string): Promise<AuthDomainOnboardingCompletion> {
    return this.domainOnboarding.complete(proofToken);
  }

  admitDomainOnboarding(
    continuation: string,
    identityContinuation?: string,
  ): Promise<AuthDomainOnboardingAdmissionResult> {
    return this.domainOnboarding.admit(continuation, identityContinuation);
  }

  logout(): Promise<void> {
    return this.runScopeChangingOperation((attempt) => (
      this.session.logout(attempt.assertCurrent, attempt.consumeStartingScope)
    ));
  }

  expireSession(): void {
    this.session.expireSession();
  }

  refresh(): Promise<boolean> {
    const attempt = this.beginAuthorizationScopeAttempt();
    let startingScopeConsumed = false;
    const consumeStartingScope = () => {
      attempt.assertCurrent();
      startingScopeConsumed = true;
      attempt.dispose();
    };
    return this.session.refresh(attempt.assertCurrent, consumeStartingScope, attempt.signal)
      .then((result) => {
        if (!startingScopeConsumed) attempt.assertCurrent();
        return result;
      })
      .finally(() => attempt.dispose());
  }

  /**
   * Repair browser/page-session disagreement through real credential rotation,
   * user hydration and live authorization. Transient failure keeps proof and
   * returns safe retry copy; a replaced scope rejects without affecting it.
   */
  recoverSession(): Promise<AuthSessionRecoveryResult> {
    if (this.recoveryPromise) return this.recoveryPromise;
    const pending = this.performSessionRecovery().finally(() => {
      if (this.recoveryPromise === pending) this.recoveryPromise = null;
    });
    this.recoveryPromise = pending;
    return pending;
  }

  private async performSessionRecovery(): Promise<AuthSessionRecoveryResult> {
    this.recoveryAuthorizationRejectedRevision = null;
    this.recoveryAuthorizationRejectedScope = null;
    if (this.session.sessionTransition.phase === 'recovery-required') {
      const scope = this.session.captureAuthorizationScope();
      try {
        await this.session.reconcileSession();
      } catch {
        this.session.assertAuthorizationScopeCurrent(scope);
        return { kind: 'retryable', error: 'Unable to synchronize the browser session. Please retry.' };
      }
      this.session.assertAuthorizationScopeCurrent(scope);
    }
    const recovered = await this.runScopeChangingOperation((attempt) => (
      this.session.recoverSession(attempt.assertCurrent, attempt.consumeStartingScope)
    ));
    if (recovered.kind !== 'authenticated') return recovered;
    const revision = this.session.revision;
    const recoveredScope = this.session.captureAuthorizationScope();
    const attempt = this.beginAuthorizationScopeAttempt();
    const request = new AuthSessionRecoveryRequest();
    this.recoveryAuthorizationRequest = request;
    const cancel = () => request.cancel();
    attempt.signal.addEventListener('abort', cancel, { once: true });
    const unsubscribe = this.session.subscribe(() => {
      try { attempt.assertCurrent(); } catch { request.cancel(); }
    });
    try {
      const snapshot = await request.run((signal) => this.authorizationController.refresh(signal));
      if (this.authorizationState.status === 'revoked'
        || (this.recoveryAuthorizationRejectedRevision !== null
          && this.recoveryAuthorizationRejectedScope === recoveredScope)) {
        // The controller may already have queued this same revision's expiry.
        // Wait for that barrier without testing the intentionally retired scope.
        await this.session.expireSessionAtRevision(this.recoveryAuthorizationRejectedRevision ?? revision);
        if (!this.isAuthenticated && !this.hasRecoverableSession) {
          this.session.assertAuthorizationScopeCurrent(null);
          return { kind: 'signed-out' };
        }
      }
      attempt.assertCurrent();
      if (!snapshot) {
        return { kind: 'retryable', error: 'Unable to verify current access. Please retry.' };
      }
      return { kind: 'authenticated' };
    } catch {
      // Revocation may trigger the controller's revision-fenced expiry before
      // this awaited read settles. That intentional transition cancels its
      // request epoch; wait for its tombstone rather than testing the retired
      // family as though it were an unrelated replacement.
      if (this.authorizationState.status === 'revoked'
        || (this.recoveryAuthorizationRejectedRevision !== null
          && this.recoveryAuthorizationRejectedScope === recoveredScope)) {
        await this.session.expireSessionAtRevision(this.recoveryAuthorizationRejectedRevision ?? revision);
        if (!this.isAuthenticated && !this.hasRecoverableSession) {
          this.session.assertAuthorizationScopeCurrent(null);
          return { kind: 'signed-out' };
        }
      }
      attempt.assertCurrent();
      return { kind: 'retryable', error: 'Unable to verify current access. Please retry.' };
    } finally {
      unsubscribe();
      attempt.signal.removeEventListener('abort', cancel);
      request.cancel();
      if (this.recoveryAuthorizationRequest === request) {
        this.recoveryAuthorizationRequest = null;
        this.recoveryAuthorizationRejectedRevision = null;
        this.recoveryAuthorizationRejectedScope = null;
      }
      attempt.dispose();
    }
  }

  /** Retry a committed transition's local Sync baseline reconciliation. */
  reconcileSession(): Promise<void> {
    return this.session.reconcileSession();
  }

  /**
   * Fence a credential-issuing request to the browser scope in which it
   * started. The final assertion is repeated inside the credential lock by
   * AuthSessionController before any session state can be replaced.
   */
  private beginAuthenticationAttempt(markLoading = true): AuthAuthenticationAttempt {
    const scopeAttempt = this.beginAuthorizationScopeAttempt();
    if (markLoading) this.session.beginAuthentication();
    const assertAuthenticationCurrent = this.session.captureAuthenticationAttempt();
    const attempt: AuthAuthenticationAttempt = {
      ...scopeAttempt,
      assertCurrent() { assertAuthenticationCurrent(); scopeAttempt.assertCurrent(); },
    };
    return {
      ...attempt,
      runCredentialIssuance: async (operation, signal) => {
        const admission = composeAuthorizationScopeSignal(signal, attempt.signal);
        const assertCurrent = () => { admission.signal.throwIfAborted(); attempt.assertCurrent(); };
        try {
          return await this.session.runCredentialIssuance(assertCurrent, async lease => {
            const composed = composeAuthorizationScopeSignal(admission.signal, lease.signal);
            const owned: AuthAuthenticationAttempt = {
              ...attempt, signal: composed.signal, credentialIssuance: lease,
              assertCurrent() { composed.signal.throwIfAborted(); attempt.assertCurrent(); },
            };
            try { return await operation(owned); } finally { composed.dispose(); }
          }, admission.signal);
        } finally { admission.dispose(); }
      },
    };
  }

  private completeAuthenticationAttempt(result: AuthCompletionResult, attempt: AuthAuthenticationAttempt): Promise<AuthCompletionResult> {
    if (!attempt.credentialIssuance) return this.session.completeAuthentication(result, attempt.assertCurrent);
    attempt.assertCurrent();
    // The owned exchange now commits intentionally. Stop its original scope
    // cancellation listener before the purge barrier changes that scope.
    attempt.dispose();
    return attempt.credentialIssuance.completeAuthentication(result, attempt.assertCurrent);
  }

  private async runAuthorizationScopeOperation<T>(
    operation: (attempt: AuthAuthenticationAttempt) => Promise<T>,
  ): Promise<T> {
    const attempt = this.beginAuthorizationScopeAttempt();
    try {
      attempt.assertCurrent();
      const result = await operation(attempt);
      attempt.assertCurrent();
      return result;
    } finally {
      attempt.dispose();
    }
  }

  private async runScopeChangingOperation<T>(
    operation: (attempt: AuthTenantScopeAttempt) => Promise<T>,
  ): Promise<T> {
    const attempt = this.beginAuthorizationScopeAttempt();
    let consumed = false;
    const consumeStartingScope = () => {
      if (consumed) return;
      attempt.assertCurrent();
      // The operation now owns the lifecycle transition, so its preflight
      // request must no longer cancel itself when beginTransition() runs.
      consumed = true;
      attempt.dispose();
    };
    try {
      return await operation({
        signal: attempt.signal,
        assertCurrent: attempt.assertCurrent,
        consumeStartingScope,
      });
    } finally {
      attempt.dispose();
    }
  }

  private beginAuthorizationScopeAttempt(): AuthAuthenticationAttempt {
    const lifecycle = this.options.authorizationScopeLifecycle;
    const epoch = lifecycle?.beginRequest();
    // Raw AuthClient consumers need the same admission fence as the composed
    // SDK. Never issue a new page cookie while owned logout/restore work is
    // waiting on the network; response ordering must not clear a newer login.
    const transition = this.session.sessionTransition;
    if (transition.phase !== 'idle' && transition.phase !== 'recovery-required') {
      throw new Error('[client] Authorization scope is changing; retry after synchronization.');
    }
    const sessionScope = this.session.captureAuthorizationScope();
    const assertCurrent = () => {
      if (epoch !== undefined && lifecycle) lifecycle.assertRequestCurrent(epoch);
      this.session.assertAuthorizationScopeCurrent(sessionScope);
    };
    const controller = new AbortController();
    const unregisterCancellation = epoch !== undefined && lifecycle
      ? lifecycle.registerRequestCancellation?.(epoch, () => {
        try {
          assertCurrent();
        } catch (error) {
          controller.abort(error);
          return;
        }
        controller.abort();
      }) ?? (() => {})
      : () => {};
    let disposed = false;

    return {
      signal: controller.signal,
      assertCurrent,
      dispose() {
        if (disposed) return;
        disposed = true;
        unregisterCancellation();
      },
    };
  }

  private assertAuthenticatedResponseCurrent(response: Response): void {
    authenticatedResponseScopeAssertions.get(response)?.();
  }

  async fetchWithAuth(url: string, init?: RequestInit): Promise<Response> {
    const requestUrl = resolveAuthRequestUrl(this.baseUrl, url);
    const guarded = await this.requestWithAuthTransport(async (
      accessToken,
      assertCurrent,
      authorizationScopeSignal,
    ) => {
      assertCurrent();
      const headers = new Headers(init?.headers);
      if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
      const composed = composeAuthorizationScopeSignal(
        init?.signal,
        authorizationScopeSignal,
      );
      try {
        const response = await fetch(requestUrl, {
          ...init,
          headers,
          signal: composed.signal,
        });
        assertCurrent();
        const scopedResponse = guardResponseAuthorizationScope(response, assertCurrent);
        authenticatedResponseScopeAssertions.set(scopedResponse, assertCurrent);
        return {
          status: response.status,
          response: scopedResponse,
        };
      } finally {
        composed.dispose();
      }
    });
    return guarded.response;
  }

  async fetchWithOptionalAuth(url: string, init?: RequestInit): Promise<Response> {
    const requestUrl = resolveAuthRequestUrl(this.baseUrl, url);
    // A stored refresh proof means this browser is restoring an authenticated
    // scope. Do not race that one active restore and silently downgrade an
    // optional-auth request to anonymous.
    await this.session.waitForActiveRestore();
    const attempt = this.beginAuthorizationScopeAttempt();
    const composed = composeAuthorizationScopeSignal(init?.signal, attempt.signal);

    try {
      attempt.assertCurrent();
      const headers = new Headers(init?.headers);
      if (this.session.accessToken && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${this.session.accessToken}`);
      }
      const response = await fetch(requestUrl, {
        ...init,
        headers,
        signal: composed.signal,
      });
      attempt.assertCurrent();
      const scopedResponse = guardResponseAuthorizationScope(
        response,
        attempt.assertCurrent,
      );
      authenticatedResponseScopeAssertions.set(scopedResponse, attempt.assertCurrent);
      return scopedResponse;
    } finally {
      composed.dispose();
      attempt.dispose();
    }
  }

  /**
   * @internal Run a non-fetch browser transport with the same restoration,
   * refresh, retry, and authorization-scope guarantees as fetchWithAuth().
   */
  async requestWithAuthTransport<T extends AuthenticatedTransportResult>(
    request: (
      accessToken: string | null,
      assertAuthorizationScopeCurrent: () => void,
      authorizationScopeSignal: AbortSignal,
    ) => Promise<T>,
  ): Promise<T> {
    const scopeAttempt = this.beginAuthorizationScopeAttempt();
    const assertCurrent = scopeAttempt.assertCurrent;
    let startingScopeConsumed = false;
    const assertResponseCurrent = () => {
      if (!startingScopeConsumed) assertCurrent();
    };
    const consumeStartingScope = () => {
      assertCurrent();
      startingScopeConsumed = true;
      scopeAttempt.dispose();
    };

    try {
      const result = await this.session.requestWithAuth(async (accessToken) => {
        assertResponseCurrent();
        const attempt = await request(
          accessToken,
          assertResponseCurrent,
          scopeAttempt.signal,
        );
        assertResponseCurrent();
        return attempt;
      }, consumeStartingScope);
      assertResponseCurrent();
      return result;
    } finally {
      scopeAttempt.dispose();
    }
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    return this.runOwnedAccountMutation((authenticatedFetch, lease, assertCurrent) =>
      changePasswordThroughTransport({
        baseUrl: this.baseUrl,
        authenticatedFetch,
        updateTokens: async (accessToken, refreshToken, response) => {
          this.assertAuthenticatedResponseCurrent(response);
          await lease.updateTokens(accessToken, refreshToken, undefined, assertCurrent);
        },
      }, currentPassword, newPassword));
  }

  /** Protect cookie-writing account requests and their local commit under one credential lease. */
  private async runOwnedAccountMutation<T>(operation: (
    authenticatedFetch: (url: string, init?: RequestInit) => Promise<Response>,
    lease: AuthCredentialIssuanceLease,
    assertCurrent: () => void,
    consumeStartingScope: () => void,
  ) => Promise<T>): Promise<T> {
    const attempt = this.beginAuthorizationScopeAttempt();
    let startingScopeConsumed = false;
    const assertCurrent = () => {
      if (!startingScopeConsumed) attempt.assertCurrent();
    };
    const consumeStartingScope = () => {
      attempt.assertCurrent();
      startingScopeConsumed = true;
      attempt.dispose();
    };
    try {
      return await this.session.runCredentialIssuance(assertCurrent, async lease => {
        const ownedSignal = composeAuthorizationScopeSignal(attempt.signal, lease.signal);
        try {
          return await operation(async (url, init) => lease.requestWithAuth(async accessToken => {
            assertCurrent();
            const requestUrl = resolveAuthRequestUrl(this.baseUrl, url);
            const headers = new Headers(init?.headers);
            if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
            const requestSignal = composeAuthorizationScopeSignal(init?.signal, ownedSignal.signal);
            try {
              const response = await fetch(requestUrl, {
                ...init,
                headers,
                signal: requestSignal.signal,
              });
              assertCurrent();
              const scopedResponse = guardResponseAuthorizationScope(response, assertCurrent);
              authenticatedResponseScopeAssertions.set(scopedResponse, assertCurrent);
              return scopedResponse;
            } finally {
              requestSignal.dispose();
            }
          }, consumeStartingScope), lease, assertCurrent, consumeStartingScope);
        } finally {
          ownedSignal.dispose();
        }
      }, attempt.signal);
    } finally {
      attempt.dispose();
    }
  }

  setProperty(key: string, value: unknown): Promise<void> {
    return this.properties.setProperty(key, value);
  }

  getProperty(key: string): Promise<string | null> {
    return this.properties.getProperty(key);
  }

  getProperties(): Promise<Record<string, string>> {
    return this.properties.getProperties();
  }

  deleteProperty(key: string): Promise<void> {
    return this.properties.deleteProperty(key);
  }

  subscribe(callback: () => void): () => void {
    return this.session.subscribe(callback);
  }

  /** @internal Release cross-tab listeners when the SDK client disconnects. */
  dispose(): void {
    this.recoveryAuthorizationRequest?.cancel();
    this.authorizationController.dispose();
    this.session.dispose();
  }

  getAdminConfig(): Promise<AuthAdminConfig> {
    return this.admin.getAdminConfig();
  }

  listAdminUsers(
    params: AuthAdminUserListParams = {},
  ): Promise<AuthAdminUserListResult> {
    return this.admin.listAdminUsers(params);
  }

  getAdminUser(userId: string): Promise<AuthUser> {
    return this.admin.getAdminUser(userId);
  }

  createAdminUser(
    params: AuthAdminCreateUserParams,
  ): Promise<{ user: AuthUser; setupEmailSent: boolean }> {
    return this.admin.createAdminUser(params);
  }

  updateAdminUser(userId: string, params: AuthAdminUpdateUserParams): Promise<AuthUser> {
    return this.admin.updateAdminUser(userId, params);
  }

  setAdminUserProperty(userId: string, key: string, value: unknown): Promise<void> {
    return this.admin.setAdminUserProperty(userId, key, value);
  }

  deleteAdminUserProperty(userId: string, key: string): Promise<void> {
    return this.admin.deleteAdminUserProperty(userId, key);
  }

  deleteAdminUser(userId: string): Promise<void> {
    return this.admin.deleteAdminUser(userId);
  }

  sendAdminSetupEmail(userId: string): Promise<boolean> {
    return this.admin.sendAdminSetupEmail(userId);
  }

  sendAdminPasswordReset(userId: string): Promise<void> {
    return this.admin.sendAdminPasswordReset(userId);
  }

  clearAdminPasswordChangeRequirement(userId: string): Promise<AuthUser> {
    return this.admin.clearAdminPasswordChangeRequirement(userId);
  }

  resetAdminPassword(userId: string, password: string): Promise<void> {
    return this.admin.resetAdminPassword(userId, password);
  }

  suspendAdminUser(userId: string): Promise<AuthUser> {
    return this.admin.suspendAdminUser(userId);
  }

  activateAdminUser(userId: string): Promise<AuthUser> {
    return this.admin.activateAdminUser(userId);
  }

  revokeAdminUserSessions(userId: string): Promise<void> {
    return this.admin.revokeAdminUserSessions(userId);
  }

  getAdminUserMfa(userId: string): Promise<AuthAdminUserMfaStatus> {
    return this.admin.getAdminUserMfa(userId);
  }

  requireAdminUserMfa(userId: string): Promise<AuthUser> {
    return this.admin.requireAdminUserMfa(userId);
  }

  clearAdminUserMfaRequirement(userId: string): Promise<AuthUser> {
    return this.admin.clearAdminUserMfaRequirement(userId);
  }

  resetAdminUserMfa(userId: string): Promise<AuthAdminMfaResetResult> {
    return this.admin.resetAdminUserMfa(userId);
  }

  sendAdminVerificationEmail(userId: string): Promise<void> {
    return this.admin.sendAdminVerificationEmail(userId);
  }

  verifyAdminUserEmail(userId: string): Promise<AuthUser> {
    return this.admin.verifyAdminUserEmail(userId);
  }
}
