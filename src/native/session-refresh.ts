/** One rotating refresh operation with lifecycle-aware failure handling. */

import { NativeAuthError, toNativeAuthError } from './errors';
import { createOperationSignal, runNativeStage, throwIfAborted } from './abort';
import { isSupersededOperation } from './lifecycle';
import { revokeNativeRefreshTokenBestEffort } from './best-effort-revocation';
import type { NativeStoredRefreshRecovery, NativeStoredSession, NativeTokenSet } from './oidc-types';
import { isTerminalRefreshRecoveryFailure, shouldDiscardRefreshSession } from './refresh-failure';
import type { NativeCredentialProof } from './refresh-proof';
import type { NativeSessionContext } from './session-context';
import { requireDurableRefresh } from './refresh-enrollment';
import { refreshNativeTokens } from './token-endpoint';

interface NativeSessionRefreshInput {
  context: NativeSessionContext;
  previous: NativeStoredSession;
  generation: number;
  signal?: AbortSignal;
  saveAttempt: (binding: NativeStoredRefreshRecovery, signal: AbortSignal) => Promise<void>;
  establish: (
    tokens: NativeTokenSet, identity: NativeStoredSession['identity'], binding?: NativeStoredRefreshRecovery,
    signal?: AbortSignal,
  ) => Promise<void>;
  discard: () => Promise<void>;
}

export async function performNativeSessionRefresh(
  input: NativeSessionRefreshInput,
): Promise<string> {
  const { context, previous, generation } = input;
  const advertisedClients = context.metadata.native_refresh_recovery_client_ids;
  const durable = !!context.vault?.transactional;
  const useRecovery = durable || !!previous.refreshRecovery || (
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
      input.signal, context.networkTimeoutMs, 'OIDC refresh timed out.',
    );
    let identity: NativeStoredSession['identity'];
    try {
      throwIfAborted(bounded.signal);
      if (binding?.grantId && !durable) {
        throw new NativeAuthError('Transactional session storage is required.', 'NATIVE_REFRESH_UNSUPPORTED');
      }
      if (durable) requireDurableRefresh(context.metadata, context.clientId, !!binding?.grantId);
      if (useRecovery && !binding?.attemptId) {
        if (!context.refreshProof) {
          throw new NativeAuthError('The installation signing key is unavailable.', 'NATIVE_REFRESH_PROOF_UNAVAILABLE');
        }
        const keyThumbprint = binding?.keyThumbprint
          ?? await runNativeStage(bounded.signal, () => context.refreshProof!.thumbprint());
        binding = {
          keyThumbprint, attemptId: context.refreshProof.attemptId(),
          ...(durable ? { grantId: binding?.grantId ?? context.refreshProof.attemptId() } : {}),
        };
        await runNativeStage(bounded.signal, signal => input.saveAttempt(binding!, signal));
        throwIfAborted(bounded.signal);
      }
      context.lifecycle.assertCurrent(generation);
      const proof: NativeCredentialProof | undefined = binding && {
        signer: context.refreshProof,
        binding,
        beforeDispatch: () => context.lifecycle.assertCurrent(generation),
      };
      tokens = await runNativeStage(
        bounded.signal,
        signal => refreshNativeTokens(context, previous.refreshToken, signal, proof),
        10_000,
      );
      accepted = true;
      if (!tokens.idToken || useRecovery && tokens.refreshToken === previous.refreshToken) {
        throw new NativeAuthError(
          'Refresh response omitted valid session rotation.', 'OIDC_TOKEN_RESPONSE_INVALID',
        );
      }
      const { idToken, accessToken } = tokens;
      identity = await runNativeStage(bounded.signal, () => context.validator.validate({
        token: idToken, accessToken, expectedSubject: previous.subject,
      }));
      await runNativeStage(bounded.signal, signal => input.establish(tokens!, identity, binding, signal));
    } finally {
      bounded.dispose();
    }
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
        // A denied grant cannot authorize even a heartbeat while the OS vault is busy.
        context.state.setError(reported);
        await input.discard().catch(() => undefined);
      } else if (reported.outcome === 'key_lost' || reported.code === 'OIDC_ID_TOKEN_CLOCK_UNVERIFIED') {
        context.state.setError(reported);
      } else context.state.setRefreshError(reported);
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
    'NATIVE_STORAGE_LOCKED', 'NATIVE_REFRESH_KEY_LOST', 'OIDC_TOKEN_USE_DPOP_NONCE',
    'NATIVE_REFRESH_UNSUPPORTED', 'OIDC_ID_TOKEN_CLOCK_UNVERIFIED',
    'OIDC_TOKEN_TEMPORARILY_UNAVAILABLE', 'OIDC_TOKEN_SERVER_ERROR',
  ].includes(error.code)) return error;
  return new NativeAuthError(
    'Could not confirm sign-in renewal. Try again.', 'NATIVE_REFRESH_RECOVERY_PENDING', error.status,
    { retryAfterMs: error.retryAfterMs },
  );
}
