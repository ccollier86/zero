/** Real request/Guardian admission over the synthetic Calendar MEMORY fixture.
 * Only the native read and its wait are doubled; no physical owner is opened. */
import { expect, test } from 'bun:test';
import { resolveAuthBehaviorConfig } from '../auth/auth-config';
import { createRequestAuthorizationAccess } from '../auth/authorization-access';
import { createAuthorizationKernel } from '../auth/authorization-kernel';
import { serviceDataScopeKey } from '../auth/service-data-scope';
import type { CalendarAuthority } from './authority';
import { calendarSeriesHorizonReviewForAuthority } from './series-horizon-review-service';
import { calendarSeriesHorizonStopForAuthority, type CalendarSeriesHorizonStopNative } from './series-horizon-stop-service';
import { memoryCalendarServiceFixture } from './test-support/memory-service-fixture';

type Native = Parameters<typeof calendarSeriesHorizonReviewForAuthority>[0];
type NativeRead = Native['inspectHorizon'];
type Review = Awaited<ReturnType<NativeRead>>;
const SERIES = 'synthetic-horizon-series', RUN = 'synthetic-horizon-old-run';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}
function projection(runId = RUN, dueAtMs = 10): NonNullable<Review> {
  return Object.freeze({ seriesId: SERIES, selection: 'exact-run', frontier: null,
    enrollment: Object.freeze({ runId, state: 'scheduled', revision: 2, dueAtMs, expiresAtMs: dueAtMs + 1_000, nextAtMs: null, reviewCode: null }),
    materialization: null, jobs: Object.freeze([]), snapshot: 'separate-calendar-jobs-torrent-observations' });
}
function nativeFixture(read: NativeRead = async () => null) {
  const calls: Parameters<NativeRead>[] = [];
  const native: Native = { async inspectHorizon(...args) { calls.push(args); return read(...args); } };
  return { native, calls };
}

test('manager stop injects the current Guardian actor and preserves unknown acceptance after revocation', async () => {
  const f = memoryCalendarServiceFixture({ tenancy: 'multi' }), closing = new AbortController();
  let calls = 0, revokeAfterWrite = false;
  const result = { receiptId: 'stop-receipt', seriesId: SERIES, runId: RUN, enrollmentRevision: 1, runRevision: null,
    acceptedAtMs: 27, state: 'stop-requested' as const };
  try {
    const manager = f.session('stop-manager', { manager: true, tenantId: 'first' }),
      ordinary = f.session('not-a-manager', { tenantId: 'first' });
    const native: CalendarSeriesHorizonStopNative = {
      async horizonStopReceipt(scope, input, guard) {
        calls++; guard(); expect(serviceDataScopeKey(scope)).toBe('tenant:first'); expect(input.actor.userId).toBe('stop-manager');
        return input.requestId === 'original-key' ? result : null;
      },
      async horizonStopRequest(scope, input, guard) {
        calls++; guard(); expect(serviceDataScopeKey(scope)).toBe('tenant:first');
        expect(input).toMatchObject({ actor: { userId: 'stop-manager', scopeId: 'tenant:first', manageAll: true }, requestId: 'original-key',
          seriesId: SERIES, runId: RUN, expectedEnrollmentRevision: 1, expectedRunRevision: null });
        if (revokeAfterWrite) manager.revoke();
        return result;
      },
    };
    const service = (request: CalendarAuthority) => calendarSeriesHorizonStopForAuthority(request, f.config, closing.signal, native,
      async (scope, selection, options) => {
        calls++; options.assertCurrent?.(); await options.confirmCurrent?.();
        expect(serviceDataScopeKey(scope)).toBe('tenant:first');
        return { ...selection, calendar: 'not-started', retry: 'not-approved',
          jobs: { observed: 0, cancelled: 0, started: 0, logicalUnsettled: 0, physicalSettlement: 'unverified' } };
      }, async (authority, operation) => { authority.guard(); return operation(); });
    const opts = { idempotencyKey: 'original-key', expectedEnrollmentRevision: 1, expectedRunRevision: null };
    await expect(service(ordinary.authority).stop(SERIES, RUN, opts)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    await expect(service(ordinary.authority).reconcile(SERIES, RUN)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    await expect(service(manager.authority).stop(SERIES, RUN, { ...opts, expectedOwnerId: 'forged', actor: {} } as never))
      .rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
    expect(calls).toBe(0);
    const managerService = service(manager.authority);
    await expect(managerService.stop(SERIES, RUN, opts)).resolves.toEqual(result);
    await expect(managerService.receipts.get('original-key')).resolves.toEqual(result);
    await expect(managerService.reconcile(SERIES, RUN)).resolves.toMatchObject({ retry: 'not-approved', jobs: { physicalSettlement: 'unverified' } });
    revokeAfterWrite = true;
    await expect(managerService.stop(SERIES, RUN, opts)).rejects.toMatchObject({ code: 'CALENDAR_OUTCOME_UNKNOWN' });
    await expect(managerService.receipts.get('original-key')).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED' });
    expect(calls).toBe(4);
  } finally { closing.abort(); await f.close(); }
});

test('028 stop status needs a current in-scope manager and cannot return after authority changes', async () => {
  const f = memoryCalendarServiceFixture({ tenancy: 'multi' }), closing = new AbortController();
  const manager = f.session('stop-manager', { manager: true, tenantId: 'first' }), ordinary = f.session('ordinary', { tenantId: 'first' });
  let reads = 0, replace = false;
  const result = { seriesId: SERIES, runId: RUN, receiptId: 'original-receipt', state: 'review', revision: 13, nextAtMs: null, attempts: 12,
    calendar: 'not-started', jobs: 'unobserved', reviewReason: 'attempt-limit', physicalSettlement: 'unverified', retry: 'not-approved' } as const;
  const native: CalendarSeriesHorizonStopNative = {
    async horizonStopReceipt() { throw new Error('Status must not access an unrelated receipt.'); },
    async horizonStopRequest() { throw new Error('Status must not issue a write.'); },
    async horizonStopProgress(scope, input, guard) {
      guard(); reads++;
      expect(serviceDataScopeKey(scope)).toBe('tenant:first');
      expect(input).toMatchObject({ seriesId: SERIES, runId: RUN, actor: { userId: 'stop-manager', manageAll: true } });
      if (replace) manager.replaceScope('second');
      return result;
    },
  };
  const service = (authority: CalendarAuthority, enabled = true) => calendarSeriesHorizonStopForAuthority(
    authority, f.config, closing.signal, native, async () => { throw new Error('Status must not call Jobs or Torrent.'); },
    async () => { throw new Error('Status must not enter mutation admission.'); }, enabled);
  try {
    expect(service(manager.authority, false).status).toBeUndefined();
    await expect(service(ordinary.authority).status!(SERIES, RUN)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    await expect(service(manager.authority).status!(SERIES, RUN, { tenantId: 'second' } as never)).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
    expect(reads).toBe(0);
    expect(await service(manager.authority).status!(SERIES, RUN)).toEqual(result);
    replace = true;
    await expect(service(manager.authority).status!(SERIES, RUN)).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED' });
    expect(reads).toBe(2);
  } finally { closing.abort(); await f.close(); }
});

test('current managers see only their canonical application or tenant scope; absence is a quiet read', async () => {
  for (const tenancy of ['single', 'multi'] as const) {
    const f = memoryCalendarServiceFixture({ tenancy }), closing = new AbortController();
    const result = projection(), siblingResult = projection(RUN, 20);
    const source = nativeFixture(async (scope, _seriesId, guard, runId) => {
      guard.assertCurrent!(); await guard.confirmCurrent!();
      return runId === undefined ? null : serviceDataScopeKey(scope) === 'tenant:second' ? siblingResult : result;
    });
    try {
      const manager = f.session('manager', { tenantId: 'first', manager: true });
      const review = calendarSeriesHorizonReviewForAuthority(source.native, manager.authority, f.config, closing.signal);
      expect(Object.isFrozen(review)).toBe(true);
      expect(Reflect.ownKeys(review)).toEqual(['get']);
      expect(await review.get(SERIES)).toBeNull();
      const first = source.calls[0]!;
      expect(first).toHaveLength(3);
      expect(first[0]).toEqual(manager.scope);
      expect(serviceDataScopeKey(first[0])).toBe(tenancy === 'single' ? 'application' : 'tenant:first');
      expect(first[1]).toBe(SERIES);
      expect(Object.keys(first[2]).sort()).toEqual(['assertCurrent', 'confirmCurrent', 'signal']);
      expect(first[2].signal).toBeInstanceOf(AbortSignal);
      expect(first[2].signal!.aborted).toBe(false);
      expect(await review.get(SERIES, { runId: RUN })).toEqual(result);
      expect(source.calls[1]!.at(3)).toBe(RUN);
      if (tenancy === 'multi') {
        const sibling = f.session('sibling-manager', { tenantId: 'second', manager: true });
        expect(await calendarSeriesHorizonReviewForAuthority(source.native, sibling.authority, f.config, closing.signal)
          .get(SERIES, { runId: RUN })).toEqual(siblingResult);
        expect(serviceDataScopeKey(source.calls[2]![0])).toBe('tenant:second');
        const mismatch: CalendarAuthority = { ...manager.authority, scope: sibling.scope };
        await expect(calendarSeriesHorizonReviewForAuthority(source.native, mismatch, f.config, closing.signal).get(SERIES))
          .rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
      }
      expect(source.calls).toHaveLength(tenancy === 'single' ? 2 : 3);
      expect(f.stats()).toMatchObject({ ownerRows: 0, planes: 0, acquisitions: 0, activeLeases: 0 });
    } finally { closing.abort(); await f.close(); }
  }
});

test('nonmanagers, anonymous users, API keys and native sessions never enter the private review reader', async () => {
  const f = memoryCalendarServiceFixture({ tenancy: 'single' }), closing = new AbortController(), source = nativeFixture();
  try {
    const manager = f.session('manager', { manager: true }), ordinary = f.session('ordinary');
    const kernel = createAuthorizationKernel(resolveAuthBehaviorConfig({ tenancy: 'single' }));
    const context = manager.authority.access.requireUser();
    const apiAccess = createRequestAuthorizationAccess({ kernel,
      authContext: { ...context, credentialKind: 'api-key', credentialId: 'synthetic-review-api-key' } });
    apiAccess.authorize({ user: 'required', credentials: ['api-key'] });
    expect(apiAccess.requireUser().credentialKind).toBe('api-key');
    const api: CalendarAuthority = { ...manager.authority, access: apiAccess };
    const nativeSession: CalendarAuthority = { ...manager.authority, access: createRequestAuthorizationAccess({ kernel,
      authContext: { ...context, sessionKind: 'native', scope: ['profile'] } }) };
    const anonymous: CalendarAuthority = { ...manager.authority, access: createRequestAuthorizationAccess({ kernel, authContext: null }) };
    const review = (request: CalendarAuthority) => calendarSeriesHorizonReviewForAuthority(source.native, request, f.config, closing.signal);
    await expect(review(ordinary.authority).get(SERIES)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    for (const request of [anonymous, api, nativeSession]) await expect(review(request).get(SERIES, { runId: RUN })).rejects.toBeInstanceOf(Error);
    expect(apiAccess.context).toBeNull();
    expect(source.calls).toEqual([]);
  } finally { closing.abort(); await f.close(); }
});

test('late Guardian revocation or tenant replacement fences the native read and prevents a late private result', async () => {
  for (const kind of ['revoke', 'replace'] as const) {
    const f = memoryCalendarServiceFixture({ tenancy: 'multi' }), closing = new AbortController();
    const entered = deferred(), release = deferred(), privateValue = 'SYNTHETIC_REVIEW_MUST_NOT_ESCAPE';
    const source = nativeFixture(async () => { entered.resolve(); await release.promise; return projection(privateValue); });
    let pending: Promise<Review> | undefined;
    try {
      const manager = f.session('manager', { tenantId: 'first', manager: true });
      const review = calendarSeriesHorizonReviewForAuthority(source.native, manager.authority, f.config, closing.signal);
      pending = review.get(SERIES, { runId: privateValue });
      await Promise.race([entered.promise, pending.then(() => { throw new Error('Native wait was not reached.'); })]);
      const options = source.calls[0]![2];
      if (kind === 'revoke') manager.revoke(); else manager.replaceScope('second');
      expect(() => options.assertCurrent!()).toThrow(expect.objectContaining({ code: 'AUTH_STATE_CHANGED' }));
      await expect(options.confirmCurrent!()).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED' });
      release.resolve();
      await expect(pending).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED' });
      await pending.catch(error => { expect(JSON.stringify(error)).not.toContain(privateValue); });
      await expect(review.get(SERIES)).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED' });
      expect(source.calls).toHaveLength(1);
    } finally { release.resolve(); await pending?.catch(() => {}); closing.abort(); await f.close(); }
  }
});

test('series, historical run and caller options are closed before private reads or option accessors', async () => {
  const f = memoryCalendarServiceFixture(), closing = new AbortController(), source = nativeFixture();
  try {
    const manager = f.session('manager', { manager: true });
    const review = calendarSeriesHorizonReviewForAuthority(source.native, manager.authority, f.config, closing.signal);
    const badKeys = [null, true, 4, {}, [], '', ' ', '../wrong-scope', 'x\u0000y', 'x'.repeat(129)];
    for (const key of badKeys) {
      await expect(review.get(key as never)).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
      await expect(review.get(SERIES, { runId: key as never })).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
    }
    let touched = 0;
    const accessor = Object.defineProperty({}, 'runId', { enumerable: true, get() { touched++; return RUN; } });
    const proxy = new Proxy({}, { ownKeys() { touched++; return []; } });
    for (const options of [accessor, proxy, null, [], { signal: {} }, { signal: null }, { scope: manager.scope }, { ownerId: 'forged' },
      { actor: { manageAll: true } }, { assertCurrent() {} }, { confirmCurrent: async () => {} }, { action: 'retry' }]) {
      await expect(review.get(SERIES, options as never)).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
    }
    expect(touched).toBe(0); expect(source.calls).toEqual([]);
    expect(await review.get(SERIES, {})).toBeNull();
    expect(source.calls).toHaveLength(1); expect(source.calls[0]).toHaveLength(3);
  } finally { closing.abort(); await f.close(); }
});

test('caller, request and service closure aborts are live during the native wait and stop subsequent reads', async () => {
  for (const kind of ['caller', 'request', 'closing'] as const) {
    const f = memoryCalendarServiceFixture(), closing = new AbortController(), caller = new AbortController(), requestStop = new AbortController();
    const entered = deferred(), release = deferred();
    const source = nativeFixture(async () => { entered.resolve(); await release.promise; return projection(); });
    let pending: Promise<Review> | undefined;
    try {
      const manager = f.session('manager', { manager: true });
      const request: CalendarAuthority = { ...manager.authority, signal: requestStop.signal };
      const review = calendarSeriesHorizonReviewForAuthority(source.native, request, f.config, closing.signal);
      pending = review.get(SERIES, { signal: caller.signal });
      await Promise.race([entered.promise, pending.then(() => { throw new Error('Native wait was not reached.'); })]);
      const reason = new Error('Synthetic review cancellation');
      ({ caller, request: requestStop, closing })[kind].abort(reason);
      const signal = source.calls[0]![2].signal!;
      expect(signal.aborted).toBe(true); expect(signal.reason).toBe(reason);
      release.resolve(); await expect(pending).rejects.toBe(reason);
      await expect(review.get(SERIES, { signal: caller.signal, runId: RUN })).rejects.toBe(reason);
      expect(source.calls).toHaveLength(1);
    } finally { release.resolve(); await pending?.catch(() => {}); caller.abort(); requestStop.abort(); closing.abort(); await f.close(); }
  }
});

test('a successful native return does not bypass the final asynchronous Guardian confirmation', async () => {
  const f = memoryCalendarServiceFixture(), closing = new AbortController(), source = nativeFixture(async () => projection());
  try {
    const manager = f.session('manager', { manager: true });
    let confirmations = 0;
    const request: CalendarAuthority = { ...manager.authority, async assertCurrentAuthority() {
      await manager.authority.assertCurrentAuthority();
      if (++confirmations === 2) manager.revoke();
    } };
    const review = calendarSeriesHorizonReviewForAuthority(source.native, request, f.config, closing.signal);
    await expect(review.get(SERIES, { runId: RUN })).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED' });
    expect(confirmations).toBe(2); expect(source.calls).toHaveLength(1);
  } finally { closing.abort(); await f.close(); }
});
