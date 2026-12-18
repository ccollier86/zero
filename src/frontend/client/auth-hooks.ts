/**
 * auth-hooks.ts
 *
 * React hooks for browser auth state and user-owned auth actions. This file
 * owns UI-facing auth state shape only; token transport and backend policy
 * enforcement remain inside AuthClient and server auth plugins.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { InternalClient } from './sdk';
import type {
  AuthActionTokenInfo,
  AuthAdminConfig,
  AuthAdminCreateUserParams,
  AuthAdminMfaRequirement,
  AuthAdminMfaResetResult,
  AuthAdminUpdateUserParams,
  AuthAdminUserMfaStatus,
  AuthAdminUserPropertyConfig,
  AuthAdminUserListParams,
  AuthAdminUserListResult,
  AuthCompletionResult,
  AuthEmailVerificationRequiredResult,
  AuthMfaMethod,
  AuthMfaMethodType,
  AuthMfaSetupStartResult,
  AuthMfaSetupVerifyResult,
  AuthPasswordUpdatedResult,
  AuthSessionResult,
  AuthSessionTransitionState,
  AuthTenantListResult,
  AuthTenantCreateParams,
  AuthTenantOnboardingRequiredResult,
  AuthTenantSelectionRequiredResult,
  AuthTenantSummary,
  AuthPublicConfig,
  AuthSocialProvider,
  AuthSocialLoginResult,
  AuthSocialRegistrationParams,
  AuthSocialRegistrationRequired,
  AuthRegistrationResult,
  AuthRegistrationTenant,
  AuthUserPropertyConfig,
  AuthUser,
  RegisterParams,
} from './auth-client';
import { createAuthDisabledError } from './auth-client';
import {
  getAuthConfigController,
  type AuthConfigClient,
  type AuthConfigSnapshot,
  type AuthConfigStatus,
} from './auth-config-controller';
import { shouldUseSsrFallback, useClientMaybe } from './client-context';
import {
  isAuthorizationScopeCallbackCurrent,
  useAuthorizationScopeBoundary,
} from './authorization-scope-hooks';

export type {
  AuthActionTokenInfo,
  AuthAdminConfig,
  AuthAdminCreateUserParams,
  AuthAdminMfaRequirement,
  AuthAdminMfaResetResult,
  AuthAdminUpdateUserParams,
  AuthAdminUserMfaStatus,
  AuthAdminUserPropertyConfig,
  AuthAdminUserListParams,
  AuthAdminUserListResult,
  AuthCompletionResult,
  AuthEmailVerificationRequiredResult,
  AuthMfaMethod,
  AuthMfaMethodType,
  AuthMfaSetupStartResult,
  AuthMfaSetupVerifyResult,
  AuthPasswordUpdatedResult,
  AuthSessionResult,
  AuthSessionTransitionState,
  AuthTenantListResult,
  AuthTenantCreateParams,
  AuthTenantOnboardingRequiredResult,
  AuthTenantSelectionRequiredResult,
  AuthTenantSummary,
  AuthPublicConfig,
  AuthSocialProvider,
  AuthSocialLoginResult,
  AuthSocialRegistrationParams,
  AuthSocialRegistrationRequired,
  AuthRegistrationResult,
  AuthRegistrationTenant,
  AuthUserPropertyConfig,
  AuthUser,
  RegisterParams,
};
export type { AuthConfigStatus } from './auth-config-controller';

export interface AuthState {
  user: AuthUser | null;
  activeTenant: AuthTenantSummary | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** True only while a persisted browser session is being restored. */
  isRestoring: boolean;
  error: string | null;
  /** Interactive auth result retained while the root scope safely remounts. */
  authenticationContinuation: AuthCompletionResult | null;
  sessionTransition: AuthSessionTransitionState;
}

interface SocialActions {
  startSocialLogin(provider: AuthSocialProvider, returnTo: string): Promise<{ url: string } | null>;
  finishSocialLogin(provider: AuthSocialProvider, attemptId: string): Promise<AuthSocialLoginResult | null>;
  registerSocial(provider: AuthSocialProvider, params: AuthSocialRegistrationParams): Promise<AuthRegistrationResult | null>;
  listSocialLinks(): Promise<{ providers: readonly AuthSocialProvider[] } | null>;
  startSocialLink(provider: AuthSocialProvider, returnTo: string, password: string): Promise<{ url: string } | null>;
  finishSocialLink(provider: AuthSocialProvider, attemptId: string): Promise<{ linked: true; provider: AuthSocialProvider } | null>;
  unlinkSocialProvider(provider: AuthSocialProvider, password: string): Promise<{ unlinked: true } | null>;
}

export interface AuthActions extends SocialActions {
  login: (username: string, password: string) => Promise<AuthCompletionResult | null>;
  register: (params: RegisterParams) => Promise<AuthRegistrationResult | null>;
  getConfig: () => Promise<AuthPublicConfig | null>;
  forgotPassword: (email: string, nativeContinuation?: string) => Promise<void>;
  resendVerificationEmail: (email: string, nativeContinuation?: string) => Promise<void>;
  verifyEmail: (token: string) => Promise<AuthCompletionResult | null>;
  inspectActionToken: (token: string, signal?: AbortSignal) => Promise<AuthActionTokenInfo | null>;
  resetPassword: (token: string, newPassword: string) => Promise<AuthCompletionResult | null>;
  setupPassword: (token: string, newPassword: string) => Promise<AuthCompletionResult | null>;
  listMfaMethods: () => Promise<{ methods: AuthMfaMethod[]; required: boolean } | null>;
  startMfaSetup: (params: {
    setupToken?: string;
    method: AuthMfaMethodType;
    label?: string;
  }) => Promise<AuthMfaSetupStartResult | null>;
  verifyMfaSetup: (params: {
    verificationToken: string;
    code: string;
  }) => Promise<AuthMfaSetupVerifyResult | null>;
  verifyMfaChallenge: (params: {
    challengeToken: string;
    code: string;
  }) => Promise<AuthCompletionResult | null>;
  selectTenant: (continuation: string, tenantId: string) => Promise<AuthSessionResult | null>;
  listTenants: () => Promise<AuthTenantListResult | null>;
  createTenant: (params: AuthTenantCreateParams) => Promise<AuthSessionResult | null>;
  switchTenant: (tenantId: string) => Promise<AuthSessionResult | null>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  reconcileSession: () => Promise<void>;
  clearAuthenticationContinuation: () => void;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  setProperty: (key: string, value: unknown) => Promise<void>;
  getProperty: (key: string) => Promise<string | null>;
  getProperties: () => Promise<Record<string, string>>;
  deleteProperty: (key: string) => Promise<void>;
}

const NOOP_UNSUB = () => {};
const SSR_AUTH_NOOP = async () => {};
const SSR_AUTH_SNAPSHOT = {
  user: null,
  activeTenant: null,
  accessToken: null,
  refreshToken: null,
  isLoading: false as boolean,
  isRestoring: false as boolean,
  error: null,
  authenticationContinuation: null,
  sessionTransition: {
    phase: 'idle' as const,
    operation: null,
    revision: 0,
    recoverable: false,
    error: null,
  },
};

/** SSR-safe no-op defaults for auth hooks. */
const SSR_AUTH_DEFAULTS: AuthState & AuthActions = {
  user: null,
  activeTenant: null,
  isAuthenticated: false,
  isLoading: false,
  isRestoring: false,
  error: null,
  authenticationContinuation: null,
  sessionTransition: SSR_AUTH_SNAPSHOT.sessionTransition,
  login: SSR_AUTH_NOOP as any,
  register: SSR_AUTH_NOOP as any,
  startSocialLogin: async () => null,
  finishSocialLogin: async () => null,
  registerSocial: async () => null,
  listSocialLinks: async () => null,
  startSocialLink: async () => null,
  finishSocialLink: async () => null,
  unlinkSocialProvider: async () => null,
  getConfig: async () => null,
  forgotPassword: SSR_AUTH_NOOP as any,
  resendVerificationEmail: SSR_AUTH_NOOP as any,
  verifyEmail: async () => null,
  inspectActionToken: async () => null,
  resetPassword: async () => null,
  setupPassword: async () => null,
  listMfaMethods: async () => null,
  startMfaSetup: async () => null,
  verifyMfaSetup: async () => null,
  verifyMfaChallenge: async () => null,
  selectTenant: async () => null,
  listTenants: async () => null,
  createTenant: async () => null,
  switchTenant: async () => null,
  logout: SSR_AUTH_NOOP as any,
  refresh: SSR_AUTH_NOOP as any,
  reconcileSession: SSR_AUTH_NOOP as any,
  clearAuthenticationContinuation: () => {},
  changePassword: SSR_AUTH_NOOP as any,
  setProperty: SSR_AUTH_NOOP as any,
  getProperty: async () => null,
  getProperties: async () => ({}),
  deleteProperty: SSR_AUTH_NOOP as any,
};

/**
 * Subscribe to auth state and expose user-facing auth actions.
 *
 * Returns safe unauthenticated defaults during SSR. In the browser, throws the
 * standard auth-disabled error when an auth-only action runs without auth.
 */
export function useAuth(): AuthState & AuthActions {
  const client = useClientMaybe() as InternalClient | null;
  const authClient = client?.auth ?? null;
  const authDisabled = client !== null && authClient === null;
  const authorizationBoundary = useAuthorizationScopeBoundary(client);
  const boundaryKeyRef = useRef(authorizationBoundary.key);
  const boundaryReadyRef = useRef(authorizationBoundary.ready);
  boundaryKeyRef.current = authorizationBoundary.key;
  boundaryReadyRef.current = authorizationBoundary.ready;
  const accountCallbackBoundaryKey = authorizationBoundary.key;
  const assertAccountActionCurrent = useCallback(() => {
    if (!isAuthorizationScopeCallbackCurrent(
      boundaryKeyRef.current,
      boundaryReadyRef.current,
      accountCallbackBoundaryKey,
    )) throw staleAccountOperation();
  }, [accountCallbackBoundaryKey]);
  const runAccountAction = useCallback(async <T,>(operation: () => Promise<T>): Promise<T> => {
    assertAccountActionCurrent();
    try {
      const result = await operation();
      assertAccountActionCurrent();
      return result;
    } catch (cause) {
      assertAccountActionCurrent();
      throw cause;
    }
  }, [assertAccountActionCurrent]);
  const runScopeChangingAction = useCallback(async <T,>(
    operation: () => Promise<T>,
  ): Promise<T> => {
    // Login/logout, continuation completion, refresh reconciliation, and
    // tenant replacement may intentionally change the boundary. They still
    // reject handlers retained from an older boundary before dispatch.
    assertAccountActionCurrent();
    return operation();
  }, [assertAccountActionCurrent]);

  const subscribe = useCallback(
    (cb: () => void) => authClient ? authClient.subscribe(cb) : NOOP_UNSUB,
    [authClient],
  );

  const state = useSyncExternalStore(
    subscribe,
    () => authClient ? authClient.store.getSnapshot().context : SSR_AUTH_SNAPSHOT,
    () => SSR_AUTH_SNAPSHOT,
  );

  const login = useCallback(
    async (username: string, password: string) => {
      if (authClient) return runScopeChangingAction(() => authClient.login(username, password));
      else if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const register = useCallback(
    async (params: RegisterParams) => {
      if (authClient) {
        return runRegistrationWithConfigRefresh(
          authClient,
          () => runScopeChangingAction(() => authClient.register(params)),
        );
      }
      else if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const social = useMemo<SocialActions>(() => {
    const requireAuth = () => {
      if (!authClient) throw createAuthDisabledError();
      return authClient;
    };
    return {
      startSocialLogin: (provider, returnTo) =>
        runAccountAction(() => requireAuth().startSocialLogin(provider, returnTo)),
      finishSocialLogin: (provider, attemptId) =>
        runScopeChangingAction(() => requireAuth().finishSocialLogin(provider, attemptId)),
      registerSocial: (provider, params) => runScopeChangingAction(() =>
        runRegistrationWithConfigRefresh(requireAuth(), () => requireAuth().registerSocial(provider, params))),
      listSocialLinks: () => runAccountAction(() => requireAuth().listSocialLinks()),
      startSocialLink: (provider, returnTo, password) =>
        runAccountAction(() => requireAuth().startSocialLink(provider, returnTo, password)),
      finishSocialLink: (provider, attemptId) => runAccountAction(() => requireAuth().finishSocialLink(provider, attemptId)),
      unlinkSocialProvider: (provider, password) =>
        runScopeChangingAction(() => requireAuth().unlinkSocialProvider(provider, password)),
    };
  }, [authClient, runScopeChangingAction, runAccountAction]);

  const logout = useCallback(
    async () => {
      if (authClient) await runScopeChangingAction(() => authClient.logout());
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const getConfig = useCallback(
    async () => {
      if (authClient) return getAuthConfigController(authClient).refreshOrThrow();
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled],
  );

  const forgotPassword = useCallback(
    async (email: string, nativeContinuation?: string) => {
      if (authClient) await runScopeChangingAction(
        () => authClient.forgotPassword(email, nativeContinuation),
      );
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const resendVerificationEmail = useCallback(
    async (email: string, nativeContinuation?: string) => {
      if (authClient) await runScopeChangingAction(
        () => authClient.resendVerificationEmail(email, nativeContinuation),
      );
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const verifyEmail = useCallback(
    async (token: string) => {
      if (authClient) return runScopeChangingAction(() => authClient.verifyEmail(token));
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const inspectActionToken = useCallback(
    async (token: string, signal?: AbortSignal) => {
      if (authClient) return runAccountAction(() => authClient.inspectActionToken(token, signal));
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runAccountAction],
  );

  const resetPassword = useCallback(
    async (token: string, newPassword: string) => {
      if (authClient) return runScopeChangingAction(
        () => authClient.resetPassword(token, newPassword),
      );
      else if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const setupPassword = useCallback(
    async (token: string, newPassword: string) => {
      if (authClient) return runScopeChangingAction(
        () => authClient.setupPassword(token, newPassword),
      );
      else if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const listMfaMethods = useCallback(
    async () => {
      if (authClient) return runAccountAction(() => authClient.listMfaMethods());
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runAccountAction],
  );

  const startMfaSetup = useCallback(
    async (params: {
      setupToken?: string;
      method: AuthMfaMethodType;
      label?: string;
    }) => {
      if (authClient) return runAccountAction(() => authClient.startMfaSetup(params));
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runAccountAction],
  );

  const verifyMfaSetup = useCallback(
    async (params: {
      verificationToken: string;
      code: string;
    }) => {
      if (authClient) return runScopeChangingAction(() => authClient.verifyMfaSetup(params));
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const verifyMfaChallenge = useCallback(
    async (params: {
      challengeToken: string;
      code: string;
    }) => {
      if (authClient) return runScopeChangingAction(
        () => authClient.verifyMfaChallenge(params),
      );
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const refresh = useCallback(
    async () => {
      if (authClient) await runScopeChangingAction(() => authClient.refresh());
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const reconcileSession = useCallback(
    async () => {
      if (authClient) await runScopeChangingAction(() => authClient.reconcileSession());
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const clearAuthenticationContinuation = useCallback(() => {
    authClient?.clearAuthenticationContinuation();
  }, [authClient]);

  const selectTenant = useCallback(
    async (continuation: string, tenantId: string) => {
      if (authClient) return runScopeChangingAction(
        () => authClient.selectTenant(continuation, tenantId),
      );
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const listTenants = useCallback(
    async () => {
      if (authClient) return runAccountAction(() => authClient.listTenants());
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runAccountAction],
  );

  const createTenant = useCallback(
    async (params: AuthTenantCreateParams) => {
      if (authClient) return runScopeChangingAction(() => authClient.createTenant(params));
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const switchTenant = useCallback(
    async (tenantId: string) => {
      if (authClient) return runScopeChangingAction(() => authClient.switchTenant(tenantId));
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runScopeChangingAction],
  );

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      if (authClient) await runAccountAction(
        () => authClient.changePassword(currentPassword, newPassword),
      );
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runAccountAction],
  );

  const setProperty = useCallback(
    async (key: string, value: unknown) => {
      if (authClient) await runAccountAction(() => authClient.setProperty(key, value));
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runAccountAction],
  );

  const getProperty = useCallback(
    async (key: string) => {
      if (authClient) return runAccountAction(() => authClient.getProperty(key));
      if (authDisabled) throw createAuthDisabledError();
      return null;
    },
    [authClient, authDisabled, runAccountAction],
  );

  const getProperties = useCallback(
    async () => {
      if (authClient) return runAccountAction(() => authClient.getProperties());
      if (authDisabled) throw createAuthDisabledError();
      return {};
    },
    [authClient, authDisabled, runAccountAction],
  );

  const deleteProperty = useCallback(
    async (key: string) => {
      if (authClient) await runAccountAction(() => authClient.deleteProperty(key));
      else if (authDisabled) throw createAuthDisabledError();
    },
    [authClient, authDisabled, runAccountAction],
  );

  if (!authClient && !authDisabled && shouldUseSsrFallback(client, 'useAuth')) {
    return SSR_AUTH_DEFAULTS;
  }

  return {
    user: authorizationBoundary.ready ? state.user : null,
    activeTenant: authorizationBoundary.ready ? state.activeTenant : null,
    isAuthenticated: authorizationBoundary.ready && state.user !== null,
    isLoading: state.isLoading || !authorizationBoundary.ready,
    isRestoring: state.isRestoring,
    error: authorizationBoundary.ready ? state.error : null,
    authenticationContinuation: authorizationBoundary.ready
      ? state.authenticationContinuation
      : null,
    sessionTransition: state.sessionTransition,
    login,
    register,
    ...social,
    getConfig,
    forgotPassword,
    resendVerificationEmail,
    verifyEmail,
    inspectActionToken,
    resetPassword,
    setupPassword,
    listMfaMethods,
    startMfaSetup,
    verifyMfaSetup,
    verifyMfaChallenge,
    selectTenant,
    listTenants,
    createTenant,
    switchTenant,
    logout,
    refresh,
    reconcileSession,
    clearAuthenticationContinuation,
    changePassword,
    setProperty,
    getProperty,
    getProperties,
    deleteProperty,
  };
}

/** @internal Keep successful registration and bootstrap UI policy coherent. */
export async function runRegistrationWithConfigRefresh<T>(
  authClient: AuthConfigClient,
  operation: () => Promise<T>,
): Promise<T> {
  const result = await operation();
  const configController = getAuthConfigController(authClient);
  configController.invalidate();
  // Registration can complete first-admin bootstrap and therefore change
  // public registration policy. Reload best-effort without turning a
  // successful account mutation into a client-visible failure.
  void configController.ensureCurrent();
  return result;
}

export interface AuthConfigState {
  status: AuthConfigStatus;
  config: AuthPublicConfig | null;
  isLoading: boolean;
  error: string | null;
  canRegister: boolean;
  bootstrapRequired: boolean;
  reload: () => Promise<void>;
}

/**
 * Load public auth configuration for auth UI.
 *
 * Mirrors backend registration and user-property policy so login/register
 * surfaces adapt without hard-coding app policy in components.
 */
export function useAuthConfig(): AuthConfigState {
  const client = useClientMaybe() as InternalClient | null;
  const authClient = client?.auth ?? null;
  const authDisabled = client !== null && authClient === null;
  const controller = authClient ? getAuthConfigController(authClient) : null;

  const subscribe = useCallback(
    (callback: () => void) => controller?.subscribe(callback) ?? NOOP_UNSUB,
    [controller],
  );
  const getSnapshot = useCallback(
    () => controller?.getSnapshot()
      ?? (authDisabled ? AUTH_DISABLED_CONFIG_SNAPSHOT : SSR_AUTH_CONFIG_SNAPSHOT),
    [authDisabled, controller],
  );
  const state = useSyncExternalStore(subscribe, getSnapshot, () => SSR_AUTH_CONFIG_SNAPSHOT);

  const reload = useCallback(async () => {
    if (controller) await controller.refresh();
  }, [controller]);

  useEffect(() => {
    if (controller) void controller.ensureCurrent();
  }, [controller]);

  if (shouldUseSsrFallback(client, 'useAuthConfig')) {
    return {
      status: 'unknown',
      config: null,
      isLoading: false,
      error: null,
      canRegister: false,
      bootstrapRequired: false,
      reload,
    };
  }

  const config = state.config;
  return {
    status: state.status,
    config,
    isLoading: state.status === 'unknown' || state.status === 'loading',
    error: state.error,
    canRegister:
      config?.registration.registrationEnabled
      ?? config?.registration.publicRegistrationEnabled
      ?? false,
    bootstrapRequired: config?.registration.bootstrapRequired ?? false,
    reload,
  };
}

const SSR_AUTH_CONFIG_SNAPSHOT: AuthConfigSnapshot = Object.freeze({
  status: 'unknown',
  config: null,
  error: null,
});

const AUTH_DISABLED_CONFIG_SNAPSHOT: AuthConfigSnapshot = Object.freeze({
  status: 'error',
  config: null,
  error: createAuthDisabledError().message,
});

/**
 * Return the current authenticated user, or null when logged out/loading.
 */
export function useCurrentUser(): AuthUser | null {
  const { user } = useAuth();
  return user;
}

/**
 * Require an authenticated user and redirect unauthenticated browsers.
 *
 * This is a UI navigation helper only. Server plugins and policies remain the
 * source of truth for protecting data and routes.
 */
export function useRequireAuth(redirectTo = '/login'): AuthUser | null {
  const { user, isAuthenticated, isLoading } = useAuth();

  useEffect(() => {
    if (!isLoading && !isAuthenticated && typeof window !== 'undefined') {
      window.history.pushState(null, '', redirectTo);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }, [isLoading, isAuthenticated, redirectTo]);

  return user;
}

export interface UseUserPropertyOptions<T> {
  /** Value used when the property is not currently set. */
  defaultValue?: T;
  /** Convert the stored string to the UI value. Defaults to string passthrough. */
  parse?: (value: string | null) => T;
  /** Convert the UI value before sending it to AuthClient. */
  serialize?: (value: T) => unknown;
}

export interface UseUserPropertyResult<T> {
  value: T | null;
  rawValue: string | null;
  isLoading: boolean;
  error: string | null;
  setValue: (value: T) => Promise<void>;
  refresh: () => Promise<void>;
  remove: () => Promise<void>;
}

function parseUserProperty<T>(
  rawValue: string | null,
  defaultValue: T | undefined,
  parse: ((value: string | null) => T) | undefined,
): T | null {
  if (rawValue === null) return defaultValue ?? null;
  if (parse) return parse(rawValue);
  return rawValue as T;
}

/**
 * Read and update one current-user property.
 *
 * This is intended for user-editable app preferences and UI gates backed by
 * the auth property config. It is not an authorization boundary.
 */
export function useUserProperty<T = string>(
  key: string,
  options: UseUserPropertyOptions<T> = {},
): UseUserPropertyResult<T> {
  const auth = useAuth();
  const { defaultValue, parse, serialize } = options;
  const rawValue = auth.user?.properties[key] ?? null;
  const value = useMemo(
    () => parseUserProperty(rawValue, defaultValue, parse),
    [rawValue, defaultValue, parse],
  );

  const setValue = useCallback(
    async (nextValue: T) => {
      await auth.setProperty(key, serialize ? serialize(nextValue) : nextValue);
    },
    [auth.setProperty, key, serialize],
  );

  const refresh = useCallback(
    async () => {
      await auth.getProperty(key);
    },
    [auth.getProperty, key],
  );

  const remove = useCallback(
    async () => {
      await auth.deleteProperty(key);
    },
    [auth.deleteProperty, key],
  );

  return {
    value,
    rawValue,
    isLoading: auth.isLoading,
    error: auth.error,
    setValue,
    refresh,
    remove,
  };
}

function staleAccountOperation(): Error {
  return new Error('The authorization scope changed before the account operation completed.');
}
