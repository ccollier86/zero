/** Authorization-code verification and atomic native session creation. */

import { nativeCredentialLifetime, requireNativeLifetime } from './native-credential-lifetime';
import { assistedBindingForExchange } from './assisted-device-grant';
import { OBS_CODES } from '../../observability/codes';
import { withAuthCommitAdmission } from '../auth-commit-admission';
import { verifyPkceS256 } from '../native';
import { invalidRefreshProof } from './native-refresh-proof';
import type { NativeCodeExchangeInput, NativeTokenResult } from './native-auth-service-types';
import type { NativeServiceContext } from './native-service-context';
import { prepareNativeSession } from './native-session-factory';
import { canReceiveTokens, invalidGrant, tokenClient } from './native-service-policy';
import { sameNativeAuthority } from './native-tenant-authority';
import { assertNativeProfileCompletion, nativeProfileCompletionError } from './native-profile-completion-admission';

export async function exchangeNativeCode(
  context: NativeServiceContext,
  input: NativeCodeExchangeInput
): Promise<NativeTokenResult> {
  const code = context.codes.get(input.code);
  if (!code || code.consumedAt !== null || code.expiresAt <= Date.now()) invalidGrant();
  if (code.clientId !== input.clientId || code.redirectUri !== input.redirectUri) invalidGrant();
  if (!await verifyPkceS256(input.codeVerifier, code.codeChallenge)) invalidGrant();
  tokenClient(context, input.clientId);
  // S256 commits the installation key before approval. A gateway stripping
  // every DPoP field cannot turn this approved exchange into a bearer family.
  const proof = input.refreshProof;
  const installation = /^zr2\.([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/.exec(input.codeVerifier);
  if (installation || proof) {
    if (!installation || !proof || proof.version !== 2 || !proof.nonceVerified || !proof.attemptHash
      || proof.thumbprint !== installation[1]
      || !context.config.issuer.startsWith('https://')
      || !context.config.native.refreshRecovery?.clientIds.includes(code.clientId)) invalidRefreshProof();
  }

  const user = context.users.getUserById(code.userId);
  if (!user || !canReceiveTokens(user)) invalidGrant();
  assertNativeProfileCompletion(context.tokens, user.userId);
  if (context.users.getAuthGeneration(user.userId) !== code.authGeneration) invalidGrant();
  if (context.requiresMfaAssurance(user.userId) && code.mfaVerifiedAt === null) {
    invalidGrant();
  }
  const authority = context.authority.resolve(user.userId, code);
  if (!authority) invalidGrant();
  const assisted = assistedBindingForExchange(context, code.clientId, code.requestId);
  if (assisted && user.role !== 'user') invalidGrant();
  const prepared = prepareNativeSession({
    userId: user.userId, clientId: code.clientId, scope: code.scope,
    authGeneration: code.authGeneration, ttlMs: context.config.refreshTtlMs,
    mfaVerifiedAt: code.mfaVerifiedAt,
    authority: authority.snapshot,
    refreshKeyThumbprint: proof?.thumbprint,
  });
  const [accessToken, idToken] = await Promise.all([
    context.tokens.signNativeAccessToken(
      user, code.clientId, code.scope, code.authGeneration, prepared.session.familyId,
    ),
    context.tokens.signNativeIdToken(user, code.clientId, code.nonce, code.scope),
  ]).catch(error => { throw nativeProfileCompletionError(error); });
  if (context.users.getAuthGeneration(user.userId) !== code.authGeneration) invalidGrant();
  const stillCurrent = context.authority.resolve(user.userId, code);
  if (!stillCurrent
    || !sameNativeAuthority(authority.snapshot, stillCurrent.snapshot)) invalidGrant();
  const lifetime = proof && nativeCredentialLifetime(accessToken, idToken, prepared.session.expiresAt);
  const committed = await withAuthCommitAdmission(context.users, () => context.sessions.consumeCodeAndInsert(
    () => context.codes.consume(code.codeId),
    prepared.session,
    () => {
      if (lifetime) requireNativeLifetime(lifetime);
      tokenClient(context, code.clientId);
      assertNativeProfileCompletion(context.tokens, user.userId);
      const liveUser = context.users.getUserById(user.userId);
      const live = context.authority.resolve(user.userId, code);
      return Boolean(liveUser && canReceiveTokens(liveUser) && (!assisted || liveUser.role === 'user'))
        && context.users.getAuthGeneration(user.userId) === code.authGeneration
        && (!context.requiresMfaAssurance(user.userId)
          || code.mfaVerifiedAt !== null)
        && Boolean(live && sameNativeAuthority(authority.snapshot, live.snapshot));
    },
    proof,
  ));
  if (!committed) invalidGrant();
  if (assisted) {
    try {
      const bound: unknown = assisted.bind({
        pairingId: assisted.pairingId, ownerUserId: user.userId,
        familyId: prepared.session.familyId, clientId: code.clientId,
      });
      if (bound !== undefined) throw Error('Expected synchronous device binding.');
    } catch {
      context.sessions.revokeFamily(prepared.session.familyId);
      invalidGrant();
    }
  }
  context.emitCode(OBS_CODES.AUTH_NATIVE_CODE_EXCHANGED, {
    userId: user.userId,
    metadata: { clientId: code.clientId, familyId: prepared.session.familyId },
  });
  const result = tokenResult(
    context,
    accessToken,
    prepared.rawRefreshToken,
    code.scope,
    idToken,
    authority.activeTenant ?? undefined,
  );
  if (lifetime) {
    result.refresh_token_binding = 'dpop-v1';
    result.expires_in = requireNativeLifetime(lifetime);
  }
  return result;
}

export function tokenResult(
  context: NativeServiceContext,
  accessToken: string,
  refreshToken: string,
  scope: string,
  idToken?: string,
  activeTenant?: import('./native-tenant-authority').NativeActiveTenant,
): NativeTokenResult {
  return {
    access_token: accessToken, token_type: 'Bearer',
    expires_in: context.tokens.getAccessTokenTTLSeconds(),
    refresh_token: refreshToken, id_token: idToken, scope,
    ...(activeTenant ? { active_tenant: activeTenant } : {}),
  };
}
