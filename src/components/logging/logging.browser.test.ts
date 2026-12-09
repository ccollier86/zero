/** Production CSS and shared controls exercised in isolated local Chromium. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { buildPlatformStyles } from '../../frontend/server/style-bundle';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable, type PlaywrightTestBrowserLease } from '../../test-support/playwright-test-browser';
const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
let browser: Browser, lease: PlaywrightTestBrowserLease | undefined, bundle = '', css = '';
const faults: string[] = [];
beforeAll(async () => {
  if (!playwrightTestBrowserAvailable) return;
  const directory = await mkdtemp(join(tmpdir(), 'zero-logging-ui-'));
  try {
    const styles = await buildPlatformStyles(directory, join(directory, 'absent-app')); css = await Bun.file(styles.cssPath).text();
    const compile = Bun.spawn([process.execPath, '--no-env-file', 'build', `${import.meta.dir}/logging.browser-fixture.tsx`, '--target=browser', '--format=iife', '--define', 'process.env.NODE_ENV="test"', '--outdir', directory], { stdout: 'pipe', stderr: 'pipe' });
    const [exit, stderr] = await Promise.all([compile.exited, new Response(compile.stderr).text()]); if (exit) throw new Error(stderr);
    bundle = await Bun.file(join(directory, 'logging.browser-fixture.js')).text();
    const componentCss = Bun.file(join(directory, 'logging.browser-fixture.css')); if (await componentCss.exists()) css += '\n' + await componentCss.text();
  } finally { await rm(directory, { recursive: true, force: true }); }
  lease = await acquirePlaywrightTestBrowser(); browser = lease.browser;
}, 60000);
afterAll(() => { lease?.release(); expect(faults).toEqual([]); });

browserTest('record identity, committed differences and exact live rolling totals are visible without opening technical details', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
  try {
    await page.goto('https://zero-logging.invalid/?changes=1'); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle });
    const target = page.getByRole('button', { name: 'Show history for Projects invoice-7', exact: true }); await target.waitFor();
    await page.getByText('Status: draft → approved · Private note changed (values private)', { exact: true }).waitFor();
    const footer = page.locator('[data-slot="data-table-page-count"]');
    expect(await footer.getAttribute('aria-label')).toBe('20 records on this page · 65 total');
    expect(await page.getByRole('combobox', { name: 'Rows per page', exact: true }).textContent()).toBe('20');
    await page.getByRole('button', { name: 'Add synthetic activity', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-slot="data-table-page-count"]')?.getAttribute('aria-label') === '20 records on this page · 66 total');
    const total = footer.locator('[data-value="66"]'); expect(await total.count()).toBe(1);
    const tops = await total.locator('[data-slot="data-table-digit"]').evaluateAll(digits => digits.map(digit => digit.getBoundingClientRect().top));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Event evidence', exact: true });
    await dialog.getByRole('heading', { name: 'What changed', exact: true }).waitFor();
    expect(await dialog.getByText('draft', { exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByText('approved', { exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByText('invoice-7', { exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByText('Changed · values private', { exact: true }).isVisible()).toBe(true);
    const directory = process.env.LOGGING_SCREENSHOTS;
    if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: join(directory, 'committed-record-differences.png'), fullPage: true }); }
    await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    await target.click();
    await page.waitForFunction(() => document.querySelector('[data-slot="data-table-page-count"]')?.getAttribute('aria-label') === '1 records on this page · 1 total');
    expect(await page.locator('[data-row-id]').count()).toBe(1);
  } finally { await page.close(); }
}, 30000);

browserTest('native live inserts preserve rows and pagination, use the existing incoming-record control and mask old-scope evidence', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>' }) : route.abort());
  try {
    await page.goto('https://zero-logging.invalid/'); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle });
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).evaluate(e => { (window as any).__loggingRow = e.closest('[data-row-id]'); });
    await page.getByRole('button', { name: 'Add synthetic activity', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-66', exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).__loggingRow.isConnected)).toBe(true);
    expect(await page.getByRole('button', { name: 'New activity available · show latest', exact: true }).count()).toBe(0);
    expect(await page.locator('[data-slot="data-table-skeleton-body"]').count()).toBe(0);
    expect(await page.locator('[data-row-id=\'["fixture-source","event-66"]\']').getAttribute('data-table-fresh')).toBe('');
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-46', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add synthetic activity', exact: true }).click();
    await page.getByRole('button', { name: 'Reveal 1 new records', exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Inspect event event-46', exact: true }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Inspect event event-67', exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Reveal 1 new records', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-67', exact: true }).waitFor();
    const directory = process.env.LOGGING_SCREENSHOTS;
    if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: join(directory, 'logging-workspace-desktop.png'), fullPage: true }); }
    await page.getByRole('button', { name: 'Inspect event event-67', exact: true }).click();
    await page.getByRole('dialog', { name: 'Event evidence', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Technical details', exact: true }).click();
    await page.getByRole('heading', { name: 'Trace and provenance', exact: true }).waitFor();
    await page.getByText('This is one retained event, not proof that an entire workflow completed.', { exact: false }).waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'));
    if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: join(directory, 'logging-evidence-desktop.png'), fullPage: true }); }
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Change synthetic scope', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-67', exact: true }).waitFor();
    expect(await page.getByRole('cell', { name: 'tenant-a-user', exact: true }).count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    const columns = await page.locator('[data-slot="table"]').evaluate(table => {
      const headers = [...table.querySelectorAll('thead th')].map(cell => cell.getBoundingClientRect());
      const cells = [...table.querySelector('[data-row-id]')!.querySelectorAll('td')].map(cell => cell.getBoundingClientRect());
      return headers.map((header, i) => ({ width: header.width, delta: Math.abs(header.x - cells[i]!.x) }));
    });
    expect(columns.every(column => column.width > 40 && column.delta < 1)).toBe(true);
    await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'));
    if (directory) await page.screenshot({ path: join(directory, 'logging-mobile-dark.png'), fullPage: true });
  } finally { await page.close(); }
}, 30000);

browserTest('native row keyboard inspection restores focus and masks an already-open dialog on scope retirement', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
  try {
    await page.goto('https://zero-logging.invalid/'); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle });
    const row = page.locator('[data-row-id]').first(); await row.waitFor(); await row.focus(); await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Event evidence', exact: true }); await dialog.waitFor();
    await dialog.getByRole('heading', { name: 'Record read', exact: true }).waitFor();
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    // Logical dismissal precedes scene cleanup and its owned focus return.
    await page.waitForFunction(() => document.activeElement?.matches('[data-row-id]'));
    expect(await row.evaluate(element => element === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter'); await dialog.waitFor();
    // An external authority update is not a UI click through the modal backdrop.
    await page.evaluate(() => (window as any).__loggingChangeScope());
    await dialog.getByRole('status').waitFor();
    expect(await dialog.getByText('tenant-a-user', { exact: true }).count()).toBe(0);
    expect(await dialog.locator('[data-slot="logging-event-detail"]').count()).toBe(0);
  } finally { await page.close(); }
}, 30000);

browserTest('disconnected evidence masks, reconnects and uses real filter grammar with removable criteria', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
  try {
    await page.goto('https://zero-logging.invalid/'); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle });
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Toggle live connection', exact: true }).click();
    await page.getByText('Protected evidence is hidden while the connection is revalidated.', { exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Toggle live connection', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    await page.getByRole('button', { name: 'More filters', exact: true }).click();
    await page.getByLabel('Exact activity code', { exact: true }).fill('Record.READ');
    await page.keyboard.press('Escape');
    const before = await page.evaluate(() => (window as any).__loggingQueries.length);
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.getByText('Activity must be an exact lowercase code, such as record.read.', { exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).__loggingQueries.length)).toBe(before);
    await page.getByRole('button', { name: 'More filters', exact: true }).click();
    await page.getByLabel('Exact activity code', { exact: true }).fill('record.read');
    await page.getByLabel('Exact resource type', { exact: true }).fill('record');
    await page.getByLabel('Session ID', { exact: true }).fill('fixture-session');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.getByRole('button', { name: 'Remove Session ID filter', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).__loggingQueries.some((q: any) => q.targetType === 'record' && q.sessionId === 'fixture-session' && q.action === 'record.read'))).toBe(true);
    await page.getByRole('button', { name: 'Remove Session ID filter', exact: true }).click();
    expect(await page.getByRole('button', { name: 'Remove Session ID filter', exact: true }).count()).toBe(0);
    await page.getByRole('tab', { name: 'Diagnostics', exact: true }).click();
    await page.getByRole('tabpanel').getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
  } finally { await page.close(); }
}, 30000);

browserTest('a committed burst refreshes one native page without blanking retained rows or adding a custom reveal button', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
  try {
    await page.goto('https://zero-logging.invalid/'); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle });
    const retained = page.getByRole('button', { name: 'Inspect event event-65', exact: true });
    await retained.waitFor(); await retained.evaluate(element => { (window as any).__retainedLoggingCell = element.closest('[data-row-id]'); });
    const count = () => page.evaluate(() => (window as any).__loggingQueries.filter((query: any) => query.limit === 20 && !query.eventIds).length);
    const before = await count();
    await page.getByRole('button', { name: 'Add synthetic burst', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-68', exact: true }).waitFor();
    expect(await count()).toBe(before + 1);
    expect(await page.evaluate(() => (window as any).__retainedLoggingCell.isConnected)).toBe(true);
    expect(await page.locator('[data-slot="data-table-skeleton-body"]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'New activity available · show latest', exact: true }).count()).toBe(0);
  } finally { await page.close(); }
}, 30000);

browserTest('individual-user filters apply to live arrivals without exposing the previous authorization scope', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
  try {
    await page.goto('https://zero-logging.invalid/'); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle });
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    const filter = async (actor: string) => {
      await page.getByRole('button', { name: /^More filters/ }).click();
      await page.getByLabel('User ID', { exact: true }).fill(actor);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    };
    await filter('tenant-a-user');
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add synthetic activity', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-66', exact: true }).waitFor();
    await filter('tenant-b-user');
    await page.getByText('No retained events match these filters.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add synthetic activity', exact: true }).click();
    expect(await page.getByRole('button', { name: 'Inspect event event-67', exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Change synthetic scope', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-67', exact: true }).waitFor();
    expect(await page.getByRole('cell', { name: 'tenant-a-user', exact: true }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Show activity by Jordan Example', exact: true }).count()).toBeGreaterThan(0);
  } finally { await page.close(); }
}, 30000);

browserTest('readable user photos and activity/table choices filter server results while exact evidence stays behind technical details', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>' }) : route.abort());
  try {
    await page.goto('https://zero-logging.invalid/?readable=1'); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle });
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    await page.locator('img[src^="blob:"]').first().waitFor();
    expect(await page.getByRole('button', { name: 'Show activity by Avery Example', exact: true }).count()).toBeGreaterThan(0);
    expect(await page.getByRole('cell', { name: 'System automation No recorded human initiator', exact: true }).count()).toBeGreaterThan(0);
    expect(await page.getByRole('cell', { name: 'tenant-a-user', exact: true }).count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__loggingPhotos.deliveries)).toBe(2);
    const directory = process.env.LOGGING_SCREENSHOTS;
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'));
    if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: join(directory, 'logging-readable-desktop.png'), fullPage: true }); }
    await page.getByRole('combobox', { name: 'Activity', exact: true }).click();
    await page.getByRole('option', { name: 'Created a record', exact: true }).click();
    await page.getByRole('combobox', { name: 'Table', exact: true }).click();
    await page.getByRole('option', { name: 'Projects', exact: true }).click();
    await page.getByRole('button', { name: 'Filter by user', exact: true }).click();
    await page.getByLabel('Search users', { exact: true }).fill('Blair');
    await page.getByRole('option', { name: /Blair Example/ }).click();
    expect(await page.evaluate(() => (window as any).__loggingQueries.some((q: any) => q.userId === 'tenant-a-second'))).toBe(false);
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-63', exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).__loggingQueries.some((q: any) => q.action === 'record.created' && q.targetType === 'table.items' && q.userId === 'tenant-a-second'))).toBe(true);
    expect(await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Inspect event event-63', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Event evidence', exact: true }); await dialog.waitFor();
    await dialog.getByRole('heading', { name: 'Created a record', exact: true }).waitFor();
    expect(await dialog.getByText('tenant-a-second', { exact: true }).count()).toBe(0);
    expect(await dialog.getByText('Blair Example', { exact: true }).count()).toBe(1);
    await dialog.getByRole('button', { name: 'Technical details', exact: true }).click();
    await dialog.getByText('tenant-a-second', { exact: true }).waitFor();
    expect(await dialog.getByText('record.created', { exact: true }).count()).toBe(1);
    if (directory) await page.screenshot({ path: join(directory, 'logging-readable-evidence.png'), fullPage: true });
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Show activity by Avery Example', exact: true }).first().click();
    await page.getByRole('button', { name: 'Remove User filter', exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).__loggingQueries.some((q: any) => q.userId === 'tenant-a-user'))).toBe(true);
    await page.getByRole('button', { name: 'Remove User filter', exact: true }).click();
    const revocations = await page.evaluate(() => (window as any).__loggingPhotos.revoked);
    await page.getByRole('button', { name: 'Change synthetic scope', exact: true }).click();
    await page.getByRole('button', { name: 'Show activity by Jordan Example', exact: true }).first().waitFor();
    expect(await page.getByRole('button', { name: 'Show activity by Avery Example', exact: true }).count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__loggingPhotos.revoked)).toBeGreaterThan(revocations);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  } finally { await page.close(); }
}, 30000);

browserTest('private photo failure does not hide names and a late retired-scope image can never acquire a display URL', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000); page.on('pageerror', error => faults.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith('https://zero-logging.invalid/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
  const open = async (query: string) => { await page.goto('https://zero-logging.invalid/' + query); await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle }); };
  try {
    await open('?avatars-disabled=1');
    await page.getByRole('button', { name: 'Show activity by Avery Example', exact: true }).first().waitFor();
    expect(await page.evaluate(() => (window as any).__loggingPhotos.directoryCalls)).toBe(0);
    await open('?no-photos=1');
    await page.getByRole('button', { name: 'Show activity by Avery Example', exact: true }).first().waitFor();
    expect(await page.locator('img[src^="blob:"]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Inspect event event-65', exact: true }).count()).toBe(1);
    await open('?hold-photos=1');
    await page.waitForFunction(() => (window as any).__loggingPhotos.deliveries > 0);
    expect(await page.locator('img[src^="blob:"]').count()).toBe(0);
    await page.getByRole('button', { name: 'Change synthetic scope', exact: true }).click();
    await page.getByRole('button', { name: 'Show activity by Jordan Example', exact: true }).first().waitFor();
    await page.locator('img[src^="blob:"]').first().waitFor();
    const created = await page.evaluate(() => (window as any).__loggingPhotos.created);
    await page.evaluate(() => (window as any).__releaseLoggingPhotos());
    await page.waitForFunction(() => (window as any).__loggingPhotos.completed === (window as any).__loggingPhotos.deliveries);
    expect(await page.evaluate(() => (window as any).__loggingPhotos.created)).toBe(created);
    expect(await page.getByRole('button', { name: 'Show activity by Avery Example', exact: true }).count()).toBe(0);
  } finally { await page.close(); }
}, 30000);
