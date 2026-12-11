import { expect, test } from 'bun:test';
import type { CalendarSeriesChangeReview, CalendarSeriesChangeSelection, CalendarTimedSeriesAuthoring } from '../../calendar/series-api';
import { createCalendarClient } from './calendar-client';
import type { FetchInit } from './sdk';

const selection = { seriesId: 'original', scope: 'following', appointmentId: 'anchor', exceptions: 'replace' } as const;
const review: CalendarSeriesChangeReview = { selection, affected: 3, exceptions: 1, nominalKey: '2031-01-02T10:00:00.000', manifest: 'a'.repeat(64) };
const series: CalendarTimedSeriesAuthoring = {
  kind: 'timed-series-v1', recurrence: { kind: 'timed-local-v1', localStart: review.nominalKey, timeZone: 'UTC',
    durationMilliseconds: 1800000, fold: 'earlier', rule: { frequency: 'daily', interval: 1, end: { kind: 'after', count: 3 } } },
  template: { resourceIds: ['staff'], title: 'Updated', appointmentType: null, visit: null, participants: [],
    bufferBeforeMinutes: 0, bufferAfterMinutes: 0 },
};
const options = { idempotencyKey: 'bulk-key' };
const plan = { acceptance: { operation: 'series.plan.accepted', requestId: options.idempotencyKey, seriesId: 'successor',
  controlRevision: 1, preparationId: 'prep', basePublicationId: null }, state: 'preparing', blockedCode: null, publication: null } as const;

test('series review and change use closed, detached POST bodies and the original receipt key', async () => {
  const calls: { path: string; init?: FetchInit }[] = [];
  const client = createCalendarClient(async <T>(path: string, init?: FetchInit) => {
    calls.push({ path, init });
    return (path.endsWith('/reviewChange') ? review : path.endsWith('/change') ? plan : { receipt: plan }) as T;
  });
  try {
    const controller = new AbortController();
    const proposed = { ...selection, seriesId: String(selection.seriesId) };
    const reading = client.series.reviewChange(proposed, { signal: controller.signal });
    proposed.seriesId = 'other';
    const captured = await reading;
    expect(captured).toEqual(review);
    expect(Object.isFrozen(captured.selection)).toBe(true);
    const updated = { ...series, template: { ...series.template } };
    const changing = client.series.change(captured, updated, { ...options, signal: controller.signal });
    updated.template.title = 'Modified while waiting';
    expect(await changing).toEqual(plan);
    expect(await client.series.receipt(options.idempotencyKey)).toEqual(plan);
    expect(calls[0]).toMatchObject({ path: '/api/calendar/series/reviewChange', init: { method: 'POST', body: { selection } } });
    expect(calls[1]).toMatchObject({ path: '/api/calendar/series/change', init: { method: 'POST', body: { review, series, options } } });
    expect(calls[2]?.path).toBe('/api/calendar/series/receipts/bulk-key');
    controller.abort();
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    expect(calls[1]?.init?.signal?.aborted).toBe(true);
  } finally { client.clear(); }
});

test('a missing review, invalid scope or extra authority cannot dispatch a create', async () => {
  let calls = 0;
  const client = createCalendarClient(async () => { calls++; throw new Error('Never dispatched'); });
  try {
    for (const value of [undefined, null, {}, { ...review, exceptions: 4 }, { ...review, manifest: 'invalid' },
      { ...review, principal: 'caller' }, { ...review, selection: { ...selection, appointmentId: undefined } }])
      await expect(client.series.change(value as CalendarSeriesChangeReview, series, options)).rejects.toThrow();
    for (const value of [{ ...selection, scope: 'unstarted' }, { ...selection, actor: 'caller' }, { ...selection, scope: 'all' }])
      await expect(client.series.reviewChange(value as CalendarSeriesChangeSelection)).rejects.toThrow();
    expect(calls).toBe(0);
  } finally { client.clear(); }
});

test('mismatched reviews fail closed; invalid change acknowledgments require original-key reconciliation', async () => {
  let reply: unknown;
  const client = createCalendarClient(async <T>() => reply as T);
  try {
    for (reply of [{ ...review, selection: { ...selection, appointmentId: 'different' } },
      { ...review, selection: { ...selection, exceptions: 'reject' } }, { ...review, affected: 513 }, { ...review, private: true }])
      await expect(client.series.reviewChange(selection)).rejects.toMatchObject({ name: 'CalendarReadError' });
    for (reply of [null, { ...plan, acceptance: { ...plan.acceptance, requestId: 'different' } },
      { ...plan, acceptance: { ...plan.acceptance, seriesId: selection.seriesId } }])
      await expect(client.series.change(review, series, options)).rejects.toMatchObject({
        name: 'CalendarMutationError', outcome: 'unknown', idempotencyKey: options.idempotencyKey, requiresReconciliation: true });
  } finally { client.clear(); }
});
