'use client';

import * as React from 'react';
import type { AuthActions, AuthConfigState, AuthState } from '../../frontend/client/auth-hooks';
import { isAuthEmailVerificationRequiredResult, isAuthSessionResult,
  type AuthSocialLoginResult, type AuthSocialProvider, type AuthSocialRegistrationRequired } from '../../frontend/client/auth-types';
import { reportAuthClientActionFailure } from '../../frontend/client/auth-action-observability';
import { getAuthErrorCode } from './auth-error';
import { consumeSocialReturn, socialFailure, socialReturnPath } from './social-browser';
import { SocialEnrollment } from './social-enrollment';
import { SocialLoginGroup, type SocialProvider } from './social-login-group';
import { socialNames, SocialMark } from './social-provider';

interface SocialFormOptions {
  auth: AuthState & AuthActions;
  config: AuthConfigState;
  overrides?: SocialProvider[];
  registration?: boolean;
  error: string | null;
  onError: (message: string | null) => void;
  onSuccess?: () => void;
  onPasswordChangeRequired?: () => void;
  onAccountSuspended?: () => void;
  onEmailVerificationRequired: (email: string) => void;
  className?: string;
}

export function useSocialSignIn({ auth, config, overrides, registration, error, onError, onSuccess,
  onPasswordChangeRequired, onAccountSuspended, onEmailVerificationRequired, className }: SocialFormOptions) {
  const [enrollment, setEnrollment] = React.useState<AuthSocialRegistrationRequired | null>(null);
  const [pending, setPending] = React.useState(false);
  const mounted = React.useRef(false);
  const busy = React.useRef(false);
  const ready = config.status === 'ready' && !config.bootstrapRequired && !config.config?.bootstrap?.required;
  const canEnroll = ready && config.config?.socialRegistration === true && config.config.registration.publicRegistrationEnabled;
  const enabled = !overrides && ready && (!registration || canEnroll)
    ? config.config?.socialProviders : undefined;

  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function perform(action: string, operation: () => Promise<AuthSocialLoginResult | { url: string } | null>) {
    if (busy.current || auth.isLoading || auth.isAuthenticated || !mounted.current) return;
    busy.current = true;
    setPending(true);
    onError(null);
    try {
      const result = await operation();
      if (!result) return;
      if (isAuthSessionResult(result)) {
        // A committed session may intentionally remount the form. Notify its
        // host only for a full session, independently of callback failures.
        try { await onSuccess?.(); } catch (cause) {
          reportAuthClientActionFailure('socialSuccessCallback', cause, { codeOnly: true });
        }
        return;
      }
      if (!mounted.current) return;
      if ('url' in result) {
        location.assign(result.url);
      } else if ('registrationRequired' in result) {
        if (canEnroll) setEnrollment(result);
        else onError('New accounts are closed. Sign in with an existing account.');
      } else {
        setEnrollment(null);
        if (isAuthEmailVerificationRequiredResult(result)) {
          auth.clearAuthenticationContinuation();
          onEmailVerificationRequired(result.user.email);
        }
      }
      // The SDK retains MFA, tenant and required-profile continuations for
      // the same AuthFlowContinuation already rendered by both forms.
    } catch (cause) {
      if (!mounted.current) return;
      const code = getAuthErrorCode(cause);
      if (code === 'PASSWORD_CHANGE_REQUIRED') onPasswordChangeRequired?.();
      if (code === 'ACCOUNT_SUSPENDED') onAccountSuspended?.();
      if (code === 'SOCIAL_EXPIRED' || code === 'SOCIAL_LINK_REQUIRED') setEnrollment(null);
      onError(socialFailure(action, cause));
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }

  React.useEffect(() => {
    if (!enabled?.length || auth.isLoading || auth.isAuthenticated || auth.authenticationContinuation || busy.current) return;
    const result = consumeSocialReturn();
    if (!result || !enabled.includes(result.provider)) return;
    void perform('finishSocialLogin', () => auth.finishSocialLogin(result.provider, result.attemptId));
  }, [enabled, auth.isLoading, auth.isAuthenticated, auth.authenticationContinuation, auth.finishSocialLogin]);

  const providers = overrides ?? enabled?.map((provider: AuthSocialProvider) => ({
    name: provider,
    label: `Continue with ${socialNames[provider]}`,
    icon: <SocialMark provider={provider} />,
    onClick: () => void perform('startSocialLogin', () => auth.startSocialLogin(provider, socialReturnPath())),
  }));
  const buttons = providers?.length ? <SocialLoginGroup providers={providers} stacked={!overrides}
    disabled={!overrides && (pending || auth.isLoading || auth.isAuthenticated)} /> : null;
  const enrollmentForm = enrollment && canEnroll && enabled?.includes(enrollment.provider) && config.config
    ? <SocialEnrollment enrollment={enrollment} config={config.config} pending={pending} error={error}
        className={className} onCancel={() => { setEnrollment(null); onError(null); }}
        onSubmit={params => void perform('registerSocial', () => auth.registerSocial(enrollment.provider, params))} />
    : null;
  return { buttons, pending, enrollmentForm };
}
