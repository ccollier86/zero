/** Guardian owns local identity binding, security generations and session completion. */
import type { ReactiveDB } from '../sync/reactive-db';
import { authAuditActorFromContext, authAuditRequestFromRequest } from './auth-audit-service';
import { withAuthCommitAdmission } from './auth-commit-admission';
import { extractAuthContext } from './auth-context';
import { authContextAuthorityFingerprint } from './auth-context-authority';
import { canonicalizeEmail } from './auth-email-identity';
import { completeVerifiedLogin } from './auth-login-service';
import { registerUser, type RegistrationInput } from './auth-registration-service';
import { requireSessionServices, type AuthSessionPluginConfig } from './auth-session-dependencies';
import { expired, socialDigest, type SocialFlow, type SocialResult } from './auth-social-flow';
import type { SocialIdentity, SocialProviderId } from './auth-social-providers';
import { normalizeNativeAuthContinuation } from './native/continuation';
import { AuthError } from './types';

export type SocialConfig = AuthSessionPluginConfig & { social: NonNullable<AuthSessionPluginConfig['social']> };

function conflict() {
  return new AuthError('This identity cannot be connected to this account.', 'SOCIAL_IDENTITY_CONFLICT', 409);
}

/** Fetch exactly the provider subject. A mailbox never selects a login principal. */
function lookup(db: ReactiveDB, identity: SocialIdentity) {
  const row = db.prepare('SELECT user_id FROM _auth_social_identities WHERE provider = ? AND subject = ?')
    .get(identity.provider, identity.subject) as { user_id: string } | null;
  return row?.user_id;
}

function bind(db: ReactiveDB, identity: SocialIdentity, userId: string): void {
  if (db.prepare('INSERT INTO _auth_social_identities(provider, subject, user_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .run(identity.provider, identity.subject, userId, Date.now()).changes !== 1) throw conflict();
}

/** Capture a credential-free proof. Recheck live account and scope inside every mutation. */
export async function socialActor(config: SocialConfig, request: Request) {
  const { store, tokenService } = requireSessionServices(config);
  const auth = await extractAuthContext(request, tokenService);
  const reference = auth?.sessionKind === 'web' && tokenService.captureAuthContextAuthority(auth);
  if (!auth || !reference) throw new AuthError('Sign in again.', 'UNAUTHORIZED', 401);
  const fingerprint = socialDigest(authContextAuthorityFingerprint(auth, store.getProperties(auth.userId)));
  return {
    userId: auth.userId,
    audit(action: 'account.social-linked' | 'account.social-unlinked', provider: SocialProviderId) {
      store.appendControlPlaneAudit({
        action, outcome: 'succeeded', scope: { kind: 'application' },
        actor: authAuditActorFromContext(auth), request: authAuditRequestFromRequest(request),
        target: { type: 'user', id: auth.userId }, metadata: { provider },
      });
    },
    async verify(password?: string) {
      const proof = password && await store.verifyPasswordForAuthentication(auth.userId, password);
      if (!proof || proof.authGeneration !== reference.authGeneration) {
        throw new AuthError('Current password is incorrect.', 'INVALID_CREDENTIALS', 400);
      }
    },
    current(expected = fingerprint) {
      const live = tokenService.resolveAuthContextAuthority(reference);
      if (!live || expected !== fingerprint || socialDigest(authContextAuthorityFingerprint(
        live, store.getProperties(live.userId),
      )) !== fingerprint || store.hasPendingRegistrationProvisioning(live.userId)) throw expired();
      return { fingerprint, email: canonicalizeEmail(live.email), userId: live.userId };
    },
  };
}

/** Only report identities available on this installation. */
export async function listSocialLinks(config: SocialConfig, request: Request) {
  const { userId } = (await socialActor(config, request)).current();
  const linked = config.social.db.prepare('SELECT provider FROM _auth_social_identities WHERE user_id = ?')
    .all(userId) as { provider: SocialProviderId }[];
  return { providers: linked.map(row => row.provider).filter(id => config.social.credentials[id]) };
}

/** Revocation invalidates old provider proofs and every outstanding local session. */
export async function unlinkSocial(
  config: SocialConfig, provider: SocialProviderId, actor: Awaited<ReturnType<typeof socialActor>>,
) {
  const { db } = config.social;
  const { store } = requireSessionServices(config);
  return withAuthCommitAdmission(store, () => db.transaction(() => {
    const { userId } = actor.current();
    const removed = db.prepare('DELETE FROM _auth_social_identities WHERE provider = ? AND user_id = ?')
      .run(provider, userId);
    if (removed.changes !== 1) throw conflict();
    actor.audit('account.social-unlinked', provider);
    store.revokeAllUserTokens(userId);
    return { unlinked: true };
  }));
}

/** Snapshot authority at callback time. A later unlink or reset must invalidate this approval. */
export function socialLoginProof(config: SocialConfig, identity: SocialIdentity) {
  const userId = lookup(config.social.db, identity);
  if (!userId) return;
  const { store } = requireSessionServices(config);
  if (store.hasPendingRegistrationProvisioning(userId)) throw expired();
  return { userId, authGeneration: store.getAuthGeneration(userId) };
}

function requireSignup(config: SocialConfig, result: SocialResult): SocialIdentity {
  const { store } = requireSessionServices(config);
  const { social, registration } = config.getAuthConfig();
  const identity = result.identity;
  if (!identity || result.proof || result.link || lookup(config.social.db, identity)) throw expired();
  if (store.getUserByEmail(identity.email)) {
    throw new AuthError('Sign in with your password and connect this provider in Security.', 'SOCIAL_LINK_REQUIRED', 409);
  }
  if (store.isBootstrapRequired() || !social?.registration || registration.mode !== 'public') {
    throw new AuthError('New accounts are disabled.', 'SOCIAL_SIGNUP_DISABLED', 403);
  }
  return identity;
}

/** Consume exactly once. Keep password hashing, provider I/O and session issuance outside the lock. */
export async function finishSocial(config: SocialConfig, flow: SocialFlow, request: Request) {
  const result = flow.read('ready');
  if (Boolean(result.link) !== request.headers.has('authorization')) throw expired();
  const { store } = requireSessionServices(config);
  const { db } = config.social;
  const actor = result.link && !result.error ? await socialActor(config, request) : undefined;
  const outcome = await withAuthCommitAdmission(store, () => db.transaction(() => {
    const { identity, proof, error, link } = result;
    if (!error && identity && !link && !proof) {
      const { email } = requireSignup(config, result);
      flow.advance('ready', 'signup', result);
      return { registrationRequired: true, email, provider: flow.provider } as const;
    }
    flow.consume('ready');
    if (error || !identity) return { failure: error ?? 'SOCIAL_FAILED' } as const;
    if (link) {
      if (!actor) throw expired();
      const current = actor.current(link);
      if (identity.email !== current.email) throw conflict();
      bind(db, identity, current.userId);
      actor.audit('account.social-linked', flow.provider);
      return { linked: true, provider: flow.provider } as const;
    }
    if (!proof || lookup(db, identity) !== proof.userId
      || store.hasPendingRegistrationProvisioning(proof.userId)
      || store.getAuthGeneration(proof.userId) !== proof.authGeneration) throw expired();
    return { login: proof };
  }));
  if (outcome.failure) {
    const message = outcome.failure === 'SOCIAL_CANCELLED' ? 'Sign-in cancelled.' : 'Could not verify this account.';
    throw new AuthError(message, outcome.failure, 400);
  }
  if (outcome.login) return completeVerifiedLogin(config, outcome.login);
  return outcome;
}

/** Keep the provider mailbox and the exact original native continuation server-bound. */
export function registerSocial(
  config: SocialConfig, flow: SocialFlow, request: Request,
  input: Pick<RegistrationInput, 'username' | 'password' | 'firstName' | 'lastName' | 'mfaEnrollment' | 'nativeContinuation'>,
) {
  const result = flow.read('signup');
  const identity = requireSignup(config, result);
  const redirect = new URL(result.returnTo).searchParams.get('redirect');
  const continuation = normalizeNativeAuthContinuation(redirect);
  if ((input.nativeContinuation !== undefined && !continuation)
    || (continuation && normalizeNativeAuthContinuation(input.nativeContinuation) !== continuation)) {
    throw new AuthError('Invalid native continuation.', 'NATIVE_CONTINUATION_INVALID', 400);
  }
  return registerUser(config, {
    username: input.username, password: input.password, email: identity.email,
    firstName: input.firstName ?? identity.firstName, lastName: input.lastName ?? identity.lastName,
    mfaEnrollment: input.mfaEnrollment, nativeContinuation: continuation ?? undefined,
  }, authAuditRequestFromRequest(request), userId => {
    flow.consume('signup');
    bind(config.social.db, identity, userId);
  });
}
