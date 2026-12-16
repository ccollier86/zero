/** Shared nonce negotiation for signed token, tenant and revocation exchanges. */

import { runNativeStage, throwIfAborted } from './abort';
import { NativeAuthError } from './errors';
import type { NativeFetch } from './adapter-types';
import { credentialProofHeader, type NativeCredentialProof } from './refresh-proof';

/** Retry only an explicit challenge from this issuer, with the same operation and a fresh proof. */
export async function signedNativeForm(
  client: { fetch: NativeFetch },
  endpoint: string,
  params: Record<string, string>,
  signal?: AbortSignal,
  proof?: NativeCredentialProof,
) {
  const versionTwo = !!proof?.binding.grantId;
  if (versionTwo) params.refresh_proof_version = '2';
  let response = await requestForm(client, endpoint, params, signal, proof);
  let body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (versionTwo && response.ok) {
    throw new NativeAuthError('Issuer did not challenge the installation proof.', 'OIDC_REFRESH_BINDING_MISMATCH');
  }
  if (versionTwo && response.status === 400 && body?.error === 'use_dpop_nonce') {
    const nonce = response.headers.get('DPoP-Nonce');
    if (nonce && /^[A-Za-z0-9_-]{80,128}$/.test(nonce)) {
      // Exactly one freshly signed retry. Never cache a nonce across endpoints or attempts.
      response = await requestForm(client, endpoint, params, signal, proof, nonce);
      body = await response.json().catch(() => null) as Record<string, unknown> | null;
    }
  }
  return { response, body };
}

/** Recreate the entire signed request to avoid replaying a consumed proof or body. */
async function requestForm(
  client: { fetch: NativeFetch },
  endpoint: string,
  params: Record<string, string>,
  signal?: AbortSignal,
  proof?: NativeCredentialProof,
  nonce?: string,
): Promise<Response> {
  const headers = new Headers({ Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' });
  if (proof) {
    const token = params.refresh_token ?? params.token ?? params.code!;
    const signed = await runNativeStage(signal, stage => credentialProofHeader(proof, endpoint, token, {
      ...(params.refresh_proof_version ? { refresh_proof_version: 2 } : {}),
      ...(nonce ? { nonce } : {}),
      ...(params.refresh_attempt_id ? { refresh_attempt_id: params.refresh_attempt_id } : {}),
      ...(params.tenant_id ? { tenant_id: params.tenant_id } : {}),
    }, stage));
    headers.set('DPoP', signed);
    proof.beforeDispatch?.();
  }
  if (signal) throwIfAborted(signal);
  return client.fetch(endpoint, {
    method: 'POST',
    headers,
    body: new URLSearchParams(params),
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  });
}
