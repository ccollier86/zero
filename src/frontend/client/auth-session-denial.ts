/** Recognize Guardian session denials without treating gateway status codes as logout. */

const accountDenials = new Set([
  'ACCOUNT_SUSPENDED', 'PASSWORD_CHANGE_REQUIRED', 'EMAIL_VERIFICATION_REQUIRED', 'MFA_REQUIRED',
]);

/** Only the expected Guardian result for this endpoint can retire saved proof. */
export async function guardianSessionDenied(response: Response, refresh = false): Promise<boolean> {
  if ((response.status !== 401 && response.status !== 403) || response.redirected) return false;
  const matches = (code: unknown) => typeof code === 'string' && (response.status === 403
    ? accountDenials.has(code)
    : code === (refresh ? 'INVALID_REFRESH_TOKEN' : 'UNAUTHORIZED'));
  // Current Guardian sends the code before the body. Previous servers return
  // JSON only. The caller owns a deadline for both headers and body reads.
  const marker = response.headers.get('X-Zero-Auth-Error');
  if (marker !== null) return matches(marker);
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) return false;
  const body: unknown = await response.json().catch(() => null);
  return !!body && typeof body === 'object' && 'code' in body && matches(body.code);
}
