/** The public return marker identifies the provider and attempt. Only the HttpOnly cookie proves ownership. */
import { isAuthSocialProvider, type AuthSocialProvider } from '../../frontend/client/auth-types';
import { reportAuthClientActionFailure } from '../../frontend/client/auth-action-observability';
import { getAuthErrorCode } from './auth-error';

export function socialReturnPath() {
  return location.pathname + location.search + location.hash;
}

/** Consume before any await so re-renders, strict effects and history cannot replay the callback. */
export function consumeSocialReturn(): { provider: AuthSocialProvider; attemptId: string } | null {
  const url = new URL(location.href);
  const values = url.searchParams.getAll('zero_social');
  if (!values.length) return null;
  url.searchParams.delete('zero_social');
  history.replaceState(history.state, '', url.href);
  const [provider, attemptId, ...extra] = values[0]!.split('.');
  return values.length === 1 && !extra.length && isAuthSocialProvider(provider)
    && attemptId && /^[A-Za-z0-9_-]{43}$/.test(attemptId) ? { provider, attemptId } : null;
}

export function socialFailure(action: string, cause: unknown) {
  reportAuthClientActionFailure(action, cause, { codeOnly: true });
  switch (getAuthErrorCode(cause)) {
    case 'SOCIAL_LINK_REQUIRED': return 'Sign in with your password first. Then connect this provider in Account security.';
    case 'SOCIAL_SIGNUP_DISABLED':
    case 'REGISTRATION_DISABLED': return 'New accounts are closed. Sign in with an existing account.';
    case 'SOCIAL_IDENTITY_CONFLICT': return 'Choose an unlinked provider account with the same verified email as this account.';
    case 'EMAIL_VERIFICATION_REQUIRED': return 'Verify your email with the link in your inbox before signing in.';
    case 'SOCIAL_BUSY': return 'Sign-in is busy. Wait a moment and try again.';
    case 'SOCIAL_EXPIRED': return 'This sign-in request expired. Start again.';
    case 'SOCIAL_CANCELLED': return 'You cancelled the request. You can try again.';
    case 'SOCIAL_FAILED': return 'We couldn’t verify that account. Check the email with your provider and try again.';
    case 'INVALID_CREDENTIALS': return 'Check your current password and try again.';
    case 'ACCOUNT_SUSPENDED': return 'This account is suspended. Contact an administrator.';
    case 'PASSWORD_CHANGE_REQUIRED': return 'Reset your password before signing in.';
    case 'DUPLICATE_USERNAME': return 'That username is already in use. Choose another.';
    case 'NATIVE_CONTINUATION_INVALID': return 'Return to the app and start sign-in again.';
    case 'UNAUTHORIZED': return 'Sign in again to manage your connections.';
    case 'AUTH_RATE_LIMITED': return 'Too many attempts. Wait a moment before trying again.';
    default: return 'We couldn’t confirm this request. Check your account before trying again.';
  }
}
