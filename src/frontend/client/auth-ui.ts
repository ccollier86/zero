/** Browser-safe Guardian helpers used by source-owned forms. Provider credentials stay on the server. */
export { AUTH_REQUEST_LIMITS } from '../../auth/auth-request-limits';
export { normalizeNativeAuthContinuation } from '../../auth/native/continuation';
export { USER_PROFILE_FIELDS, USER_REGIONAL_FIELDS } from '../../auth/auth-user-profile-types';
export type {
  UpdateUserProfileInput, UserProfileCapabilities, UserProfileField, UserProfileSnapshot, UserSocialLink,
} from '../../auth/auth-user-profile-types';
export type { UserProfileCompletion } from '../../auth/auth-user-profile-completion-types';
export { reportAuthClientActionFailure } from './auth-action-observability';
export { AuthClientError } from './auth-errors';
export { isAuthEmailVerificationRequiredResult, isAuthSessionResult, isAuthSocialProvider } from './auth-types';
export { authApiKeyAuthorizationPhase, useAuthApiKeys, type UseAuthApiKeysOptions } from './auth-api-key-hooks';
export {
  parseTenantSwitcherHandoff, runTenantSwitch, useTenantSwitchPresentation, type TenantSwitcherHandoff,
} from './tenant-switch-presentation';
export type {
  AuthActionTokenInfo, AuthAdminConfig, AuthAdminCreateUserParams, AuthAdminMfaResetResult,
  AuthAdminUpdateUserParams, AuthAdminUserListParams, AuthAdminUserMfaStatus, AuthAdminUserPage,
  AuthAdminUserPropertyConfig, AuthCompletionResult, AuthMfaChallenge, AuthMfaChallengeRequiredResult,
  AuthMfaMethod, AuthMfaMethodType, AuthMfaSetupRequiredResult, AuthMfaSetupStartResult,
  AuthPasswordUpdatedResult, AuthProfileCompletionRequiredResult, AuthPublicConfig, AuthSessionResult,
  AuthSocialLoginResult, AuthSocialProvider, AuthSocialRegistrationParams, AuthSocialRegistrationRequired,
  AuthTenantAdministrationConfig, AuthTenantInvitation, AuthTenantInvitationAcceptanceResult,
  AuthTenantInvitationInspection, AuthTenantInvitationPage, AuthTenantIssueInvitationResult,
  AuthTenantJoinRequest, AuthTenantMember, AuthTenantMembershipStatus, AuthTenantOnboardingRequiredResult,
  AuthTenantReviewJoinRequestParams, AuthTenantRoleDescriptor, AuthTenantSelectionRequiredResult,
  AuthUser, AuthUserPropertyConfig,
} from './auth-client';
