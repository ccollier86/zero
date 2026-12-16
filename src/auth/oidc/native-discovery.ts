/** OpenID Connect discovery metadata for Zero native clients. */

/** Announce the verifier separately from enrollment so a pause preserves bound renewals. */
export function buildNativeDiscovery(issuer: string, refreshRecoveryClientIds?: readonly string[]) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    userinfo_endpoint: `${issuer}/oauth/userinfo`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['ES256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['openid', 'profile', 'email', 'phone', 'profile:write', 'contacts:write', 'blog:read', 'blog:write', 'blog:publish', 'messaging:read', 'messaging:write', 'messaging:support'],
    claims_supported: [
      'sub', 'iss', 'aud', 'exp', 'iat', 'nonce', 'name',
      'given_name', 'family_name', 'preferred_username', 'email', 'email_verified',
    ],
    prompt_values_supported: ['none', 'create'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    ...(refreshRecoveryClientIds ? { native_refresh_proof_version: 2 } : {}),
    ...(refreshRecoveryClientIds?.length ? {
      native_refresh_recovery_supported: true,
      native_refresh_recovery_version: 1,
      native_refresh_recovery_client_ids: refreshRecoveryClientIds,
    } : {}),
    zero_tenant_sessions: {
      version: 1,
      list_endpoint: `${issuer}/oauth/tenants`,
      switch_endpoint: `${issuer}/oauth/tenants/switch`,
      proof: 'refresh_token',
    },
  };
}
