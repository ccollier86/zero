/** Real native UI against a read-only synthetic calendar adapter. No server or database. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Page } from 'playwright';
import { buildPlatformStyles } from '../../../frontend/server/style-bundle';
import { allocateSyntheticFixture } from '../../../test-support/synthetic-fixture';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable, type PlaywrightTestBrowserLease } from '../../../test-support/playwright-test-browser';

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
let lease: PlaywrightTestBrowserLease | undefined, script = '', css = '';
beforeAll(async () => {
  if (!playwrightTestBrowserAvailable) return;
  const root = process.platform === 'darwin' ? '/Volumes/code-bank/tmp/scratch/zero-platform' : process.env.TMPDIR;
  if (!root) throw new Error('Provide a project scratch TMPDIR for the browser fixture');
  const fixture = await allocateSyntheticFixture(root, 'calendar-staff-browser');
  try {
    const bundle = await Bun.build({ entrypoints: [import.meta.dir + '/staff-workspace.browser-fixture.tsx'], target: 'browser', format: 'iife' });
    if (!bundle.success) throw new Error('Calendar fixture compilation failed: ' + bundle.logs.map(item => item.message).join('; '));
    script = await bundle.outputs.find(item => item.path.endsWith('.js'))!.text();
    css = await Bun.file((await buildPlatformStyles(fixture.root, fixture.root + '/no-app')).cssPath).text();
    for (const file of bundle.outputs) if (file.path.endsWith('.css')) css += '\n' + await file.text();
  } finally { await fixture.cleanup(); }
  lease = await acquirePlaywrightTestBrowser();
}, 55_000);
afterAll(async () => { await lease?.releaseAndWait(); });

async function withStaff(run: (page: Page) => Promise<void>, mobile = false) {
  const page = await lease!.browser.newPage({ viewport: { width: mobile ? 390 : 1100, height: 890 }, reducedMotion: mobile ? 'reduce' : 'no-preference' });
  try {
    page.setDefaultTimeout(4500);
    await page.route('**/*', route => route.request().url() === 'https://calendar.invalid/'
      ? route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
    await page.goto('https://calendar.invalid/');
    page.on('pageerror', error => console.error(error.message.slice(0, 300)));
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    await page.getByRole('button', { name: 'Manage', exact: true }).waitFor();
    await run(page);
  } finally { await page.close(); }
}

browserTest('staff filters return a real empty selection and pin headers and time gutter across fifteen calendars', () => withStaff(async page => {
  await page.locator('summary').filter({ hasText: 'Locations and regions' }).click();
  await page.getByText('Remote', { exact: true }).click();
  await page.getByText('No matching calendars.', { exact: true }).waitFor();
  await page.getByText('Clear geography').click();
  for (let i = 1; i <= 15; i++) await page.getByText('Staff ' + i, { exact: true }).click();
  await page.locator('[data-column-heading]').last().waitFor();
  expect(await page.locator('[data-column-heading]').count()).toBe(15);
  const pinned = await page.locator('.calendar-scroll').evaluate(view => {
    const gutter = view.querySelector('.calendar-time-axis')!, heading = view.querySelector('.calendar-column-heading')!;
    const left = gutter.getBoundingClientRect().left, top = heading.getBoundingClientRect().top;
    view.scrollBy(1800, 450);
    return view.scrollLeft > 500 && view.scrollTop > 20 && Math.abs(gutter.getBoundingClientRect().left - left) < 2 && Math.abs(heading.getBoundingClientRect().top - top) < 2;
  });
  expect(pinned).toBe(true);
}), 24_000);

browserTest('mobile native management and clinical status review require explicit reason', () => withStaff(async page => {
  await page.getByRole('button', { name: 'Manage', exact: true }).click();
  await page.getByRole('button', { name: 'New calendar' }).click();
  await page.getByLabel('Calendar name').fill('Synthetic team');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await page.getByLabel('Calendar name').waitFor({ state: 'hidden' });
  await page.getByText('Back to schedule').click();
  await page.getByText('Staff 1', { exact: true }).click();
  await page.locator('[data-schedule-event]').click();
  await page.getByText('Review visit progress…').click();
  await page.getByLabel('Reason (required)').waitFor();
  const confirm = page.getByRole('button', { name: 'Confirm visit change' });
  expect(await confirm.isDisabled()).toBe(true);
  await page.getByLabel('Reason (required)').fill('Synthetic reason');
  expect(await confirm.isEnabled()).toBe(true);
}, true), 25_000);

browserTest('native repeat review submits series once and retains original identity on transport loss', () => withStaff(async page => {
  await page.getByText('Staff 1', { exact: true }).click();
  await page.getByRole('button', { name: 'New appointment' }).click();
  await page.getByLabel('Appointment title').fill('Synthetic series');
  await page.getByRole('button', { name: 'Recurrence', exact: true }).click();
  await page.getByText('Weekly on Monday', { exact: true }).click();
  await page.getByText('Review series…').click();
  await page.getByRole('button', { name: 'Create series' }).click();
  await page.getByText('Check original request').waitFor();
  expect(JSON.parse(await page.locator('output').textContent() ?? '')).toMatchObject({
    kind: 'timed-series-v1', template: { title: 'Synthetic series', resourceIds: ['staff-0'] },
    recurrence: { localStart: '2026-11-16T09:00:00.000', timeZone: 'UTC', rule: { frequency: 'weekly', weekdays: [1] } },
  });
}), 25_000);
