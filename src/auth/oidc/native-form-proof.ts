/** Version negotiation shared by native code, refresh, revocation and tenant forms. */

import type { NativeAuthorizationService } from './native-authorization-service';
import { requiredFormField } from './native-form';
import { invalidRefreshProof, type NativeProofTarget } from './native-refresh-proof';

export interface NativeProofInput {
  path: NativeProofTarget;
  grantType?: 'authorization_code' | 'refresh_token';
  credential: string;
  clientId: string;
  tenantId?: string;
}

/** Require explicit agreement between the form, signed version and allowed endpoint fields. */
export function readNativeFormProof(
  service: NativeAuthorizationService,
  request: Request,
  form: URLSearchParams,
  input: NativeProofInput,
) {
  const { grantType, path } = input;
  const attempt = form.has('refresh_attempt_id') ? requiredFormField(form, 'refresh_attempt_id') : undefined;
  if (path !== '/oauth/token' && attempt !== undefined) invalidRefreshProof();
  if (form.has('refresh_proof_version')) {
    if (requiredFormField(form, 'refresh_proof_version') !== '2') invalidRefreshProof();
    return service.readNativeCredentialProof(request, input, 2, attempt);
  }
  if (grantType === 'authorization_code' && (attempt !== undefined || request.headers.has('DPoP'))) {
    invalidRefreshProof();
  }
  if (attempt === undefined && !request.headers.has('DPoP')) return;
  return service.readNativeCredentialProof(request, input, 1, attempt);
}
