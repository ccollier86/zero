/** OAuth token rotation and revocation endpoints for native public clients. */

import { Elysia } from 'elysia';
import { withAuthCommitAdmission } from '../auth-commit-admission';
import { NativeAuthorizationError } from '../native';
import type { NativeAuthorizationService } from './native-authorization-service';
import { rejectNativeClientAuthorization } from './native-client-auth';
import {
  readNativeForm,
  rejectClientSecret,
  requiredFormField,
} from './native-form';
import { oauthEmpty, oauthJson } from './native-http';
import type { NativeAuthHttpConfig } from './native-plugin-types';
import {
  emitUnexpectedNativeRequestFailure,
  nativeRuntimeUnavailableError,
} from './native-request-failure';
import { NativeTokenError, nativeTokenErrorResponse } from './native-token-error';
import { readNativeFormProof } from './native-form-proof';
import { authAuditRequestFromRequest } from '../auth-audit-service';

export function createNativeTokenPlugin(config: NativeAuthHttpConfig) {
  // Preserve the raw form (including duplicate fields) for readNativeForm().
  return new Elysia({ name: 'auth-native-token' })
    .post('/oauth/token', ({ request }) => tokenRequest(config, request), { parse: 'none' })
    .post('/oauth/revoke', ({ request }) => revokeRequest(config, request), { parse: 'none' });
}

async function tokenRequest(config: NativeAuthHttpConfig, request: Request): Promise<Response> {
  try {
    rejectNativeClientAuthorization(request);
    const form = await readNativeForm(request);
    rejectClientSecret(form);
    const grantType = requiredFormField(form, 'grant_type');
    const service = requireService(config);
    if (grantType === 'authorization_code') {
      const code = requiredFormField(form, 'code');
      const clientId = requiredFormField(form, 'client_id');
      const refreshProof = await readNativeFormProof(service, request, form, {
        path: '/oauth/token', grantType, clientId, credential: code,
      });
      const result = await service.exchangeCode({
        code, clientId, refreshProof,
        redirectUri: requiredFormField(form, 'redirect_uri'),
        codeVerifier: requiredFormField(form, 'code_verifier'),
      });
      return oauthJson(result);
    }
    if (grantType === 'refresh_token') {
      const refreshToken = requiredFormField(form, 'refresh_token');
      const clientId = requiredFormField(form, 'client_id');
      const refreshProof = await readNativeFormProof(service, request, form, {
        path: '/oauth/token', grantType, clientId, credential: refreshToken,
      });
      const result = await service.refresh({ refreshToken, clientId, refreshProof });
      return oauthJson(result);
    }
    throw new NativeTokenError('unsupported_grant_type', 'Unsupported grant type.');
  } catch (error) {
    emitUnexpectedNativeRequestFailure(config, 'token.exchange', error);
    return nativeTokenErrorResponse(asTokenError(error));
  }
}

async function revokeRequest(config: NativeAuthHttpConfig, request: Request): Promise<Response> {
  try {
    rejectNativeClientAuthorization(request);
    const form = await readNativeForm(request);
    rejectClientSecret(form);
    const rawToken = requiredFormField(form, 'token');
    const clientId = requiredFormField(form, 'client_id');
    const proof = await readNativeFormProof(requireService(config), request, form, {
      path: '/oauth/revoke', clientId, credential: rawToken,
    });
    await withAuthCommitAdmission(config, () => requireService(config).revoke(
      rawToken, clientId, authAuditRequestFromRequest(request), proof,
    ), request.signal);
  } catch (error) {
    emitUnexpectedNativeRequestFailure(config, 'token.revoke', error);
    return nativeTokenErrorResponse(asTokenError(error));
  }
  return oauthEmpty();
}

function requireService(config: NativeAuthHttpConfig): NativeAuthorizationService {
  const service = config.getService();
  if (!service) throw nativeRuntimeUnavailableError();
  return service;
}

function asTokenError(error: unknown): NativeTokenError {
  if (error instanceof NativeTokenError) return error;
  if (error instanceof NativeAuthorizationError && error.code === 'unauthorized_client') {
    return new NativeTokenError('invalid_client', 'Unknown native client.');
  }
  if (error instanceof NativeAuthorizationError && error.code === 'temporarily_unavailable') {
    return new NativeTokenError(
      'temporarily_unavailable',
      'Native authentication is temporarily unavailable.',
      error.status,
    );
  }
  if (error instanceof NativeAuthorizationError
    && error.code !== 'server_error') {
    return new NativeTokenError('invalid_request', 'Token request was rejected.');
  }
  return new NativeTokenError(
    'temporarily_unavailable',
    'Native authentication is temporarily unavailable.',
    503,
  );
}
