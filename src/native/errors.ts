/** Safe structured errors for native authentication operations. */

export type NativeRefreshOutcome =
  | 'transient' | 'pending' | 'clock_challenge' | 'storage_locked' | 'key_lost'
  | 'invalid_proof' | 'denied' | 'approval_required';

export class NativeAuthError extends Error {
  readonly outcome?: NativeRefreshOutcome;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
    options?: { cause?: unknown; retryAfterMs?: number },
  ) {
    super(message, options);
    this.name = 'NativeAuthError';
    this.outcome = refreshOutcome(code);
    this.retryAfterMs = options?.retryAfterMs;
  }
}

/** Internal marker for a dispatched approval write whose result is unknown. */
export class NativeApprovalCommitPending extends NativeAuthError {
  constructor() {
    super('Could not confirm the saved approval. Retry from secure storage.', 'NATIVE_AUTHORIZATION_COMMIT_PENDING');
  }
}

/** Normalize unknown failures without copying secret-bearing response bodies. */
export function toNativeAuthError(
  error: unknown,
  fallbackCode = 'NATIVE_AUTH_FAILED',
): NativeAuthError {
  if (error instanceof NativeAuthError) return error;
  return new NativeAuthError('Native authentication failed.', fallbackCode, undefined, {
    cause: error,
  });
}

/** Report stable recovery decisions without embedding transport or platform details. */
function refreshOutcome(code: string): NativeRefreshOutcome | undefined {
  switch (code) {
    case 'NATIVE_AUTHORIZATION_COMMIT_PENDING':
    case 'OIDC_ID_TOKEN_CLOCK_UNVERIFIED':
    case 'NATIVE_REFRESH_RECOVERY_PENDING': return 'pending';
    case 'OIDC_TOKEN_USE_DPOP_NONCE': return 'clock_challenge';
    case 'NATIVE_STORAGE_LOCKED': return 'storage_locked';
    case 'NATIVE_REFRESH_KEY_LOST': return 'key_lost';
    case 'OIDC_TOKEN_INVALID_DPOP_PROOF': return 'invalid_proof';
    case 'OIDC_TOKEN_INVALID_GRANT': return 'approval_required';
    case 'OIDC_TOKEN_INVALID_CLIENT':
    case 'OIDC_TOKEN_UNAUTHORIZED_CLIENT':
    case 'OIDC_ID_TOKEN_INVALID':
    case 'OIDC_AT_HASH_MISMATCH':
    case 'OIDC_SUBJECT_MISMATCH':
    case 'OIDC_NONCE_MISMATCH': return 'denied';
    case 'NATIVE_REFRESH_PROOF_UNAVAILABLE':
    case 'NATIVE_REFRESH_UNSUPPORTED':
    case 'OIDC_TOKEN_REQUEST_FAILED':
    case 'OIDC_TOKEN_RESPONSE_INVALID':
    case 'OIDC_REFRESH_FAILED':
    case 'OIDC_TOKEN_TEMPORARILY_UNAVAILABLE':
    case 'OIDC_TOKEN_SERVER_ERROR': return 'transient';
  }
}
