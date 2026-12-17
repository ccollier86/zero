/** Exercise the generated platform stylesheet, narrow screens and coarse pointers without a real account. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlatformStyles } from '../../frontend/server/style-bundle';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable, type PlaywrightTestBrowserLease } from '../../test-support/playwright-test-browser';

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
let lease: PlaywrightTestBrowserLease | undefined, script = '', css = '';
beforeAll(async () => {
  if (!playwrightTestBrowserAvailable) return;
  const base = process.platform === 'darwin' ? '/Volumes/code-bank/tmp/scratch/zero-platform' : tmpdir();
  const root = await mkdtemp(join(base, 'zero-auth-layout-'));
  try {
    const styles = await buildPlatformStyles(root, join(root, 'empty'));
    css = await Bun.file(styles.cssPath).text();
  } finally { await rm(root, { recursive: true, force: true }); }
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, 'auth-layout.browser-fixture.tsx')], target: 'browser', format: 'esm',
    define: { 'process.env.NODE_ENV': JSON.stringify('test') } });
  if (!build.success) throw new Error('Auth layout fixture build failed.');
  script = await build.outputs.find(file => file.kind === 'entry-point')!.text();
  lease = await acquirePlaywrightTestBrowser();
}, 60000);
afterAll(() => lease?.release());

/** The local fixture disables auth and renders native controls against actual platform typography. */
async function open(path: string, width: number, height: number, rootSize: number) {
  const page = await lease!.browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  try {
    await page.route('http://auth-layout.test/**', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>' }));
    await page.goto('http://auth-layout.test/' + path);
    await page.addStyleTag({ content: css + '\nhtml {font-size:' + rootSize + 'px}' });
    await page.addScriptTag({ content: script, type: 'module' });
    await page.getByLabel('Username or email').waitFor();
    return page;
  } catch (error) { await page.close(); throw error; }
}

browserTest('short, narrow sign-in fits the screen with enlarged type, reachable fields and six visible OTP slots', async () => {
  const page = await open('', 320, 568, 20);
  try {
    const password = page.getByLabel('Password', { exact: true });
    await password.tap();
    await page.setViewportSize({ width: 320, height: 252 });
    const submit = page.getByRole('button', { name: 'Sign in', exact: true });
    await submit.scrollIntoViewIfNeeded();
    const box = (await submit.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(252);
    expect(await password.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(20);
    const digits = page.locator('[data-zero-auth-digit]');
    expect(await digits.count()).toBe(6);
    expect(await digits.evaluateAll(rows => rows.every(row => row.clientWidth > 20))).toBe(true);
    expect(await page.locator('[data-zero-auth-otp]').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.getByLabel('Username or email').scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    expect(await page.locator('[data-zero-auth-shell]').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.addStyleTag({ content: 'html {font-size:24px}' });
    expect(await password.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(24);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally { await page.close(); }
}, 30000);

browserTest('standalone login, registration, recovery and password controls retain touch sizing on a tablet', async () => {
  const page = await open('fields', 1024, 768, 14);
  try {
    const fields = page.locator('input[data-slot="input"]');
    expect(await fields.count()).toBeGreaterThanOrEqual(9);
    const sizes = await fields.evaluateAll(rows => rows.map(row => parseFloat(getComputedStyle(row).fontSize)));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
    await page.setViewportSize({ width: 320, height: 320 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally { await page.close(); }
}, 30000);

browserTest('auth follows the active palette, card density and enlarged input and touch roles', async () => {
  const page = await open('', 1024, 768, 16);
  try {
    const layout = page.locator('[data-zero-auth-layout]');
    const card = layout.locator('[data-slot=card]');
    const content = card.locator('[data-slot=card-content]');
    const glow = layout.locator('[data-zero-auth-glow]');
    const shadow = () => card.evaluate(el => getComputedStyle(el).boxShadow);
    const light = await shadow();
    expect(light).not.toBe('none');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    expect(await shadow()).not.toBe(light);
    await layout.evaluate(el => {
      el.setAttribute('data-zero-theme', 'next');
      el.setAttribute('data-zero-mode', 'light');
      el.setAttribute('data-zero-density', 'touch');
    });
    expect(await content.evaluate(el => getComputedStyle(el).paddingTop)).toBe('20px');
    const nextLight = await shadow();
    await layout.evaluate(el => el.setAttribute('data-zero-mode', 'dark'));
    expect(await shadow()).not.toBe(nextLight);
    const before = await glow.evaluate(el => getComputedStyle(el).backgroundImage);
    await page.addStyleTag({ content: `
      [data-zero-auth-layout][data-zero-theme] {
        --zero-theme-primary-fill: seagreen;
        --zero-theme-shadow-floating: none;
        --zero-card-padding: 12px;
        --zero-theme-hit-target-min: 52px;
        --zero-theme-radius-control: 10px;
        --zero-type-input-size: 21px;
        --zero-type-input-weight: 600;
      }
    ` });
    expect(await shadow()).toBe('none');
    expect(await glow.evaluate(el => getComputedStyle(el).backgroundImage)).not.toBe(before);
    expect(await content.evaluate(el => getComputedStyle(el).paddingTop)).toBe('12px');
    await page.setViewportSize({ width: 320, height: 320 });
    expect(await content.evaluate(el => getComputedStyle(el).paddingTop)).toBe('12px');
    const password = page.getByLabel('Password', { exact: true });
    expect(await password.evaluate(el => getComputedStyle(el).paddingInlineEnd)).toBe('52px');
    const reveal = (await page.getByRole('button', { name: 'Show password' }).boundingBox())!;
    expect(Math.min(reveal.width, reveal.height)).toBeGreaterThanOrEqual(52);
    const submit = page.getByRole('button', { name: 'Sign in', exact: true });
    expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    expect(await page.locator('[data-zero-auth-digit]').evaluateAll(digits => digits.length === 6 && digits.every(el => {
      const style = getComputedStyle(el);
      return style.fontSize === '21px' && style.fontWeight === '600' && style.borderRadius === '10px'
        && getComputedStyle(el.parentElement!).borderRadius === '10px' && el.getBoundingClientRect().height >= 52;
    }))).toBe(true);
    expect(await page.locator('[data-zero-auth-otp]').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally { await page.close(); }
}, 30000);
