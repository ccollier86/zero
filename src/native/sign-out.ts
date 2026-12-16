/** Retire the local generation, then revoke the same credential at the issuer. */

import type { ResolvedNativeAuthConfig } from './config';
import { revokeNativeRefreshToken } from './revocation';
import type { NativeAuthRuntime } from './runtime';
import { createOperationSignal, raceWithSignal, runNativeStage } from './abort';
import { isSupersededOperation } from './lifecycle';
import type { NativeLifecycle } from './lifecycle';
import { assertNativeVaultScope } from './session-context';
import { NativeRefreshProof } from './refresh-proof';
import type { NativeVaultStore } from './vault-store';

interface NativeSignOutInput {
  config: ResolvedNativeAuthConfig;
  vault: NativeVaultStore;
  lifecycle: NativeLifecycle;
  active: NativeAuthRuntime | null;
  runtime: () => Promise<NativeAuthRuntime>;
  onLocalCleared: () => void;
}

export async function performNativeSignOut(
  input: NativeSignOutInput,
): Promise<void> {
  const local = await input.lifecycle.commit(async () => {
    let failure: unknown;
    let stored: Awaited<ReturnType<NativeVaultStore['loadSession']>> = null;
    let emptyRevision: string | undefined;
    try {
      const snapshot = await runNativeStage(undefined, () => input.vault.sessionSnapshot(), input.config.networkTimeoutMs);
      stored = snapshot.session;
      if (!stored) emptyRevision = snapshot.revision;
      assertNativeVaultScope(stored, input.config);
    } catch (error) {
      input.active?.sessions.forgetLocal();
      throw error;
    }
    const expected = stored ?? emptyRevision;
    try {
      await runNativeStage(undefined, () => input.active
        ? input.active.sessions.clearLocal(expected)
        : input.vault.clearSession(expected), input.config.networkTimeoutMs);
    } catch (error) {
      failure ??= error;
    }
    if (!isSupersededOperation(failure)) {
      await runNativeStage(undefined, () => input.vault.clearPending(), input.config.networkTimeoutMs)
        .catch(error => { failure ??= error; });
    }
    input.onLocalCleared();
    return { failure, stored };
  });
  let failure = local.failure;
  if (local.stored && !isSupersededOperation(failure)) {
    try {
      const active = input.active ?? await input.runtime();
      const bounded = createOperationSignal(
        undefined, input.config.networkTimeoutMs, 'OIDC revocation timed out.',
      );
      try {
        const binding = local.stored.refreshRecovery;
        const signer = input.config.refreshProofSigner;
        await raceWithSignal(revokeNativeRefreshToken({
          metadata: active.metadata, clientId: input.config.clientId,
          fetch: input.config.fetch,
        }, local.stored.refreshToken, bounded.signal, binding && {
          binding,
          signer: signer && new NativeRefreshProof(signer, input.config.crypto, input.config.now),
        }), bounded.signal);
      } finally {
        bounded.dispose();
      }
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
