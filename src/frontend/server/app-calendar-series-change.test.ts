/** Real Guardian admission and MEMORY owner; intercept the last persistence
 * seam so these tests cover request detachment and denied dispatch only. */
import { expect, spyOn, test } from 'bun:test';
import { memoryCalendarServiceFixture } from '../../calendar/test-support/memory-service-fixture';
import type { CalendarSeriesChangeReview, CalendarSeriesPlanStatus, CalendarTimedSeriesAuthoring } from '../../calendar/series-api';
import { ZeroAppRuntime } from '../../runtime/zero-app-runtime';
import { createManagedCalendarSeries } from './app-calendar-series';

const review: CalendarSeriesChangeReview = { selection: { seriesId: 'previous', scope: 'unstarted', exceptions: 'reject' },
  nominalKey: '2031-01-02T10:00:00.000', affected: 3, exceptions: 0, manifest: 'a'.repeat(64) };
const next: CalendarTimedSeriesAuthoring = { kind: 'timed-series-v1',
  recurrence: { kind: 'timed-local-v1', localStart: review.nominalKey, durationMilliseconds: 1800000, timeZone: 'UTC',
    fold: 'earlier', rule: { frequency: 'daily', interval: 1, end: { kind: 'after', count: 3 } } },
  template: { title: 'Next', resourceIds: ['staff'], visit: null, appointmentType: null, participants: [], bufferBeforeMinutes: 0, bufferAfterMinutes: 0 } };
const options = { idempotencyKey: 'change' };
const plan: CalendarSeriesPlanStatus = { acceptance: { operation: 'series.plan.accepted', requestId: 'change', seriesId: 'successor',
  controlRevision: 1, preparationId: 'prep', basePublicationId: null }, state: 'preparing', blockedCode: null, publication: null };

test('managed bulk series controls require current manager authority and a detached review; no fallback to unreviewed creation', async () => {
  const f = memoryCalendarServiceFixture(), app = new ZeroAppRuntime('series-change'), closing = new AbortController();
  const staff = f.session('staff', { manager: true }), member = f.session('member');
  const forSession = (session: typeof staff) => createManagedCalendarSeries(app, f.runtime, f.config, session.authority, null, closing.signal);
  try {
    const api = forSession(staff), denied = forSession(member);
    await expect(staff.api.series.reviewChange(review.selection)).rejects.toMatchObject({ code: 'CALENDAR_NOT_READY' });
    await expect(staff.api.series.change(review, next, options)).rejects.toMatchObject({ code: 'CALENDAR_NOT_READY' });
    await staff.api.resources.create({ label: 'Staff', timeZone: 'UTC', kind: 'person' }, { idempotencyKey: 'setup' });
    const read = spyOn(f.runtime, 'read').mockResolvedValue(review);
    const accept = spyOn(f.runtime, 'createSeries').mockResolvedValue(plan);
    try {
      await expect(denied.reviewChange(review.selection)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
      await expect(denied.change(review, next, options)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
      await expect(api.change(undefined as never, next, options)).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
      await expect(api.change({ ...review, scope: 'foreign' } as never, next, options)).rejects.toMatchObject({ code: 'CALENDAR_INPUT_INVALID' });
      await expect(api.reviewChange(review.selection, { signal: AbortSignal.abort() })).rejects.toThrow();
      expect(read).not.toHaveBeenCalled();
      expect(accept).not.toHaveBeenCalled();
      const selection = { ...review.selection }, reading = api.reviewChange(selection);
      selection.seriesId = 'changed';
      expect(await reading).toEqual(review);
      expect(read.mock.calls[0]?.[1]).toBe('calendar.series.reviewChange');
      expect(read.mock.calls[0]?.[2]).toMatchObject({ selection: review.selection, actor: { manageAll: true, userId: 'staff' } });
      const proposed = { ...next, template: { ...next.template } }, captured = { ...review };
      const saving = api.change(captured, proposed, options);
      captured.manifest = 'b'.repeat(64); proposed.template.title = 'Retargeted';
      expect(await saving).toEqual(plan);
      expect(accept.mock.calls[0]?.slice(1)).toEqual([next, 'change', review]);
      const other = f.session('other', { manager: true });
      read.mockImplementationOnce(async <T>() => { other.revoke(); return review as T; });
      await expect(forSession(other).reviewChange(review.selection)).rejects.toThrow();
      const late = api.change(review, next, options);
      staff.revoke();
      await expect(late).rejects.toThrow();
      expect(accept).toHaveBeenCalledTimes(1);
    } finally { read.mockRestore(); accept.mockRestore(); }
  } finally {
    closing.abort();
    try { await app.dispose(); } finally { await f.close(); }
  }
});
