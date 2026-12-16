/** Synthetic clocks for active renewal, deadline fencing and retry budgeting. */
import { expect, test } from 'bun:test';
import { nativeRefreshRetryDelayMs } from './index';
import { NativeAuthStateStore } from './state-store';

const identity = { iss: 'https://test.invalid', sub: 'account', aud: 'app', exp: 900, iat: 0 };
const tokens = { accessToken: 'synthetic', refreshToken: 'synthetic', expiresIn: 900, accessLifetimeStartedAt: 0 };

test('durable renewal uses issuer lifetime and monotonic time even across a clock step', () => {
  let wall = 0, elapsed = 0;
  const state = new NativeAuthStateStore(() => wall, true, () => elapsed);
  state.setAuthenticated(tokens, identity);
  elapsed = 700_000;
  expect(state.usableAccessToken()).toBe('synthetic');
  wall = -3_600_000;
  elapsed = 740_000;
  expect(state.usableAccessToken()).toBeNull();
  expect(state.usableAccessToken(0)).toBe('synthetic');
  elapsed = 900_000;
  expect(state.usableAccessToken(0)).toBeNull();
});

test('slow commit advances renewal, clock leap expires access, legacy keeps its margin', () => {
  let now = 30_000;
  const state = new NativeAuthStateStore(() => now, true, () => now);
  const legacy = new NativeAuthStateStore(() => now);
  for (const store of [state, legacy]) store.setAuthenticated({ ...tokens, accessExpiresAt: 900_000 }, identity);
  now = 680_000;
  expect(state.usableAccessToken()).toBeNull();
  expect(legacy.usableAccessToken()).toBe('synthetic');
  now = 870_000;
  expect(legacy.usableAccessToken()).toBeNull();
  now = 900_000;
  expect(state.usableAccessToken(0)).toBeNull();
});

test('a single retry owner can back off with jitter and respect Retry-After', () => {
  expect(nativeRefreshRetryDelayMs(1)).toBeWithin(500, 1001);
  expect(nativeRefreshRetryDelayMs(20)).toBeWithin(30_000, 60_001);
  expect(nativeRefreshRetryDelayMs(2, 95_000)).toBe(95_000);
});
