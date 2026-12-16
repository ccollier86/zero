/** Host scheduling for a single owner of transient native refresh retries. */

/**
 * Delay after a failed renewal (first failure = 1). Apply jitter once, respect
 * the issuer's minimum delay, and reset the failure count on success. This
 * helper never dispatches a request or starts a background timer.
 */
export function nativeRefreshRetryDelayMs(failures: number, retryAfterMs = 0): number {
  const exponent = Number.isFinite(failures) ? Math.max(0, Math.min(6, Math.floor(failures) - 1)) : 6;
  const ceiling = Math.min(60_000, 1000 * 2 ** exponent);
  const minimum = Number.isFinite(retryAfterMs) ? Math.min(2_147_483_647, Math.ceil(retryAfterMs)) : 0;
  return Math.max(minimum, Math.ceil(ceiling * (1 + Math.random()) / 2));
}
