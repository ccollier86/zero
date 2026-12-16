/** Public-client authorization-code, refresh, and revocation requests. */

import { signedNativeForm } from './signed-form';
import type { NativeFetch } from './adapter-types';
import { NativeAuthError } from './errors';
import type { NativeOidcMetadata, NativeTokenSet } from './oidc-types';
import type { NativeTenantListResult, NativeTenantSummary } from './client-types';
import type { NativeCredentialProof } from './refresh-proof';

interface TokenClient {
  metadata: NativeOidcMetadata;
  clientId: string;
  fetch: NativeFetch;
}

/** Exchange a one-time authorization code without a client secret. */
export async function exchangeAuthorizationCode(
  client: TokenClient,
  input: { code: string; redirectUri: string; codeVerifier: string; signal?: AbortSignal },
  proof?: NativeCredentialProof,
): Promise<NativeTokenSet> {
  const tokens = await requestTokens(client, {
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
    client_id: client.clientId,
    ...(proof?.binding.attemptId ? { refresh_attempt_id: proof.binding.attemptId } : {}),
  }, input.signal, client.metadata.token_endpoint, proof);
  if (!tokens.refreshToken) {
    throw new NativeAuthError('Token response omitted native session tokens.', 'OIDC_TOKEN_RESPONSE_INVALID');
  }
  return tokens;
}

/** Rotate a refresh token; Zero requires a replacement on every successful use. */
export async function refreshNativeTokens(
  client: TokenClient,
  refreshToken: string,
  signal?: AbortSignal,
  proof?: NativeCredentialProof,
): Promise<NativeTokenSet> {
  const tokens = await requestTokens(client, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: client.clientId,
    ...(proof?.binding.attemptId ? { refresh_attempt_id: proof.binding.attemptId } : {}),
  }, signal, client.metadata.token_endpoint, proof);
  if (!tokens.refreshToken) {
    throw new NativeAuthError('Refresh response omitted token rotation.', 'OIDC_REFRESH_ROTATION_MISSING');
  }
  return tokens;
}

/** List live tenant choices using the broker-held rotating refresh proof. */
export async function listNativeTenants(
  client: TokenClient,
  refreshToken: string,
  signal?: AbortSignal,
  proof?: NativeCredentialProof,
): Promise<NativeTenantListResult> {
  const capability = requireTenantCapability(client.metadata);
  const { response, body } = await signedNativeForm(client, capability.list_endpoint, {
    refresh_token: refreshToken,
    client_id: client.clientId,
  }, signal, proof);
  if (!response.ok) throw tokenEndpointError(body, response.status);
  if (!body || (body.activeTenantId !== null && typeof body.activeTenantId !== 'string')
    || !Array.isArray(body.tenants)) {
    throw new NativeAuthError('Tenant list response was invalid.', 'OIDC_TENANT_RESPONSE_INVALID');
  }
  const tenants = body.tenants.map(parseTenantSummary);
  if (tenants.some((tenant) => tenant === null)) {
    throw new NativeAuthError('Tenant list response was invalid.', 'OIDC_TENANT_RESPONSE_INVALID');
  }
  return {
    activeTenantId: body.activeTenantId as string | null,
    tenants: tenants as NativeTenantSummary[],
  };
}

/** Atomically replace the current native refresh family with a tenant-bound one. */
export async function switchNativeTenant(
  client: TokenClient,
  refreshToken: string,
  tenantId: string,
  signal?: AbortSignal,
  proof?: NativeCredentialProof,
): Promise<NativeTokenSet> {
  const capability = requireTenantCapability(client.metadata);
  return requestTokens(client, {
    refresh_token: refreshToken,
    client_id: client.clientId,
    tenant_id: tenantId,
  }, signal, capability.switch_endpoint, proof);
}

async function requestTokens(
  client: TokenClient,
  params: Record<string, string>,
  signal?: AbortSignal,
  endpoint = client.metadata.token_endpoint,
  proof?: NativeCredentialProof,
): Promise<NativeTokenSet> {
  const sentAt = proof?.signer?.now();
  const started = proof?.binding.grantId ? globalThis.performance?.now() : undefined;
  const { response, body } = await signedNativeForm(client, endpoint, params, signal, proof);
  if (!response.ok) {
    throw tokenEndpointError(body, response.status, response.headers.get('Retry-After'));
  }
  if (!body || typeof body.access_token !== 'string' || !body.access_token
    || typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in)
    || body.expires_in <= 0 || String(body.token_type).toLowerCase() !== 'bearer') {
    throw new NativeAuthError('Token response was invalid.', 'OIDC_TOKEN_RESPONSE_INVALID');
  }
  const refreshTokenBinding = body.refresh_token_binding === 'dpop-v1' ? 'dpop-v1' : undefined;
  if (Boolean(proof) !== Boolean(refreshTokenBinding)) {
    throw new NativeAuthError('Token response did not confirm installation binding.', 'OIDC_REFRESH_BINDING_MISMATCH');
  }
  const activeTenant = body.active_tenant === undefined
    ? null
    : parseTenantSummary(body.active_tenant);
  if (body.active_tenant !== undefined && !activeTenant) {
    throw new NativeAuthError('Token tenant response was invalid.', 'OIDC_TENANT_RESPONSE_INVALID');
  }
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : '',
    idToken: typeof body.id_token === 'string' ? body.id_token : undefined,
    expiresIn: body.expires_in,
    ...(started === undefined ? {} : { accessLifetimeStartedAt: started }),
    ...(sentAt === undefined ? {} : { accessExpiresAt: sentAt + body.expires_in * 1000 }),
    ...(refreshTokenBinding ? { refreshTokenBinding } : {}),
    scope: typeof body.scope === 'string' ? body.scope : undefined,
    activeTenant,
  };
}

function requireTenantCapability(metadata: NativeOidcMetadata) {
  if (!metadata.zero_tenant_sessions) {
    throw new NativeAuthError(
      'The issuer does not support native tenant sessions.',
      'OIDC_TENANT_SESSIONS_UNSUPPORTED',
    );
  }
  return metadata.zero_tenant_sessions;
}

function parseTenantSummary(value: unknown): NativeTenantSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const tenant = value as Record<string, unknown>;
  if (typeof tenant.tenantId !== 'string' || !tenant.tenantId || tenant.tenantId.length > 200
    || (tenant.kind !== 'administration' && tenant.kind !== 'organization')
    || typeof tenant.slug !== 'string' || !tenant.slug || tenant.slug.length > 200
    || typeof tenant.name !== 'string' || !tenant.name || tenant.name.length > 500
    || (tenant.role !== null && typeof tenant.role !== 'string')) return null;
  return {
    tenantId: tenant.tenantId,
    kind: tenant.kind,
    slug: tenant.slug,
    name: tenant.name,
    role: tenant.role as string | null,
  };
}

/** Only a protocol error from the token endpoint can establish a terminal denial. */
function tokenEndpointError(
  body: Record<string, unknown> | null, status: number, retryAfter?: string | null,
): NativeAuthError {
  const error = typeof body?.error === 'string' ? body.error : 'request_failed';
  const allowed = ['invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_dpop_proof',
    'use_dpop_nonce', 'temporarily_unavailable', 'server_error'];
  const code = status === 400 && allowed.includes(error) || error === 'temporarily_unavailable'
    || error === 'server_error' ? error.toUpperCase() : 'REQUEST_FAILED';
  const delay = retryAfter && /^[0-9]{1,10}$/.test(retryAfter)
    ? Number(retryAfter) * 1000 : Date.parse(retryAfter ?? '') - Date.now();
  return new NativeAuthError('Token request failed.', `OIDC_TOKEN_${code}`, status,
    Number.isFinite(delay) && delay >= 0 ? { retryAfterMs: Math.min(delay, 86_400_000) } : undefined);
}
