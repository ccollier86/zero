/** Native refresh-family rotation, replay handling, and revocation. */

import { nativeCredentialLifetime, requireNativeLifetime } from './native-credential-lifetime';
import { OBS_CODES } from '../../observability/codes';
import { withAuthCommitAdmission } from '../auth-commit-admission';
import type { NativeRefreshInput, NativeTokenResult } from './native-auth-service-types';
import { tokenResult } from './native-code-exchange';
import type { NativeServiceContext } from './native-service-context';
import type { AuthAuditRequestContext } from '../auth-audit-types';
import { prepareNativeSession } from './native-session-factory';
import { canReceiveTokens, invalidGrant, tokenClient } from './native-service-policy';
import { invalidRefreshProof, type NativeRefreshProof } from './native-refresh-proof';
import { NativeTokenError } from './native-token-error';
import type { NativeSessionRecord } from './native-auth-records';
import { sameNativeAuthority } from './native-tenant-authority';
import { assertNativeProfileCompletion, nativeProfileCompletionError } from './native-profile-completion-admission';

export async function rotateNativeRefresh(
  context: NativeServiceContext,
  input: NativeRefreshInput,
): Promise<NativeTokenResult> {
  const current = context.sessions.get(input.refreshToken);
  if (!current || current.clientId !== input.clientId) invalidGrant();
  const proof = input.refreshProof;
  const recovery = context.config.native.refreshRecovery;
  if (proof?.version === 2 && !proof.nonceVerified) invalidRefreshProof();
  if (current.refreshProofRequired) {
    if (!proof?.attemptHash || proof.thumbprint !== current.refreshKeyThumbprint) invalidRefreshProof();
  } else if (proof && (!proof.attemptHash || !recovery?.clientIds.includes(input.clientId)
    || !context.config.issuer.startsWith('https://'))) {
    invalidRefreshProof();
  }
  if (!proof && (current.consumedAt !== null || current.revokedAt !== null)) {
    await withAuthCommitAdmission(context.users, () => context.sessions.revokeFamily(current.familyId));
    emitRotation(context, current, 'reused');
    invalidGrant();
  }
  if (current.expiresAt <= Date.now() || current.revokedAt !== null) {
    return rejectAuthority();
  }
  // A proof sent after an ordinary legacy rotation cannot enroll that spent credential.
  if (proof && current.consumedAt !== null && !current.refreshProofRequired) invalidGrant();
  if (proof && !recovery) {
    throw new NativeTokenError('temporarily_unavailable', 'Refresh recovery is temporarily unavailable.', 503);
  }

  try {
    tokenClient(context, input.clientId);
  } catch {
    return rejectAuthority();
  }
  const user = context.users.getUserById(current.userId);
  if (!user || !canReceiveTokens(user)) return rejectAuthority();
  assertNativeProfileCompletion(context.tokens, user.userId);
  if (context.requiresMfaAssurance(user.userId) && current.mfaVerifiedAt === null) {
    return rejectAuthority();
  }
  if (context.users.getAuthGeneration(user.userId) !== current.authGeneration) {
    return rejectAuthority();
  }
  const authority = context.authority.resolve(user.userId, current);
  if (!authority) return rejectAuthority();

  const admit = (record: NativeSessionRecord) => {
    tokenClient(context, record.clientId);
    assertNativeProfileCompletion(context.tokens, user.userId);
    const liveUser = context.users.getUserById(user.userId);
    const live = context.authority.resolve(user.userId, record);
    return record.familyId === current.familyId && record.userId === current.userId
      && record.clientId === current.clientId && record.scope === current.scope
      && record.authGeneration === current.authGeneration && record.mfaVerifiedAt === current.mfaVerifiedAt
      && Boolean(liveUser && canReceiveTokens(liveUser))
      && record.expiresAt > Date.now()
      && context.users.getAuthGeneration(user.userId) === record.authGeneration
      && (!context.requiresMfaAssurance(user.userId) || record.mfaVerifiedAt !== null)
      && Boolean(live && sameNativeAuthority(authority.snapshot, live.snapshot));
  };

  // Sign outside the writer. A challenged retry can replace only a still-pending
  // successor, as decided by a fresh transactional read after signing.
  const authorizeOrphan = proof?.version === 2 && recovery?.authorizeFamily
    ? recovery.authorizeOrphan : undefined;
  const challengedRetry = authorizeOrphan && proof?.nonceVerified
    && current.spentRefreshAttempt === proof.attemptHash && context.sessions.mayReplaceOrphan(current);
  const successor = current.consumedAt === null || challengedRetry ? await prepareSuccessor() : undefined;
  if (proof && recovery) {
    const authorizeFamily = recovery.authorizeFamily;
    const result = await withAuthCommitAdmission(context.users, () => context.sessions.rotateRecoverable({
      current, rawToken: input.refreshToken, proof, encryptionKey: recovery.encryptionKey, admit, successor,
      admitOrphan: authorizeOrphan && (record => authorizeOrphan({
        ownerUserId: record.userId, familyId: record.familyId, clientId: record.clientId,
      })),
      admitFamily: authorizeFamily && (record => authorizeFamily({
        ownerUserId: record.userId, familyId: record.familyId, clientId: record.clientId,
      })),
    }));
    switch (result.status) {
      case 'proof-required': return invalidRefreshProof();
      case 'throttled': return refreshThrottled(context, current);
      case 'reused': emitRotation(context, current, 'reused'); return invalidGrant();
      case 'invalid': return invalidGrant();
      case 'rotated':
      case 'recovered':
        emitRotation(context, current, result.status);
        return result.reply;
    }
  }

  if (!successor) invalidGrant();
  const rotated = await withAuthCommitAdmission(context.users, () =>
    context.sessions.rotate(current, successor.session, () => admit(current)));
  if (rotated === 'proof-required') invalidRefreshProof();
  if (rotated === 'throttled') refreshThrottled(context, current);
  if (rotated !== 'rotated') invalidGrant();
  emitRotation(context, current, 'rotated');
  return successor.reply;

  function rejectAuthority(): Promise<never> {
    if (proof) invalidGrant();
    return terminalInvalidGrant(context, current!.familyId);
  }

  async function prepareSuccessor() {
    const record = current!;
    const owner = user!;
    const initialAuthority = authority!;
    if (!proof) {
      const readiness = context.sessions.rotationReadiness(record);
      if (readiness === 'throttled') refreshThrottled(context, record);
      if (readiness === 'exhausted') return terminalInvalidGrant(context, record.familyId);
    }
    const { session, rawRefreshToken } = prepareNativeSession({
      userId: record.userId, clientId: record.clientId, scope: record.scope,
      authGeneration: record.authGeneration, ttlMs: context.config.refreshTtlMs,
      mfaVerifiedAt: record.mfaVerifiedAt, familyId: record.familyId, expiresAt: record.expiresAt,
      rotationCount: record.rotationCount + 1, authority: initialAuthority.snapshot,
      refreshKeyThumbprint: proof?.thumbprint,
    });
    const [accessToken, idToken] = await Promise.all([
      context.tokens.signNativeAccessToken(
        owner, record.clientId, record.scope, record.authGeneration, record.familyId,
        authorizeOrphan ? session.tokenId : undefined,
      ),
      context.tokens.signNativeIdToken(owner, record.clientId, undefined, record.scope),
    ]).catch(error => { throw nativeProfileCompletionError(error); });
    const reply = tokenResult(
      context, accessToken, rawRefreshToken, record.scope, idToken, initialAuthority.activeTenant ?? undefined,
    );
    const lifetime = proof
      ? nativeCredentialLifetime(accessToken, idToken, record.expiresAt)
      : { accessExpiresAt: 0, identityExpiresAt: 0 };
    if (proof) {
      reply.refresh_token_binding = 'dpop-v1';
      reply.expires_in = requireNativeLifetime(lifetime);
    }
    return { session, reply, ...lifetime };
  }
}

/** Round up so a retry cannot arrive before the current device's minimum interval. */
function refreshThrottled(context: NativeServiceContext, session: NativeSessionRecord): never {
  const retryAt = session.createdAt + context.config.native.refreshRotation.minRotationIntervalMs;
  throw new NativeTokenError(
    'temporarily_unavailable', 'Refresh was requested too soon. Retry shortly.',
    429, undefined, undefined, Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)),
  );
}

function emitRotation(context: NativeServiceContext, session: NativeSessionRecord,
  outcome: 'rotated' | 'reused' | 'recovered'): void {
  const codes = {
    rotated: OBS_CODES.AUTH_NATIVE_REFRESH_ROTATED,
    reused: OBS_CODES.AUTH_NATIVE_REFRESH_REUSE,
    recovered: OBS_CODES.AUTH_NATIVE_REFRESH_RECOVERED,
  };
  context.emitCode(codes[outcome], {
    userId: session.userId,
    metadata: { clientId: session.clientId, familyId: session.familyId },
  });
}

async function terminalInvalidGrant(context: NativeServiceContext, familyId: string): Promise<never> {
  await withAuthCommitAdmission(context.users, () => context.sessions.revokeFamily(familyId));
  invalidGrant();
}

export function revokeNativeSession(
  context: NativeServiceContext,
  rawToken: string,
  clientId: string,
  auditRequest?: AuthAuditRequestContext,
  proof?: NativeRefreshProof,
): void {
  const session = context.sessions.get(rawToken);
  if (session?.clientId !== clientId) return;
  // An installation can remove its own session even after the app denies further use.
  if (context.sessions.authorizeRefreshProof(session, proof) !== 'authorized') invalidRefreshProof();
  context.sessions.revokeFamily(session.familyId, (deleted) => {
    context.audit?.append({
      action: 'session.revoked',
      outcome: 'succeeded',
      reason: 'client-revoked',
      scope: session.tenantId
        ? { kind: 'tenant', tenantId: session.tenantId }
        : { kind: 'application' },
      actor: {
        userId: session.userId,
        membershipId: session.membershipId ?? undefined,
        sessionId: session.familyId,
        sessionKind: 'native',
        clientId: session.clientId,
        provenance: 'authenticated-request',
      },
      request: auditRequest,
      target: { type: 'native-session-family', id: session.familyId },
      metadata: { count: deleted },
    });
  });
  context.emitCode(OBS_CODES.AUTH_NATIVE_SESSION_REVOKED, {
    userId: session.userId,
    metadata: { clientId, familyId: session.familyId },
  });
}
