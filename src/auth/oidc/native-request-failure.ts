/** Privacy-safe operational reporting for normalized native OAuth failures. */

import { OBS_CODES } from '../../observability/codes';
import { NativeAuthorizationError } from '../native';
import type { NativeAuthHttpConfig } from './native-plugin-types';
import { NativeTokenError } from './native-token-error';

const NATIVE_RUNTIME_UNAVAILABLE = Symbol('zero.native-runtime-unavailable');

interface NativeRuntimeUnavailableError extends Error {
  [NATIVE_RUNTIME_UNAVAILABLE]: true;
}

export type NativeRequestOperation =
  | 'authorize.get'
  | 'authorize.post'
  | 'token.exchange'
  | 'token.revoke'
  | 'tenant.list'
  | 'tenant.switch';

/** Mark missing lazy runtime state without turning it into a client protocol error. */
export function nativeRuntimeUnavailableError(): Error {
  const error = new Error('Native authentication runtime is unavailable.');
  error.name = 'NativeRuntimeUnavailableError';
  Object.defineProperty(error, NATIVE_RUNTIME_UNAVAILABLE, { value: true });
  return error;
}

/** Identify only Zero's internal missing-runtime marker. */
export function isNativeRuntimeUnavailableError(
  error: unknown,
): error is NativeRuntimeUnavailableError {
  return error instanceof Error
    && (error as Partial<NativeRuntimeUnavailableError>)[NATIVE_RUNTIME_UNAVAILABLE] === true;
}

/**
 * Separate expected proof outcomes from unexpected operational failures.
 * Only record an allowlisted operation. Request values and provider/database
 * messages may be private.
 */
export function emitUnexpectedNativeRequestFailure(
  config: NativeAuthHttpConfig,
  operation: NativeRequestOperation,
  error: unknown,
): void {
  if (error instanceof NativeAuthorizationError && error.code !== 'server_error') return;
  if (error instanceof NativeTokenError) {
    if (error.code === 'invalid_dpop_proof' || error.code === 'use_dpop_nonce') {
      config.emitCode(error.code === 'use_dpop_nonce'
        ? OBS_CODES.AUTH_NATIVE_PROOF_CHALLENGED
        : OBS_CODES.AUTH_NATIVE_PROOF_REJECTED, { metadata: { operation } });
    }
    return;
  }
  config.emitCode(OBS_CODES.AUTH_NATIVE_REQUEST_FAILED, {
    metadata: { operation },
  });
}
