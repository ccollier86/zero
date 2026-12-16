/** RFC 6749-style token endpoint errors with deliberately generic grant failures. */

export type NativeTokenErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'invalid_dpop_proof'
  | 'use_dpop_nonce'
  | 'unsupported_grant_type'
  | 'temporarily_unavailable';

export class NativeTokenError extends Error {
  constructor(
    public readonly code: NativeTokenErrorCode,
    description: string,
    public readonly status = code === 'temporarily_unavailable' ? 429 : 400,
    public readonly authenticate?: string,
    public readonly dpopNonce?: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(description);
    this.name = 'NativeTokenError';
  }
}

export function nativeTokenErrorResponse(error: NativeTokenError): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
  };
  if (error.status === 429 && error.retryAfterSeconds !== undefined) {
    headers['Retry-After'] = String(error.retryAfterSeconds);
    headers['Access-Control-Expose-Headers'] = 'Retry-After';
  }
  if (error.authenticate) headers['WWW-Authenticate'] = error.authenticate;
  if (error.code === 'use_dpop_nonce' && error.dpopNonce) {
    headers['DPoP-Nonce'] = error.dpopNonce;
    headers['Access-Control-Expose-Headers'] = 'DPoP-Nonce';
  }
  return new Response(JSON.stringify({
    error: error.code,
    error_description: error.message,
  }), {
    status: error.status,
    headers,
  });
}
