/** Negotiate and bind a durable installation to a one-time native code exchange. */

import type { NativeAuthorizationContext } from './authorization-context';
import { assertNativeVaultScope } from './session-context';
import { NativeAuthError } from './errors';
import type { NativeOidcMetadata, NativePendingAuthorization } from './oidc-types';
import { NativeRefreshProof, type NativeCredentialProof } from './refresh-proof';

/** A saved v2 attempt never silently downgrades, even if discovery changes. */
export function requireDurableRefresh(
  metadata: NativeOidcMetadata, clientId: string, existing: boolean,
): void {
  if (metadata.native_refresh_proof_version !== 2 || (!existing && (
    metadata.native_refresh_recovery_version !== 1
    || metadata.native_refresh_recovery_supported === false
    || !Array.isArray(metadata.native_refresh_recovery_client_ids)
    || !metadata.native_refresh_recovery_client_ids.includes(clientId)
  ))) throw unsupported();
}

/** Persist this enrollment in the pending PKCE record before opening the browser. */
export async function prepareEnrollment(
  input: NativeAuthorizationContext,
): Promise<NativePendingAuthorization['enrollment']> {
  const { session, revision } = await input.vault.sessionSnapshot();
  assertNativeVaultScope(session, input.config);
  if (!revision) return;
  requireDurableRefresh(input.metadata, input.config.clientId, false);
  const signer = proofSigner(input);
  return {
    revision,
    binding: {
      keyThumbprint: await signer.thumbprint(),
      attemptId: signer.attemptId(),
      grantId: signer.attemptId(),
    },
  };
}

/** Confirm a cold callback still refers to the same key and committed generation. */
export async function enrollmentProof(
  input: NativeAuthorizationContext,
  pending: NativePendingAuthorization,
  generation: number,
): Promise<NativeCredentialProof | undefined> {
  if (!input.vault.transactional && !pending.enrollment) return;
  requireDurableRefresh(input.metadata, input.config.clientId, false);
  const binding = pending.enrollment?.binding;
  if (!input.vault.transactional || !binding?.grantId || !binding.attemptId
    || !pending.codeVerifier.startsWith(`zr2.${binding.keyThumbprint}.`)
    || (await input.vault.transactional.snapshot()).revision !== pending.enrollment?.revision) {
    throw unsupported();
  }
  return {
    binding,
    signer: proofSigner(input),
    beforeDispatch: () => input.lifecycle.assertCurrent(generation),
  };
}

/** Resolve the host signer without duplicating or exporting its private key. */
function proofSigner({ config }: NativeAuthorizationContext): NativeRefreshProof {
  if (!config.refreshProofSigner) throw unsupported();
  return new NativeRefreshProof(config.refreshProofSigner, config.crypto, config.now);
}

/** Missing negotiation or durable storage must not silently produce an unbound grant. */
function unsupported(): NativeAuthError {
  return new NativeAuthError('Durable sign-in is unavailable.', 'NATIVE_REFRESH_UNSUPPORTED');
}
