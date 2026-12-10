/** One rotating refresh operation with lifecycle-aware failure handling. */

import { NativeAuthError, toNativeAuthError } from './errors';
import { createOperationSignal, raceWithSignal, throwIfAborted } from './abort';
import { isSupersededOperation } from './lifecycle';
import { revokeNativeRefreshTokenBestEffort } from './best-effort-revocation';
import type { NativeStoredRefreshRecovery, NativeStoredSession, NativeTokenSet } from './oidc-types';
import { isTerminalRefreshRecoveryFailure, shouldDiscardRefreshSession } from './refresh-failure';
import type { NativeCredentialProof } from './refresh-proof';
import type { NativeSessionContext } from './session-context';
import { refreshNativeTokens } from './token-endpoint';

interface NativeSessionRefreshInput {
  context: NativeSessionContext;
  previous: NativeStoredSession;
  generation: number;
  saveAttempt: (binding: NativeStoredRefreshRecovery) => Promise<void>;
  establish: (
    tokens: NativeTokenSet, identity: NativeStoredSession['identity'], binding?: NativeStoredRefreshRecovery,
  ) => Promise<void>;
  discard: () => Promise<void>;
}

export async function performNativeSessionRefresh(
  input: NativeSessionRefreshInput,
): Promise<string> {
  const { context, previous, generation } = input;
  const advertisedClients = context.metadata.native_refresh_recovery_client_ids;
  const useRecovery = !!previous.refreshRecovery || (
    !!context.refreshProof && context.metadata.native_refresh_recovery_version === 1
    && context.metadata.native_refresh_recovery_supported !== false
    && (advertisedClients === undefined
      || Array.isArray(advertisedClients) && advertisedClients.includes(context.clientId))
  );
  let binding = previous.refreshRecovery;
  let accepted = false;
  let tokens: NativeTokenSet | null = null;
  try {
    context.lifecycle.assertCurrent(generation);
    const bounded = createOperationSignal(
      undefined, context.networkTimeoutMs, 'OIDC refresh timed out.',
    );
    let identity: NativeStoredSession['identity'];
    try {
      if (useRecovery && !binding?.attemptId) {
        if (!context.refreshProof) {
          throw new NativeAuthError('The installation signing key is unavailable.', 'NATIVE_REFRESH_PROOF_UNAVAILABLE');
        }
        const keyThumbprint = binding?.keyThumbprint
          ?? await raceWithSignal(context.refreshProof.thumbprint(), bounded.signal);
        binding = { keyThumbprint, attemptId: context.refreshProof.attemptId() };
        await input.saveAttempt(binding);
        throwIfAborted(bounded.signal);
      }
      context.lifecycle.assertCurrent(generation);
      const proof: NativeCredentialProof | undefined = binding && {
        signer: context.refreshProof,
        binding,
        beforeDispatch: () => context.lifecycle.assertCurrent(generation),
      };
      tokens = await raceWithSignal(
        refreshNativeTokens(context, previous.refreshToken, bounded.signal, proof),
        bounded.signal,
      );
      accepted = true;
      if (!tokens.idToken || useRecovery && tokens.refreshToken === previous.refreshToken) {
        throw new NativeAuthError(
          'Refresh response omitted valid session rotation.', 'OIDC_TOKEN_RESPONSE_INVALID',
        );
      }
      identity = await raceWithSignal(context.validator.validate({
        token: tokens.idToken,
        accessToken: tokens.accessToken,
        expectedSubject: previous.subject,
      }), bounded.signal);
    } finally {
      bounded.dispose();
    }
    await input.establish(tokens, identity, binding);
  } catch (error) {
    if (!useRecovery && accepted && tokens?.refreshToken) {
      revokeNativeRefreshTokenBestEffort(context, tokens.refreshToken);
    }
    if (isSupersededOperation(error)) throw error;
    const authError = toNativeAuthError(error, 'OIDC_REFRESH_FAILED');
    const discard = useRecovery
      ? isTerminalRefreshRecoveryFailure(authError)
      : shouldDiscardRefreshSession(authError, accepted);
    const reported = useRecovery && !discard ? recoveryFailure(authError) : authError;
    if (context.lifecycle.isCurrent(generation)) {
      if (discard) {
        if (binding && accepted && tokens?.refreshToken) {
          revokeNativeRefreshTokenBestEffort(context, tokens.refreshToken, { signer: context.refreshProof, binding });
        }
        await input.discard();
        if (context.lifecycle.isCurrent(generation)) context.state.setError(reported);
      } else if (useRecovery) context.state.setRefreshError(reported);
      else context.state.setError(reported);
    }
    throw reported;
  }
  context.lifecycle.assertCurrent(generation);
  // The successor is still usable for a later rotation if the returned bearer
  // expired while its response was being verified or committed.
  if (tokens.accessExpiresAt !== undefined && context.state.usableAccessToken(0) === null) {
    const expired = recoveryFailure(new NativeAuthError('The recovered access token expired.', 'OIDC_REFRESH_FAILED'));
    if (context.lifecycle.isCurrent(generation)) context.state.setRefreshError(expired);
    throw expired;
  }
  return tokens.accessToken;
}

function recoveryFailure(error: NativeAuthError): NativeAuthError {
  if ([
    'NATIVE_REFRESH_PROOF_UNAVAILABLE', 'OIDC_TOKEN_INVALID_DPOP_PROOF',
    'OIDC_TOKEN_TEMPORARILY_UNAVAILABLE', 'OIDC_TOKEN_SERVER_ERROR',
  ].includes(error.code)) return error;
  return new NativeAuthError(
    'Could not confirm sign-in renewal. Try again.', 'NATIVE_REFRESH_RECOVERY_PENDING', error.status,
  );
}
