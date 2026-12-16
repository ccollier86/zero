/** Dependencies needed for session restoration and refresh rotation. */

import { NativeAuthError } from './errors';
import type { NativeFetch } from './adapter-types';
import type { NativeIdTokenValidator } from './id-token';
import type { NativeLifecycle } from './lifecycle';
import type { NativeOidcMetadata, NativeStoredSession } from './oidc-types';
import type { NativeRefreshProof } from './refresh-proof';
import type { NativeAuthStateStore } from './state-store';
import type { NativeVaultStore } from './vault-store';

export interface NativeSessionContext {
  metadata: NativeOidcMetadata;
  issuer: string;
  clientId: string;
  fetch: NativeFetch;
  vault: NativeVaultStore;
  state: NativeAuthStateStore;
  validator: NativeIdTokenValidator;
  lifecycle: NativeLifecycle;
  networkTimeoutMs: number;
  refreshProof?: NativeRefreshProof;
}

export function storedSessionMatchesClient(
  session: NativeStoredSession,
  issuer: string,
  clientId: string,
): boolean {
  return session.issuer === issuer && session.clientId === clientId
    && session.subject === session.identity.sub && session.identity.iss === issuer;
}

/** Never overwrite a stored identity or send a credential to a different provider. */
export function assertNativeVaultScope(
  session: NativeStoredSession | null,
  target: { issuer: string; clientId: string },
): void {
  if (session && !storedSessionMatchesClient(session, target.issuer, target.clientId)) {
    throw new NativeAuthError('The secure vault belongs to another sign-in.', 'NATIVE_VAULT_SCOPE_MISMATCH');
  }
}
