/** Managed file actor + real Guardian + SDK + customer and staff surfaces in isolated Chromium contexts. */
import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { createApp } from '../../../frontend/server/app-factory';
import { defineZeroPlugin } from '../../../frontend/server/server-extensions';
import type { ServerRouteServices } from '../../../frontend/server/server-services';
import { buildPlatformStyles } from '../../../frontend/server/style-bundle';
import type { AppConfig } from '../../../frontend/server/types';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable } from '../../../test-support/playwright-test-browser';
import { allocateSyntheticFixture } from '../../../test-support/synthetic-fixture';

interface IDs { typeId: string; resourceId: string; secondaryId: string }
interface FixtureWindow extends Window {
  seed(): Promise<IDs>;
  mount(username: string): Promise<boolean>;
  pending(): Promise<unknown>;
  prepareRace(from: string): Promise<string>;
  race(): Promise<string>;
}
function config(root: string, inspect: (services: ServerRouteServices) => void, ids?: IDs): AppConfig {
  return {
    projectRoot: root,
    db: { mode: 'file', path: join(root, 'application.db'), synchronous: 'FULL' },
    systemDb: { mode: 'file', path: join(root, 'system.db'), synchronous: 'FULL' },
    tables: {}, migrate: true,
    auth: { bootstrap: 'public', registration: { mode: 'public' }, accountEmails: { passwordReset: false } },
    calendar: { timezone: 'UTC', rootDirectory: join(root, 'private-calendar'), participants: { userEligibility: 'user' },
      selfBooking: { kind: 'calendar-self-booking-v1', intakes: [
        { id: 'consult', revision: 1, label: 'Book a consultation', appointmentType: { id: ids?.typeId ?? 'unassigned', revision: 1 },
          providers: [{ alias: 'north', label: 'North office', resourceId: ids?.resourceId ?? 'unassigned' }],
          requiredResourceIds: [], stepMinutes: 30, noticeMinutes: 30, horizonDays: 7,
          identities: ['member'], mode: 'review-reserved', reviewSeconds: 600 },
        { id: 'race', revision: 1, label: 'Any provider', appointmentType: { id: ids?.typeId ?? 'unassigned', revision: 1 },
          providers: [{ alias: 'north', label: 'North office', resourceId: ids?.resourceId ?? 'unassigned' },
            { alias: 'south', label: 'South office', resourceId: ids?.secondaryId ?? 'alternate' }],
          requiredResourceIds: [], stepMinutes: 30, noticeMinutes: 30, horizonDays: 7, identities: ['member'], mode: 'instant' },
      ] } },
    workflows: {}, jobs: true, workers: false, messaging: false, blog: false, logging: false,
    email: false, ai: false, vector: false, kv: false, pdf: false,
    appDir: join(root, 'app'), outDir: join(root, 'build'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
    themeFoundation: 'legacy', frontendBuild: { version: 1, frontend: { themeFoundation: 'legacy', plugins: {} }, pluginIdentities: {} },
    serverPluginsDir: false, serverResourcesDir: false, serverMiddlewareDir: false,
    serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false, observability: { console: false },
    serverExtensions: [defineZeroPlugin({ name: 'booking-browser-synthetic', setup({ zero }) { inspect(zero); } })],
  };
}

async function request(page: Page, username: string) {
  expect(await page.evaluate(name => (window as unknown as FixtureWindow).mount(name), username)).toBe(false);
  await page.getByText('Times shown in UTC.').waitFor();
  await page.getByText('A temporary hold applies while your request is reviewed.').waitFor();
  const slots = page.getByRole('group', { name: 'Available appointment times' }).getByRole('button');
  expect(await slots.count()).toBeGreaterThan(0);
  await slots.first().click();
  const button = page.getByRole('button', { name: 'Request appointment' });
  expect(await button.isEnabled()).toBe(false);
  await page.getByRole('checkbox', { name: 'I agree to submit this appointment request.' }).click();
  await button.click();
  await page.getByText('Waiting for review').waitFor();
  await page.getByText('This time is held, but not confirmed.', { exact: false }).waitFor();
  expect(await page.getByText('Appointment confirmed').count()).toBe(0);
  expect(await page.getByText('Private', { exact: false }).count()).toBe(0);
}

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
browserTest('mobile member request reaches connected manager and approval; Guardian rechecks a suspended recipient', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-managed-runtime' : join(tmpdir(), 'zero-calendar-managed'), 'booking-browser');
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let lease: Awaited<ReturnType<typeof acquirePlaywrightTestBrowser>> | undefined;
  let services!: ServerRouteServices;
  const pages: Page[] = [];
  try {
    await mkdir(join(fixture.root, 'app'));
    const bundle = await Bun.build({ entrypoints: [import.meta.dir + '/self-booking.managed.browser-fixture.tsx'], target: 'browser', format: 'iife' });
    if (!bundle.success) throw new Error('Fixture compilation failed: ' + bundle.logs.map(item => item.message).join('; '));
    const script = await bundle.outputs.find(item => item.path.endsWith('.js'))!.text();
    let css = await Bun.file((await buildPlatformStyles(fixture.root, fixture.root + '/app')).cssPath).text();
    for (const file of bundle.outputs) if (file.path.endsWith('.css')) css += '\n' + await file.text();
    const start = async (ids?: IDs) => {
      app = await createApp(config(fixture.root, value => { services = value; }, ids));
      app.listen({ hostname: '127.0.0.1', port: 0, idleTimeout: 60 });
    };
    const open = async (mobile = false) => {
      const origin = 'http://127.0.0.1:' + app!.server!.port;
      const page = await lease!.browser.newPage(mobile ? { viewport: { width: 390, height: 844 } } : {});
      pages.push(page);
      page.setDefaultTimeout(15_000);
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        return url.pathname === '/book' ? route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.continue();
      });
      await page.goto(origin + '/book');
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: script });
      return page;
    };
    await start();
    lease = await acquirePlaywrightTestBrowser();
    const setup = await open();
    const ids = await setup.evaluate(() => (window as unknown as FixtureWindow).seed());
    await setup.close();
    await app!.stop(true); app = undefined;
    await start(ids);

    const member = await open(true);
    await request(member, 'booking-member');
    const denial = member.waitForResponse('**/api/calendar/booking/pending');
    await member.evaluate(() => (window as unknown as FixtureWindow).pending().catch(() => null));
    expect((await denial).status()).toBe(403);
    const users = services.auth.store!;
    const firstName = 'A'.repeat(120), lastName = 'B'.repeat(120);
    users.updateUser(users.getUserByUsername('booking-member')!.userId, { firstName, lastName });
    const manager = await open();
    expect(await manager.evaluate(() => (window as unknown as FixtureWindow).mount('booking-manager'))).toBe(true);
    await manager.getByRole('button', { name: 'Manage', exact: true }).click();
    await manager.getByRole('button', { name: 'Booking requests' }).click();
    await manager.getByText(firstName + ' ' + lastName + ' · North office', { exact: false }).waitFor();
    const approve = manager.getByRole('button', { name: 'Approve', exact: true });
    await approve.click();
    await manager.getByText('Appointment confirmed.', { exact: true }).waitFor();
    await manager.getByText('No requests awaiting review.').waitFor();
    await member.getByRole('button', { name: 'Check status' }).click();
    await member.getByText('Appointment confirmed', { exact: true }).waitFor();

    const other = await open(true);
    await request(other, 'booking-other');
    // Resolve all three personal offers before dispatching any of the three
    // competing physical writes. Each browser profile retains its own slot.
    const visitors = [member, other, await open(true)];
    const from = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const times = await Promise.all(visitors.map(page => page.evaluate(
      value => (window as unknown as FixtureWindow).prepareRace(value), from)));
    expect(new Set(times).size).toBe(1);
    const outcomes = await Promise.all(visitors.map(page => page.evaluate(() => (window as unknown as FixtureWindow).race())));
    expect(outcomes.sort()).toEqual(['CALENDAR_BOOKING_CONFLICT', 'confirmed:north', 'confirmed:south']);
    const reload = manager.getByRole('button', { name: 'Reload requests' });
    await reload.click();
    await approve.waitFor();
    expect(users.updateUser(users.getUserByUsername('booking-other')!.userId, { status: 'suspended' })?.status).toBe('suspended');
    const stale = manager.waitForResponse('**/api/calendar/booking/decide');
    await approve.click();
    expect((await stale).status()).toBe(404);
    await manager.getByText('Decision not accepted.', { exact: false }).waitFor();
    await reload.click();
    await manager.getByText('Unavailable account · North office', { exact: false }).waitFor();
    await manager.getByRole('button', { name: 'Decline', exact: true }).click();
    await manager.getByText('Request declined.', { exact: true }).waitFor();
    await manager.getByText('No requests awaiting review.').waitFor();
  } finally {
    try { await Promise.all(pages.filter(page => !page.isClosed()).map(page => page.close())); }
    finally {
      try { await lease?.releaseAndWait(); }
      finally {
        try { await app?.stop(true); }
        finally { await fixture.cleanup(); }
      }
    }
  }
}, 150_000);
