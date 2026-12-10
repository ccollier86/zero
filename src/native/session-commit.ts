/** Ordered native-session persistence shared by authorization and refresh. */

import { NativeAuthError } from './errors';
import { supersededOperation } from './lifecycle';
import type { NativeStoredRefreshRecovery, NativeStoredSession, NativeTokenSet } from './oidc-types';
import { revokeNativeRefreshTokenBestEffort } from './best-effort-revocation';
import type { NativeSessionContext } from './session-context';

interface NativeSessionCommitInput {
  context: NativeSessionContext;
  current: () => NativeStoredSession | null;
  replaceCurrent: (session: NativeStoredSession | null) => void;
}

export async function persistNativeRefreshAttempt(
  input: NativeSessionCommitInput,
  previous: NativeStoredSession,
  refreshRecovery: NativeStoredRefreshRecovery,
  generation: number,
): Promise<NativeStoredSession> {
  return input.context.lifecycle.commit(async () => {
    input.context.lifecycle.assertCurrent(generation);
    if (input.current() !== previous) throw supersededOperation();
    const pending = { ...previous, refreshRecovery };
    await input.context.vault.saveSession(pending);
    input.context.lifecycle.assertCurrent(generation);
    input.replaceCurrent(pending);
    return pending;
  });
}

export async function commitNativeSession(
  input: NativeSessionCommitInput,
  tokens: NativeTokenSet,
  identity: NativeStoredSession['identity'],
  generation: number,
  replaceAuthorization = false,
  binding?: NativeStoredRefreshRecovery,
): Promise<void> {
  const stored = storedSession(input.context, tokens, identity, binding);
  const previous = await input.context.lifecycle.commit(async () => {
    input.context.lifecycle.assertCurrent(generation);
    const previous = input.current() ?? await input.context.vault.loadSession();
    input.context.lifecycle.assertCurrent(generation);
    try {
      await input.context.vault.saveSession(stored);
    } catch (error) {
      if (!binding || replaceAuthorization) {
        await clearPartiallyWrittenSession(input.context, stored);
        throw error;
      }
      // A bridge acknowledgement can be lost after the atomic write. Keep the
      // pending predecessor for recovery unless the complete successor is visible.
      const saved = await input.context.vault.loadSession().catch(() => null);
      if (saved?.refreshToken !== stored.refreshToken || saved.subject !== stored.subject
        || saved.issuer !== stored.issuer || saved.clientId !== stored.clientId
        || saved.refreshRecovery?.keyThumbprint !== binding.keyThumbprint
        || saved.refreshRecovery.attemptId !== undefined) {
        throw new NativeAuthError('Could not confirm saved sign-in renewal.', 'NATIVE_REFRESH_RECOVERY_PENDING');
      }
    }
    input.context.lifecycle.assertCurrent(generation);
    const commitGeneration = replaceAuthorization
      ? input.context.lifecycle.supersede()
      : generation;
    input.context.lifecycle.assertCurrent(commitGeneration);
    input.replaceCurrent(stored);
    input.context.state.setAuthenticated(tokens, identity);
    return previous;
  });
  if (replaceAuthorization && previous && previous.refreshToken !== stored.refreshToken) {
    revokeReplaced(input.context, previous);
  }
}

export async function discardNativeSession(
  input: NativeSessionCommitInput,
  previous: NativeStoredSession,
  generation: number,
): Promise<void> {
  await input.context.lifecycle.commit(async () => {
    if (!input.context.lifecycle.isCurrent(generation)) return;
    if (input.current()?.refreshToken === previous.refreshToken) input.replaceCurrent(null);
    const persisted = await input.context.vault.loadSession().catch(() => null);
    if (persisted?.refreshToken === previous.refreshToken) {
      await input.context.vault.clearSession();
    }
  });
}

function storedSession(
  context: NativeSessionContext,
  tokens: NativeTokenSet,
  identity: NativeStoredSession['identity'],
  binding?: NativeStoredRefreshRecovery,
): NativeStoredSession {
  return {
    issuer: context.issuer, clientId: context.clientId, subject: identity.sub,
    refreshToken: tokens.refreshToken, identity,
    activeTenant: tokens.activeTenant ?? null,
    ...(binding ? { refreshRecovery: { keyThumbprint: binding.keyThumbprint } } : {}),
  };
}

function revokeReplaced(context: NativeSessionContext, previous: NativeStoredSession): void {
  revokeNativeRefreshTokenBestEffort({
    metadata: context.metadata, clientId: context.clientId, fetch: context.fetch,
    networkTimeoutMs: context.networkTimeoutMs,
  }, previous.refreshToken, previous.refreshRecovery && {
    signer: context.refreshProof, binding: previous.refreshRecovery,
  });
}

async function clearPartiallyWrittenSession(
  context: NativeSessionContext,
  attempted: NativeStoredSession,
): Promise<void> {
  const persisted = await context.vault.loadSession().catch(() => null);
  if (persisted?.refreshToken === attempted.refreshToken) {
    await context.vault.clearSession().catch(() => undefined);
  }
}
