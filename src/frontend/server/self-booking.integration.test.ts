/** Loopback-only production composition, actual persisted Guardian and native
 * calendar actor. Receipt reconciliation survives a complete owner restart. */
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allocateSyntheticFixture } from '../../test-support/synthetic-fixture';
import { runPlatformDoctor } from '../../doctor/platform-doctor';
import type { CalendarBookingOffers, CalendarBookingOutcome } from '../../calendar/self-booking-contracts';
import { calendarHash } from '../../calendar/validation';
import { createCalendarClient } from '../client/calendar-client';
import type { FetchInit } from '../client/sdk';
import { createApp } from './app-factory';
import { defineZeroPlugin } from './server-extensions';
import type { ServerRouteServices } from './server-services';
import type { AppConfig } from './types';

const website = 'https://appointments.example.test';
const credentials = { username: 'test-scheduler', password: 'Fixture-only-password-123!' };
async function fixtureBytes(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const fingerprints: string[] = [];
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    fingerprints.push(path + (entry.isFile() ? createHash('sha256').update(await readFile(path)).digest('hex') : ''));
  }
  return fingerprints.sort();
}
function configuration(root: string, resourceId: string, typeId: string, inspect: (services: ServerRouteServices) => void): AppConfig {
  return {
    projectRoot: root,
    db: { mode: 'file', path: join(root, 'application.db'), synchronous: 'FULL' },
    systemDb: { mode: 'file', path: join(root, 'system.db'), synchronous: 'FULL' },
    tables: {}, migrate: true,
    auth: { bootstrap: 'public', registration: { mode: 'public' }, accountEmails: { passwordReset: false } },
    calendar: { timezone: 'UTC', rootDirectory: join(root, 'private-calendar'), recurrence: true, participants: { userEligibility: 'user' },
      selfBooking: { kind: 'calendar-self-booking-v1', publicOrigin: website, intakes: [
        { id: 'consultation', revision: 1, label: 'Book a consultation', appointmentType: { id: typeId, revision: 1 },
          providers: [{ alias: 'north', label: 'North office', resourceId }], requiredResourceIds: [],
          stepMinutes: 30, noticeMinutes: 30, horizonDays: 90, identities: ['member', 'approved-guest'], mode: 'instant' },
        { id: 'daily', revision: 1, label: 'Daily check', appointmentType: { id: typeId, revision: 1 },
          providers: [{ alias: 'north', label: 'North office', resourceId }], requiredResourceIds: [],
          stepMinutes: 1440, noticeMinutes: 30, horizonDays: 90, identities: ['approved-guest'], mode: 'instant' },
      ] } },
    logging: { preset: 'compliance', rootDirectory: join(root, 'private-audit'),
      metadataKeys: ['revision', 'resourceCount', 'status', 'sequence'] }, workflows: {}, jobs: true, workers: false, messaging: false, blog: false,
    email: false, ai: false, vector: false, kv: false, pdf: false,
    appDir: join(root, 'app'), outDir: join(root, 'build'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
    themeFoundation: 'legacy', frontendBuild: { version: 1, frontend: { themeFoundation: 'legacy', plugins: {} }, pluginIdentities: {} },
    serverPluginsDir: false, serverResourcesDir: false, serverMiddlewareDir: false,
    serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false, observability: { console: false },
    serverExtensions: [defineZeroPlugin({ name: 'booking-synthetic-audit', setup({ zero }) { inspect(zero); } })],
  };
}
async function verifyRecurringOffers(staff: ReturnType<typeof createCalendarClient>, resourceId: string,
  visitor: (method: string, input: unknown, key?: string) => Promise<Response>) {
  const day = 86_400_000, step = 1_800_000, intakeId = 'consultation';
  const start = (Math.floor(Date.now() / day) + 1) * day + day / 2;
  const iso = (at: number) => new Date(at).toISOString();
  const offers = async (at: number) => {
    const response = await visitor('offers', { intakeId, from: iso(at - step) });
    expect(response.status).toBe(200);
    return (await response.json() as { result: CalendarBookingOffers }).result.items;
  };
  const times = async (at: number) => (await offers(at)).map(item => item.startAt);
  const later = start + 63 * day;
  const earlierOffer = (await offers(later)).find(item => item.startAt === iso(later))!;
  expect(!!earlierOffer).toBe(true);
  const template = { resourceIds: [resourceId], title: 'Private repeat', appointmentType: null, visit: null, participants: [] };
  const plan = await staff.series.create({ kind: 'timed-series-v1', recurrence: { kind: 'timed-local-v1',
    localStart: iso(start).slice(0, -1), timeZone: 'UTC', durationMilliseconds: step, fold: 'earlier',
    rule: { frequency: 'daily', interval: 1, end: { kind: 'after', count: 90 } } },
    template: { ...template, bufferBeforeMinutes: 10, bufferAfterMinutes: 0 } }, { idempotencyKey: 'repeat' });
  expect(plan.state).toBe('published');
  // Day 63 is beyond the first publication. Sparse coverage must apply the
  // same buffer and end-exclusive boundaries as selected child occupancy.
  for (const at of [start, start + day, later]) {
    const available = await times(at);
    expect(available).not.toContain(iso(at - step));
    expect(available).not.toContain(iso(at));
    expect(available).toContain(iso(at + step));
  }
  const conflict = await visitor('confirm', { intakeId, slot: earlierOffer.slot, consent: true }, 'stale-slot');
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: 'CALENDAR_BOOKING_CONFLICT' });
  const children = await staff.appointments.query({ resourceIds: [resourceId], startAt: iso(start), endAt: iso(start + 2 * day) });
  const first = children.items.find(item => item.startAt === iso(start))!;
  const second = children.items.find(item => item.startAt === iso(start + day))!;
  await staff.series.editOne({ operation: 'cancel', appointmentId: first.id, expectedChildRevision: first.revision },
    { idempotencyKey: 'cancel-one' });
  expect(await times(start)).toContain(iso(start));
  const moved = start + day + 3 * step;
  await staff.series.editOne({ operation: 'replace', appointmentId: second.id, expectedChildRevision: second.revision, template,
    interval: { kind: 'timed-v1', startAt: iso(moved), endAt: iso(moved + step), timeZone: 'UTC', bufferBeforeMinutes: 10, bufferAfterMinutes: 0 } },
  { idempotencyKey: 'move-one' });
  const updated = await times(start + day);
  expect(updated).toContain(iso(start + day));
  expect(updated).not.toContain(iso(moved - step));
  expect(updated).not.toContain(iso(moved));
  expect(updated).toContain(iso(moved + step));
  expect(await times(later)).not.toContain(iso(later));
}

test('managed self-booking: anonymous guest proof reserves once; no private scope or appointment disclosure', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-managed-runtime' : join(tmpdir(), 'zero-calendar-managed'), 'self-booking');
  let app: Awaited<ReturnType<typeof createApp>> | undefined, origin = '';
  let services: ServerRouteServices;
  const json = { 'Content-Type': 'application/json' };
  const open = async (resource = 'unassigned', type = 'unassigned') => {
    app = await createApp(configuration(fixture.root, resource, type, value => { services = value; }));
    app.listen({ hostname: '127.0.0.1', port: 0, idleTimeout: 60 });
    origin = 'http://127.0.0.1:' + app.server!.port;
  };
  const auth = async (register: boolean) => {
    const response = await fetch(origin + (register ? '/auth/register' : '/auth/login'), { method: 'POST', headers: json,
      body: JSON.stringify(register ? { ...credentials, email: 'scheduler@example.test' } : credentials) });
    expect(response.status).toBe(200);
    const { accessToken } = await response.json() as { accessToken: string };
    const ack = await fetch(origin + '/api/_zero/logging/observations', { method: 'POST', headers: { ...json, Authorization: 'Bearer ' + accessToken },
      body: JSON.stringify({ observations: [], policyVersion: services.logging!.config.policyVersion }) });
    expect(ack.ok).toBe(true);
    await services.logging!.flush();
    return createCalendarClient(async <T>(path: string, init?: FetchInit) => {
      const result = await fetch(origin + path, { method: init?.method ?? 'GET', signal: init?.signal,
        headers: { ...json, Authorization: 'Bearer ' + accessToken }, ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
      const parsed = await result.json().catch(() => ({ code: 'non-json' })) as { code?: string };
      if (!result.ok) throw Object.assign(new Error('Synthetic request failed'), { body: parsed, status: result.status });
      return parsed as T;
    });
  };
  try {
    await mkdir(join(fixture.root, 'app'));
    await open();
    const setup = await auth(true);
    let resourceId: string, typeId: string;
    try {
      expect(await setup.capabilities.get()).toMatchObject({ selfBooking: true, manage: true });
      resourceId = (await setup.resources.create({ label: 'Private staff', kind: 'person', timeZone: 'UTC' }, { idempotencyKey: 'resource' })).id;
      typeId = (await setup.types.create({ label: 'Private appointment', durationMinutes: 30 }, { idempotencyKey: 'type' })).id;
    } finally { setup.clear(); }
    await app!.stop(true); app = undefined;
    // Finalize Bun's deferred SQLite statements before recording the
    // post-shutdown baseline, including empty WAL/SHM companion files.
    Bun.gc(true);
    await Bun.sleep(0);
    const before = await fixtureBytes(fixture.root);
    const report = runPlatformDoctor(configuration(fixture.root, resourceId, typeId,
      () => { throw new Error('Doctor must not start services'); }),
    { env: {}, projectRoot: fixture.root, usageAudit: false });
    const evidence = report.findings.filter(f => f.code.startsWith('calendar.'));
    expect(evidence.map(f => f.code)).toContain('calendar.owners.observed');
    expect(evidence.filter(f => f.severity === 'error')).toEqual([]);
    for (const value of [fixture.root, resourceId, typeId]) expect(JSON.stringify(evidence).includes(value)).toBe(false);
    expect(await fixtureBytes(fixture.root)).toEqual(before);
    await open(resourceId, typeId);
    const staff = await auth(false);
    try {
      const recipient = { kind: 'approved-guest' as const, reference: calendarHash('synthetic guest reference') };
      const { token } = await staff.selfBooking!.issue({ intakeId: 'consultation', ttlSeconds: 3600, verifiedContact: true, recipient },
        { idempotencyKey: 'invite' });
      expect(!!token).toBe(true);
      const visitor = (method: string, input: unknown, key?: string, proof = token) => fetch(origin + '/api/calendar-public/booking/' + method, {
        method: 'POST', headers: { ...json, Origin: website, 'X-Zero-Booking': 'v1' },
        body: JSON.stringify({ token: proof, input, options: key ? { idempotencyKey: key } : {} }) });
      const search = { intakeId: 'consultation', from: new Date(Date.now() + 3600000).toISOString() };
      expect((await visitor('offers', search, undefined, 'invalid')).status).toBe(404);
      expect((await fetch(origin + '/api/calendar/booking/pending', { method: 'POST', headers: json, body: '{}' })).status).toBe(401);
      await verifyRecurringOffers(staff, resourceId, visitor);
      // Distinct cold UTC days can exceed a single bounded native retry.
      // Resume exactly at the first unchecked candidate, without skipping it.
      const daily = await staff.selfBooking!.issue({ intakeId: 'daily', ttlSeconds: 3600, verifiedContact: true, recipient },
        { idempotencyKey: 'daily-invite' });
      const day = 86_400_000;
      let cursor = Math.floor(Date.now() / day) * day + 50 * day;
      for (let turn = 0; turn < 2; turn++) {
        const from = new Date(cursor).toISOString();
        const response = await visitor('offers', { intakeId: 'daily', from }, undefined, daily.token);
        expect(response.status).toBe(200);
        const { result } = await response.json() as { result: CalendarBookingOffers };
        expect(result.items[0]?.startAt).toBe(from);
        cursor += result.items.length * day;
        expect(result.nextFrom).toBe(new Date(cursor).toISOString());
      }
      const page = await visitor('offers', search);
      expect(page.status).toBe(200);
      const offers = (await page.json() as { result: CalendarBookingOffers }).result;
      expect(offers.items.length).toBeGreaterThan(0);
      const submit = { intakeId: 'consultation', slot: offers.items[0]!.slot, consent: true };
      const booked = await visitor('confirm', submit, 'accept');
      expect(booked.status).toBe(200);
      const receipt = (await booked.json() as { result: CalendarBookingOutcome }).result;
      expect(receipt).toMatchObject({ status: 'confirmed', requestId: 'accept', provider: { alias: 'north' } });
      for (const privateValue of [resourceId, typeId, recipient.reference, 'Private', token!]) {
        expect(JSON.stringify([offers, receipt]).includes(privateValue)).toBe(false);
      }
      expect((await visitor('confirm', submit, 'different')).status).toBe(404);
      expect(await (await visitor('confirm', submit, 'accept')).json()).toEqual({ result: receipt });
      const appointments = await staff.appointments.query({ resourceIds: [resourceId], startAt: receipt.startAt, endAt: receipt.endAt });
      expect(appointments.items).toHaveLength(1);
      expect(appointments.items[0]!.title).toBe('Private appointment');
    } finally { staff.clear(); }
  } finally {
    if (app) await app.stop(true);
    await fixture.cleanup();
  }
}, 120000);
