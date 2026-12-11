/** Enrollment authorized by a real browser session for a pre-registered device client. */
import type { AuthContext } from '../types';
import { NativeAuthorizationError, parseNativeAuthorizationRequest } from '../native';
import type { NativeServiceContext } from './native-service-context';
import { tokenClient, canReceiveTokens } from './native-service-policy';
import { assertNativeProfileCompletion } from './native-profile-completion-admission';
import { appendAuthorizationResult } from './native-http';

export interface AssistedDeviceBinding {
  pairingId: string;
  ownerUserId: string;
  familyId: string;
  clientId: string;
}
export interface AssistedDeviceAuthorization {
  pairingId: string;
  ownerUserId: string;
  actor: AuthContext;
  authorizationUrl: string;
  expiresAt: number;
  source: 'operator' | 'member';
  assertCurrent(): void;
}
export interface AssistedDeviceIssuer {
  install(clientId: string, bind: (proof: AssistedDeviceBinding) => void): () => void;
  issue(input: AssistedDeviceAuthorization): { callbackUrl: string };
}
const prefix = 'assisted-device:';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const bindings = new WeakMap<NativeServiceContext, Map<string, (proof: AssistedDeviceBinding) => void>>();
function denied(): never {
  throw new NativeAuthorizationError('access_denied', 'This device requires the ordinary owner approval flow.');
}
export function installAssistedBinding(ctx: NativeServiceContext, clientId: string, bind: (proof: AssistedDeviceBinding) => void) {
  if (!tokenClient(ctx, clientId).assistedDeviceRedirectUri || typeof bind !== 'function') denied();
  const map = bindings.get(ctx) ?? new Map();
  if (map.has(clientId)) throw Error('An assisted enrollment binding already exists for this client.');
  bindings.set(ctx, map);
  map.set(clientId, bind);
  return () => { if (map.get(clientId) === bind) map.delete(clientId); };
}
export function assistedBindingForExchange(ctx: NativeServiceContext, clientId: string, requestId: string) {
  if (!requestId.startsWith(prefix)) return null;
  const [pairingId, unique, ...extra] = requestId.slice(prefix.length).split(':');
  if (!pairingId || !unique || extra.length || !uuid.test(unique)) denied();
  const bind = bindings.get(ctx)?.get(clientId);
  if (!uuid.test(pairingId) || !bind || !tokenClient(ctx, clientId).assistedDeviceRedirectUri) denied();
  return { pairingId, bind };
}
export function issueAssistedDeviceGrant(ctx: NativeServiceContext, input: AssistedDeviceAuthorization) {
  const now = Date.now();
  if (!uuid.test(input.pairingId) || !Number.isSafeInteger(input.expiresAt)
    || input.expiresAt <= now || input.expiresAt > now + 600000) denied();
  const url = new URL(input.authorizationUrl);
  const issuer = new URL(ctx.config.issuer);
  if (url.origin !== issuer.origin || url.username || url.password || url.hash ||
      url.pathname !== issuer.pathname.replace(/\/$/, '') + '/oauth/authorize') denied();
  const parsed = parseNativeAuthorizationRequest(url);
  const client = tokenClient(ctx, parsed.clientId);
  if (client.assistedDeviceRedirectUri !== parsed.redirectUri || new URL(parsed.redirectUri).origin !== issuer.origin
    || !bindings.get(ctx)?.has(client.clientId) || !parsed.scopes.includes('openid')
    || parsed.scopes.some(s => !['openid','email','profile'].includes(s) || !client.scopes.includes(s))) denied();

  const ref = ctx.tokens.captureAuthContextAuthority(input.actor);
  const target = ctx.users.getUserById(input.ownerUserId);
  if (!ref || !target || target.role !== 'user' || !canReceiveTokens(target)) denied();
  const generation = ctx.users.getAuthGeneration(input.ownerUserId);
  const authority = ctx.authority.resolve(input.ownerUserId, {
    scopeKind: null, scopeId: null, tenantId: null, membershipId: null,
    tenantAuthorizationGeneration: null, membershipAuthorizationGeneration: null,
  })?.snapshot;
  if (!authority || authority.scopeKind !== 'application') denied();
  // An operator's MFA can never satisfy another person's MFA policy.
  const assurance = ref.userId === input.ownerUserId ? ref.mfaVerifiedAt : null;
  const admit = () => {
    const admission: unknown = input.assertCurrent();
    if (admission !== undefined) denied();
    const actor = ctx.tokens.resolveAuthContextAuthority(ref);
    const user = ctx.users.getUserById(input.ownerUserId);
    if (!actor || actor.sessionKind !== 'web' || actor.credentialKind === 'api-key'
      || actor.tenantId || !user || user.role !== 'user' || !canReceiveTokens(user)
      || ctx.users.getAuthGeneration(user.userId) !== generation || Date.now() >= input.expiresAt
      || (ctx.requiresMfaAssurance(user.userId) && assurance === null)) return false;
    assertNativeProfileCompletion(ctx.tokens, user.userId);
    return input.source === 'operator' ? actor.role === 'admin'
      : input.source === 'member' && actor.userId === user.userId;
  };
  if (!admit()) denied();
  const ttl = Math.min(input.expiresAt - Date.now(), ctx.config.codeTtlMs);
  if (ttl <= 0) denied();
  // The ID marks an issuer-owned grant and survives a restart between approval and exchange.
  // The ordinary authorization endpoint never accepts a caller-provided request ID.
  const { rawRequestId } = ctx.requests.create({
    clientId: client.clientId, redirectUri: parsed.redirectUri, scope: parsed.scopes.join(' '),
    state: parsed.state, nonce: parsed.nonce, codeChallenge: parsed.codeChallenge,
    prompt: null, sourceKey: 'assisted:' + ref.userId, ttlMs: ttl,
  }, input.pairingId);
  if (!ctx.requests.claimForAuthority(rawRequestId, target.userId, authority, admit)) denied();
  const grant = ctx.codes.issue(rawRequestId, target.userId, generation, authority, ttl, assurance, admit);
  if (!grant) denied();
  return { callbackUrl: appendAuthorizationResult(parsed.redirectUri, {
    code: grant.rawCode, state: parsed.state, iss: ctx.config.issuer,
  }) };
}
