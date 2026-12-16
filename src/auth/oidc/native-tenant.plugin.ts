/** Refresh-credential protected tenant operations for native public clients. */

import { Elysia } from 'elysia';
import { NativeAuthorizationError } from '../native';
import type { NativeAuthorizationService } from './native-authorization-service';
import { rejectNativeClientAuthorization } from './native-client-auth';
import { readNativeForm, rejectClientSecret, requiredFormField } from './native-form';
import { oauthJson } from './native-http';
import type { NativeAuthHttpConfig } from './native-plugin-types';
import {
  emitUnexpectedNativeRequestFailure,
  nativeRuntimeUnavailableError,
} from './native-request-failure';
import { NativeTokenError, nativeTokenErrorResponse } from './native-token-error';
import { readNativeFormProof } from './native-form-proof';
import { authAuditRequestFromRequest } from '../auth-audit-service';

export function createNativeTenantPlugin(config: NativeAuthHttpConfig) {
  // Preserve the raw form (including duplicate fields) for readNativeForm().
  return new Elysia({ name: 'auth-native-tenants' })
    .post('/oauth/tenants', ({ request }) => listRequest(config, request), { parse: 'none' })
    .post('/oauth/tenants/switch', ({ request }) => switchRequest(config, request), { parse: 'none' });
}

async function listRequest(config: NativeAuthHttpConfig, request: Request): Promise<Response> {
  try {
    const { service, form } = await resolveRequest(config, request);
    const refreshToken = requiredFormField(form, 'refresh_token');
    const clientId = requiredFormField(form, 'client_id');
    const refreshProof = await readNativeFormProof(service, request, form, {
      path: '/oauth/tenants', clientId, credential: refreshToken,
    });
    return oauthJson(service.listTenants({ refreshToken, clientId, refreshProof }));
  } catch (error) {
    emitUnexpectedNativeRequestFailure(config, 'tenant.list', error);
    return nativeTokenErrorResponse(asTokenError(error));
  }
}

async function switchRequest(config: NativeAuthHttpConfig, request: Request): Promise<Response> {
  try {
    const { service, form } = await resolveRequest(config, request);
    const refreshToken = requiredFormField(form, 'refresh_token');
    const tenantId = requiredFormField(form, 'tenant_id');
    const clientId = requiredFormField(form, 'client_id');
    const refreshProof = await readNativeFormProof(service, request, form, {
      path: '/oauth/tenants/switch', clientId, credential: refreshToken, tenantId,
    });
    return oauthJson(await service.switchTenant({
      refreshToken, clientId, tenantId, refreshProof,
      auditRequest: authAuditRequestFromRequest(request),
    }));
  } catch (error) {
    emitUnexpectedNativeRequestFailure(config, 'tenant.switch', error);
    return nativeTokenErrorResponse(asTokenError(error));
  }
}

async function resolveRequest(config: NativeAuthHttpConfig, request: Request) {
  rejectNativeClientAuthorization(request);
  const form = await readNativeForm(request);
  rejectClientSecret(form);
  const service = config.getService();
  if (!service) throw nativeRuntimeUnavailableError();
  return { service, form };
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
    return new NativeTokenError('invalid_request', 'Tenant request was rejected.');
  }
  return new NativeTokenError(
    'temporarily_unavailable',
    'Native authentication is temporarily unavailable.',
    503,
  );
}
