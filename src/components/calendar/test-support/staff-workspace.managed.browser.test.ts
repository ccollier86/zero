/** Physical Guardian + Calendar file actor + application SDK + native staff UI in Chromium. */
import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { createApp } from '../../../frontend/server/app-factory';
import { buildPlatformStyles } from '../../../frontend/server/style-bundle';
import type { AppConfig } from '../../../frontend/server/types';
import { allocateSyntheticFixture } from '../../../test-support/synthetic-fixture';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable } from '../../../test-support/playwright-test-browser';

function configuration(root: string): AppConfig {
  return {
    projectRoot: root,
    db: { mode: 'file', path: join(root, 'application.db'), synchronous: 'FULL' },
    systemDb: { mode: 'file', path: join(root, 'system.db'), synchronous: 'FULL' },
    tables: {}, migrate: true,
    auth: { bootstrap: 'public', registration: { mode: 'public' }, accountEmails: { passwordReset: false } },
    calendar: { recurrence: true, clinical: true, timezone: 'UTC', rootDirectory: join(root, 'private-calendar') },
    workflows: {}, jobs: true, workers: false, messaging: false, blog: false, logging: false,
    email: false, ai: false, vector: false, kv: false, pdf: false,
    appDir: join(root, 'app'), outDir: join(root, 'build'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
    themeFoundation: 'legacy', frontendBuild: { version: 1, frontend: { themeFoundation: 'legacy', plugins: {} }, pluginIdentities: {} },
    serverPluginsDir: false, serverResourcesDir: false, serverMiddlewareDir: false,
    serverEndpointsDir: false, serverRoutesDir: false, resourceRoutes: false,
    observability: { console: false },
  };
}

async function register(page: Page, name: string) {
  expect(await page.evaluate(username => (window as Window & typeof globalThis & {
    replaceAccount(username: string): Promise<string | undefined>;
  }).replaceAccount(username), name)).toBe(name);
}

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
browserTest('managed native staff writes and clinical progress survive refresh; Guardian replacement withdraws details', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-managed-runtime' : join(tmpdir(), 'zero-calendar-managed'), 'calendar-staff-managed');
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let lease: Awaited<ReturnType<typeof acquirePlaywrightTestBrowser>> | undefined;
  let page: Page | undefined;
  try {
    await mkdir(join(fixture.root, 'app'));
    const bundle = await Bun.build({ entrypoints: [import.meta.dir + '/staff-workspace.managed.browser-fixture.tsx'], target: 'browser', format: 'iife' });
    if (!bundle.success) throw new Error('Calendar fixture compilation failed: ' + bundle.logs.map(item => item.message).join('; '));
    const script = await bundle.outputs.find(item => item.path.endsWith('.js'))!.text();
    let css = await Bun.file((await buildPlatformStyles(fixture.root, fixture.root + '/app')).cssPath).text();
    for (const file of bundle.outputs) if (file.path.endsWith('.css')) css += '\n' + await file.text();
    app = await createApp(configuration(fixture.root));
    app.listen({ hostname: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1:' + app.server!.port;
    lease = await acquirePlaywrightTestBrowser();
    page = await lease.browser.newPage();
    const streams = new Set<string>();
    page.on('response', response => {
      if (response.status() >= 500) console.warn('Managed Calendar HTTP response:', response.status(), response.request().method(), new URL(response.url()).pathname);
    });
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/calendar/') && path.endsWith('/live')) streams.add(path);
    });
    page.setDefaultTimeout(12_000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      return url.pathname === '/staff' ? route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.continue();
    });
    await page.goto(origin + '/staff');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    await register(page, 'scheduler');
    await page.getByRole('button', { name: 'Manage', exact: true }).click();
    await page.getByRole('button', { name: 'New calendar' }).click();
    await page.getByLabel('Calendar name').fill('Synthetic staff');
    await page.getByRole('button', { name: 'Create calendar' }).click();
    await page.getByText('Back to schedule').click({ timeout: 23_000 });
    await page.getByText('Synthetic staff', { exact: true }).click();
    await page.getByRole('button', { name: 'New appointment' }).click();
    await page.getByLabel('Appointment title').fill('Private fixture visit');
    await page.getByRole('button', { name: 'Create appointment' }).click();
    await page.locator('[data-schedule-event]').click();
    await page.getByText('Review visit progress…').click();
    await page.getByRole('combobox', { name: 'Visit progress' }).click();
    await page.getByRole('option', { name: 'Checked in', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm visit change' }).click();
    await page.getByRole('button', { name: 'Reload authorized calendar data' }).click();
    await page.locator('[data-schedule-event]').click();
    await page.getByText(/Checked in · No lobby/).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Next day' }).click();
    await page.getByRole('button', { name: 'New appointment' }).click();
    await page.getByLabel('Appointment title').fill('Private fixture repeat');
    await page.getByRole('button', { name: 'Recurrence', exact: true }).click();
    await page.getByRole('option', { name: 'Custom repeat' }).click();
    await page.getByRole('radio', { name: 'After' }).click();
    await page.getByLabel('Repeat count').fill('3');
    await page.getByText('Apply repeat').click();
    await page.getByText('Review series…').click();
    await page.getByRole('button', { name: 'Create series' }).click();
    await page.locator('[data-schedule-event]').filter({ hasText: 'Private fixture repeat' }).click({ timeout: 23_000 });
    await page.getByText('Series actions…').waitFor();
    await page.getByText('Refresh series progress').waitFor();
    expect(await page.getByText('Review visit progress…').count()).toBe(0);
    expect([...streams]).toEqual(['/api/calendar/capabilities/live']);
    await register(page, 'other-staff');
    await page.getByText('Private fixture repeat').first().waitFor({ state: 'hidden' });
    await page.getByText('Series actions…').waitFor({ state: 'hidden' });
    expect(await page.locator('[data-schedule-event]').count()).toBe(0);
  } finally {
    try { await page?.close(); }
    finally {
      try { await lease?.releaseAndWait(); }
      finally {
        try { await app?.stop(true); }
        finally { await fixture.cleanup(); }
      }
    }
  }
}, 100_000);
