/** Physical createApp/Guardian/calendar/logging path. Only marked synthetic private state is admitted. */
import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allocateSyntheticFixture } from '../../test-support/synthetic-fixture';
import { createCalendarClient } from '../client/calendar-client';
import type { FetchInit } from '../client/sdk';
import { createApp } from './app-factory';
import { defineZeroPlugin } from './server-extensions';
import type { ServerRouteServices } from './server-services';
import type { AppConfig } from './types';

function configuration(root: string, logging: boolean, inspect: (zero: ServerRouteServices) => void): AppConfig {
  return {
    projectRoot: root,
    db: { mode: 'file', path: join(root, 'application.db'), synchronous: 'FULL' },
    systemDb: { mode: 'file', path: join(root, 'system.db'), synchronous: 'FULL' },
    tables: {}, migrate: true,
    auth: { bootstrap: 'public', registration: { mode: 'public' }, accountEmails: { passwordReset: false } },
    calendar: { recurrence: true, clinical: true, timezone: 'UTC', rootDirectory: join(root, 'private-calendar') },
    logging: logging ? { preset: 'compliance', rootDirectory: join(root, 'private-audit'),
      metadataKeys: ['revision', 'resourceCount', 'status', 'sequence'] } : false,
    workflows: {}, jobs: true, workers: false, messaging: false, blog: false,
    email: false, ai: false, vector: false, kv: false, pdf: false,
    appDir: join(root, 'app'), outDir: join(root, 'build'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
    themeFoundation: 'legacy', frontendBuild: { version: 1, frontend: { themeFoundation: 'legacy', plugins: {} }, pluginIdentities: {} },
    serverPluginsDir: false, serverResourcesDir: false, serverMiddlewareDir: false,
    serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false,
    observability: { console: false },
    serverExtensions: [defineZeroPlugin({ name: 'calendar-managed-inspection', setup({ zero }) { inspect(zero); } })],
  };
}


test('managed calendar starts its matching file actor, authenticates and reconciles current visit progress', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-managed-runtime' : join(tmpdir(), 'zero-calendar-managed'), 'calendar-advanced');
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    await mkdir(join(fixture.root, 'app'));
    app = await createApp(configuration(fixture.root, false, () => {}));
    app.listen({ hostname: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1:' + app.server!.port;
    const response = await fetch(origin + '/auth/register', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'scheduler', email: 'scheduler@example.test', password: 'Fixture-only-password-123!' }) });
    expect(response.status).toBe(200);
    const identity = await response.json() as { accessToken: string };
    const client = createCalendarClient(async <T>(path: string, init?: FetchInit) => {
      const result = await fetch(origin + path, { method: init?.method ?? 'GET', signal: init?.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + identity.accessToken },
        ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
      const parsed = await result.json().catch(() => ({ code: 'non-json' })) as { code?: string };
      if (!result.ok) throw Object.assign(new Error(parsed.code ?? 'Synthetic calendar request failed'), { body: parsed, status: result.status });
      return parsed as T;
    });
    try {
      expect(await client.capabilities.get()).toMatchObject({ recurrence: true, clinical: true });
      const resource = await client.resources.create({ label: 'Synthetic calendar', kind: 'person', timeZone: 'UTC' }, { idempotencyKey: 'resource' });
      expect((await client.resources.list()).items[0]?.allowed).toContain('manage');
      const item = await client.appointments.create({ resourceIds: [resource.id], title: 'Synthetic visit',
        startAt: '2031-01-01T12:00:00.000Z', endAt: '2031-01-01T13:00:00.000Z', timeZone: 'UTC' }, { idempotencyKey: 'visit' });
      const transitions = await client.appointments.transitions(item.id);
      const input = { stage: 'checked-in', waitingRoom: 'none', attention: 'running-late', policyRevision: transitions.policyRevision } as const;
      const control = { expectedRevision: item.revision, idempotencyKey: 'check-in' };
      const receipt = await client.appointments.setClinical(item.id, input, control);
      expect(receipt.revision).toBe(2);
      expect(await client.appointments.setClinical(item.id, input, control)).toEqual(receipt);
      expect(await client.appointments.get(item.id)).toMatchObject({ revision: 2, clinical: { stage: input.stage, attention: input.attention } });
      await expect(client.appointments.setClinical(item.id, { ...input, stage: 'waiting', waitingRoom: 'virtual' },
        { expectedRevision: 2, idempotencyKey: 'wrong-room' })).rejects.toMatchObject({ code: 'CALENDAR_TRANSITION_INVALID' });
      const newTime = { startAt: '2031-01-01T14:00:00.000Z', endAt: '2031-01-01T15:00:00.000Z',
        timeZone: 'UTC', bufferBeforeMinutes: 0, bufferAfterMinutes: 0, visit: { mode: 'video' as const } };
      const moveOptions = { expectedRevision: 2, idempotencyKey: 'move-after-arrival' };
      const rescheduled = await client.appointments.reschedule(item.id, newTime, moveOptions);
      expect((await client.appointments.get(item.id)).clinical).toMatchObject({ stage: 'scheduled', arrivedAt: null, waitingRoom: 'none' });
      const arrived = await client.appointments.setClinical(item.id, { ...input, stage: 'waiting', waitingRoom: 'virtual' },
        { expectedRevision: rescheduled.revision, idempotencyKey: 'virtual-lobby' });
      expect(await client.appointments.reschedule(item.id, newTime, moveOptions)).toEqual(rescheduled);
      expect((await client.appointments.get(item.id)).clinical?.waitingRoom).toBe('virtual');
      await client.appointments.cancel(item.id, { expectedRevision: arrived.revision, idempotencyKey: 'cancel-lobby' });
      expect((await client.appointments.get(item.id)).clinical).toBeUndefined();
      const day = await client.appointments.create({ title: 'Synthetic training', resourceIds: [resource.id],
        interval: { kind: 'all-day-local-v1', startDate: '2031-02-01', endDate: '2031-02-03', timeZone: 'UTC' } }, { idempotencyKey: 'day' });
      expect((await client.appointments.queryDates({ resourceIds: [resource.id], startDate: '2031-02-02', endDate: '2031-02-03' })).items.map(row => row.id)).toEqual([day.id]);
      const series = { kind: 'timed-series-v1', recurrence: { kind: 'timed-local-v1', localStart: '2031-01-02T10:00:00.000',
        timeZone: 'UTC', durationMilliseconds: 1800000, fold: 'earlier', rule: { frequency: 'daily', interval: 1, end: { kind: 'after', count: 3 } } },
        template: { resourceIds: [resource.id], title: 'Synthetic repeat', bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
          appointmentType: null, visit: null, participants: [] } } as const;
      const publication = await client.series.create(series, { idempotencyKey: 'repeat' });
      expect(publication.state).toBe('published');
      expect(await client.series.receipt('repeat')).toEqual(publication);
      expect(await client.series.create(series, { idempotencyKey: 'repeat' })).toEqual(publication);
      expect((await client.series.get(publication.acceptance.seriesId)).plan).toEqual(publication);
      const horizons = client.series.horizons!;
      expect(await horizons.get(publication.acceptance.seriesId)).toMatchObject({ seriesId: publication.acceptance.seriesId,
        selection: 'current-frontier', snapshot: 'separate-calendar-jobs-torrent-observations' });
      expect(await horizons.stopReceipt('no-stop')).toBeNull();
      expect(await horizons.redriveReceipt('no-redrive')).toBeNull();
      const range = { resourceIds: [resource.id], startAt: '2031-01-02T00:00:00.000Z', endAt: '2031-01-05T00:00:00.000Z' };
      const children = await client.appointments.query(range);
      expect(children.items.length).toBe(3);
      const target = children.items[1]!;
      expect(target.series?.seriesId).toBe(publication.acceptance.seriesId);
      const originalId = publication.acceptance.seriesId;
      const selection = { seriesId: originalId, scope: 'unstarted', exceptions: 'reject' } as const;
      const initial = await client.series.reviewChange(selection);
      expect(initial).toMatchObject({ affected: 3, exceptions: 0 });
      const cancel = { operation: 'cancel', appointmentId: target.id, expectedChildRevision: target.revision } as const;
      const audited = await client.series.editOne(cancel, { idempotencyKey: 'cancel-one' });
      expect(await client.series.reconcile(cancel, { idempotencyKey: 'cancel-one' })).toEqual(audited);
      expect((await client.appointments.get(target.id)).status).toBe('cancelled');
      await expect(client.series.change(initial, series, { idempotencyKey: 'stale' })).rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
      expect(await client.series.receipt('stale')).toBeNull();
      const review = await client.series.reviewChange(selection);
      expect(review).toMatchObject({ affected: 3, exceptions: 1 });
      await expect(client.series.change(review, series, { idempotencyKey: 'exception' })).rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
      const approval = await client.series.reviewChange({ ...selection, exceptions: 'replace' });
      const replacement = { ...series, template: { ...series.template, title: 'Replacement' } };
      const change = { idempotencyKey: 'replacement' };
      const successor = await client.series.change(approval, replacement, change);
      expect(successor.state).toBe('published');
      expect(successor.acceptance.seriesId).not.toBe(originalId);
      expect((await client.series.get(originalId)).successor).toEqual({ seriesId: successor.acceptance.seriesId, nominalKey: approval.nominalKey });
      expect((await client.series.get(successor.acceptance.seriesId)).predecessor).toEqual({ seriesId: originalId, nominalKey: approval.nominalKey });
      expect(await client.series.change(approval, replacement, change)).toEqual(successor);
      await expect(client.series.create(replacement, change)).rejects.toMatchObject({ code: 'CALENDAR_INTENT_CONFLICT' });
      const current = await client.appointments.query(range);
      expect(current.items.map(row => row.title)).toEqual(['Replacement', 'Replacement', 'Replacement']);
      await expect(client.appointments.get(target.id)).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
      const split = await client.series.reviewChange({ seriesId: successor.acceptance.seriesId,
        scope: 'following', appointmentId: current.items[1]!.id, exceptions: 'reject' });
      expect(split.affected).toBe(2);
      const moved = { ...series, recurrence: { ...series.recurrence, localStart: '2031-01-03T11:00:00.000',
        rule: { ...series.recurrence.rule, end: { kind: 'after', count: 2 } } } } as const;
      expect((await client.series.change(split, moved, { idempotencyKey: 'split' })).state).toBe('published');
      const afterSplit = await client.appointments.query(range);
      expect(afterSplit.items.map(row => row.title)).toEqual(['Replacement', 'Synthetic repeat', 'Synthetic repeat']);
      expect(afterSplit.items[0]?.id).toBe(current.items[0]?.id);
      const released = { resourceIds: [resource.id], title: 'Released slot', timeZone: 'UTC',
        startAt: '2031-01-03T10:00:00.000Z', endAt: '2031-01-03T10:30:00.000Z' };
      expect(await client.appointments.create(released, { idempotencyKey: 'released' })).toMatchObject({ revision: 1 });
      const open = { ...series, recurrence: { ...series.recurrence, localStart: '2031-03-01T10:00:00.000',
        rule: { frequency: 'daily', interval: 1, end: { kind: 'after', count: 90 } } },
        template: { ...series.template, bufferBeforeMinutes: 10 } } as const;
      const longPlan = await client.series.create(open, { idempotencyKey: 'beyond' });
      expect(longPlan.state).toBe('published');
      const remote = { resourceIds: [resource.id], title: 'Check future availability',
        startAt: '2031-05-03T09:30:00.000Z', endAt: '2031-05-03T09:51:00.000Z', timeZone: 'UTC' };
      await expect(client.appointments.create(remote, { idempotencyKey: 'future-conflict' })).rejects.toMatchObject({ code: 'CALENDAR_BOOKING_CONFLICT' });
      expect(await client.appointments.create({ ...remote, endAt: '2031-05-03T09:50:00.000Z' },
        { idempotencyKey: 'before-buffer' })).toMatchObject({ revision: 1 });
      const distant = await client.appointments.query({ ...range, startAt: '2031-03-01T00:00:00.000Z', endAt: '2031-03-03T00:00:00.000Z' });
      const shorten = await client.series.reviewChange({ seriesId: longPlan.acceptance.seriesId,
        scope: 'following', appointmentId: distant.items[1]!.id, exceptions: 'reject' });
      const shortened = { ...moved, recurrence: { ...moved.recurrence, localStart: '2031-03-02T11:00:00.000' } };
      expect((await client.series.change(shorten, shortened, { idempotencyKey: 'shorten' })).state).toBe('published');
      expect(await client.appointments.create({ ...remote, startAt: '2031-05-03T09:50:00.000Z' },
        { idempotencyKey: 'after-cut' })).toMatchObject({ revision: 1 });
      await expect(client.series.reviewChange({ seriesId: successor.acceptance.seriesId,
        scope: 'unstarted', exceptions: 'reject' })).rejects.toMatchObject({ code: 'CALENDAR_REVISION_CONFLICT' });
      const retained = afterSplit.items[1]!;
      const retainedSeries = retained.series!.seriesId;
      const revise = await client.series.reviewChange({ seriesId: retainedSeries, scope: 'unstarted', exceptions: 'reject' });
      const collision = await client.series.change(revise, series, { idempotencyKey: 'colliding' });
      expect(collision.state).toBe('aborted');
      expect(await client.series.receipt('colliding')).toEqual(collision);
      expect(await client.series.change(revise, series, { idempotencyKey: 'colliding' })).toEqual(collision);
      expect((await client.series.get(retainedSeries)).successor).toBeUndefined();
      expect((await client.appointments.get(retained.id)).id).toBe(retained.id);
    } finally { client.clear(); }
  } finally {
    if (app) await app.stop(true);
    await fixture.cleanup();
  }
}, 60000);
