/** Ordered native-session persistence shared by authorization and refresh. */

import { throwIfAborted, raceWithSignal, runNativeStage } from './abort';
import { NativeApprovalCommitPending, NativeAuthError } from './errors';
import { supersededOperation } from './lifecycle';
import type { NativeStoredRefreshRecovery, NativeStoredSession, NativeTokenSet } from './oidc-types';
import { revokeNativeRefreshTokenBestEffort } from './best-effort-revocation';
import { assertNativeVaultScope, storedSessionMatchesClient, type NativeSessionContext } from './session-context';

interface NativeSessionCommitInput {
  context: NativeSessionContext;
  current: () => NativeStoredSession | null;
  replaceCurrent: (session: NativeStoredSession | null) => void;
  deferApproval: (session: NativeStoredSession, revision: string) => void;
}

export async function persistNativeRefreshAttempt(
  input: NativeSessionCommitInput,
  previous: NativeStoredSession,
  refreshRecovery: NativeStoredRefreshRecovery,
  generation: number,
  signal?: AbortSignal,
): Promise<NativeStoredSession> {
  return input.context.lifecycle.commit(async () => {
    input.context.lifecycle.assertCurrent(generation);
    if (input.current() !== previous) throw supersededOperation();
    const pending = { ...previous, refreshRecovery };
    if (signal) throwIfAborted(signal);
    await input.context.vault.saveSession(pending, previous, signal);
    if (signal) throwIfAborted(signal);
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
  signal?: AbortSignal,
  authorizationRevision?: string,
): Promise<void> {
  const stored = storedSession(input.context, tokens, identity, binding);
  const previous = await input.context.lifecycle.commit(async () => {
    input.context.lifecycle.assertCurrent(generation);
    if (signal) throwIfAborted(signal);
    const cached = authorizationRevision === undefined ? input.current() : undefined;
    const load = () => input.context.vault.loadSession();
    const previous = cached ?? await (signal ? raceWithSignal(load(), signal) : load());
    input.context.lifecycle.assertCurrent(generation);
    assertNativeVaultScope(previous, input.context);
    try {
      if (signal) throwIfAborted(signal);
      await input.context.vault.saveSession(stored, authorizationRevision ?? previous ?? undefined, signal);
      if (authorizationRevision !== undefined
        && (signal?.aborted || !input.context.lifecycle.isCurrent(generation))) {
        throw new NativeApprovalCommitPending();
      }
      if (signal) throwIfAborted(signal);
    } catch (error) {
      if (authorizationRevision !== undefined && error instanceof NativeApprovalCommitPending) {
        // Fence stale sign-out before releasing the lifecycle queue.
        input.deferApproval(stored, authorizationRevision);
        throw error;
      }
      // The next lock owner re-reads committed storage after any uncertain CAS.
      if (input.context.vault.transactional || signal?.aborted) throw error;
      if (!binding || replaceAuthorization) {
        await clearPartiallyWrittenSession(input.context, stored, generation, signal);
        throw error;
      }
      // A bridge acknowledgement can be lost after the atomic write. Keep the
      // pending predecessor for recovery unless the complete successor is visible.
      const saved = await runNativeStage(signal, () => input.context.vault.loadSession(),
        Math.min(5_000, input.context.networkTimeoutMs)).catch(() => null);
      if (saved?.refreshToken !== stored.refreshToken || saved.subject !== stored.subject
        || saved.issuer !== stored.issuer || saved.clientId !== stored.clientId
        || saved.refreshRecovery?.keyThumbprint !== binding.keyThumbprint
        || saved.refreshRecovery.attemptId !== undefined) {
        throw new NativeAuthError('Could not confirm saved sign-in renewal.', 'NATIVE_REFRESH_RECOVERY_PENDING');
      }
    }
    if (signal) throwIfAborted(signal);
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

/** Retire this generation immediately and bound cleanup within the lifecycle queue. */
export async function discardNativeSession(
  input: NativeSessionCommitInput,
  previous: NativeStoredSession,
  generation: number,
  signal?: AbortSignal,
): Promise<void> {
  const { lifecycle, vault, networkTimeoutMs } = input.context;
  const limit = Math.min(5_000, networkTimeoutMs);
  await lifecycle.commit(async () => {
    if (!lifecycle.isCurrent(generation)) return;
    if (input.current()?.refreshToken === previous.refreshToken) input.replaceCurrent(null);
    const persisted = await runNativeStage(signal, () => vault.loadSession(), limit);
    if (!lifecycle.isCurrent(generation) || persisted?.refreshToken !== previous.refreshToken) return;
    assertNativeVaultScope(persisted, input.context);
    await runNativeStage(signal, stage => vault.clearSession(persisted, stage), limit);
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
    ...(binding ? { refreshRecovery: {
      keyThumbprint: binding.keyThumbprint,
      ...(binding.grantId ? { grantId: binding.grantId } : {}),
    } } : {}),
  };
}

function revokeReplaced(context: NativeSessionContext, previous: NativeStoredSession): void {
  if (!storedSessionMatchesClient(previous, context.issuer, context.clientId)) return;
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
  generation: number,
  signal?: AbortSignal,
): Promise<void> {
  const limit = Math.min(5_000, context.networkTimeoutMs);
  const persisted = await runNativeStage(signal, () => context.vault.loadSession(), limit).catch(() => null);
  if (context.lifecycle.isCurrent(generation) && persisted?.refreshToken === attempted.refreshToken
    && storedSessionMatchesClient(persisted, context.issuer, context.clientId)) {
    await runNativeStage(signal, stage => context.vault.clearSession(persisted, stage), limit).catch(() => undefined);
  }
}
