/** RFC 7009 native refresh-token revocation. */

import type { NativeFetch } from './adapter-types';
import { NativeAuthError } from './errors';
import type { NativeOidcMetadata } from './oidc-types';
import { signedNativeForm } from './signed-form';
import type { NativeCredentialProof } from './refresh-proof';

/** Revoke when advertised; local session deletion remains authoritative. */
export async function revokeNativeRefreshToken(
  client: { metadata: NativeOidcMetadata; clientId: string; fetch: NativeFetch },
  refreshToken: string,
  signal?: AbortSignal,
  proof?: NativeCredentialProof,
): Promise<void> {
  if (!client.metadata.revocation_endpoint) return;
  const endpoint = client.metadata.revocation_endpoint;
  const { response } = await signedNativeForm(client, endpoint, {
    token: refreshToken,
    token_type_hint: 'refresh_token',
    client_id: client.clientId,
  }, signal, proof);
  if (!response.ok) {
    throw new NativeAuthError(
      'Session revocation failed.',
      'OIDC_REVOCATION_FAILED',
      response.status,
    );
  }
}
