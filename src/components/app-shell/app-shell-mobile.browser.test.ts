/** Qualify the transition from a short sign-in viewport to the actual authenticated shell. */
import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createApp } from '../../frontend/server/app-factory';
import { buildPlatformStyles } from '../../frontend/server/style-bundle';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable } from '../../test-support/playwright-test-browser';

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;

browserTest('mobile sign-in keeps zoom available, the sidebar reachable and workspace scrolling local', async () => {
  const base = process.platform === 'darwin' ? '/Volumes/code-bank/tmp/scratch/zero-platform' : tmpdir();
  const root = await mkdtemp(join(base, 'shell-mobile-'));
  const run = await acquirePlaywrightTestBrowser();
  let stop: (() => Promise<void>) | undefined;
  try {
    const appDir = join(root, 'app');
    await mkdir(appDir);
    const styles = await buildPlatformStyles(root, appDir);
    const css = await Bun.file(styles.cssPath).text();
    const bundle = await Bun.build({ entrypoints: [join(import.meta.dir, 'app-shell-mobile.browser-fixture.tsx')],
      target: 'browser', format: 'esm', splitting: true, define: { 'process.env.NODE_ENV': JSON.stringify('test') } });
    if (!bundle.success) throw new Error(bundle.logs.map(log => log.message).join('\n'));
    const entry = basename(bundle.outputs.find(file => file.kind === 'entry-point')!.path);
    const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = reservation.port!, origin = 'http://127.0.0.1:' + port;
    await reservation.stop(true);
    const app = await createApp({ projectRoot: root, appDir, outDir: join(root, 'out'), generatedDir: join(root, 'generated'),
      storageDir: join(root, 'storage'), app: { publicUrl: origin }, db: { mode: 'file', path: join(root, 'app.db') },
      systemDb: { mode: 'file', path: join(root, 'system.db') }, tables: {}, auth: { bootstrap: 'public' }, logging: false,
      ai: false, email: false, workflows: false, vector: false, pdf: false, kv: false, stateSync: false, observability: false,
      serverResourcesDir: false, serverPluginsDir: false, serverMiddlewareDir: false, serverEndpointsDir: false, serverRoutesDir: false });
    app.get('/_fixture/:asset', ({ params }) => {
      const file = bundle.outputs.find(item => basename(item.path) === params.asset);
      return file ? new Response(file, { headers: { 'Content-Type': file.type } }) : new Response(null, { status: 404 });
    });
    app.get('/login', () => new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>${css}</style><div id="root"></div><script type="module" src="/_fixture/${entry}"></script></html>`, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }));
    app.listen({ hostname: '127.0.0.1', port });
    stop = async () => { await app.stop(true); };
    const identity = { username: 'shell-reader', email: 'reader@example.test', password: 'Synthetic-shell-password-123' };
    const registered = await fetch(origin + '/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(identity) });
    expect(registered.ok).toBe(true);
    await registered.body?.cancel();
    const page = await run.browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 352 }, reducedMotion: 'reduce' });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.setDefaultTimeout(12000);
    try {
      await page.goto(origin + '/login');
      const username = page.locator('input[autocomplete=username]'), password = page.locator('input[type=password]');
      await username.fill(identity.username); await password.fill(identity.password);
      expect(await page.locator('meta[name=viewport]').getAttribute('content')).not.toMatch(/maximum-scale|user-scalable/);
      for (const input of [username, password]) expect(await input.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole('button', { name: 'Sign in', exact: true }).tap();
      const toggle = page.locator('header').getByRole('button', { name: 'Toggle Sidebar' });
      await toggle.waitFor();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBeCloseTo(1, 1);
      const rows = page.getByTestId('rows');
      // Exercise both the fixed workspace and the portaled sheet with a cutout on each axis.
      const device = run.browser.browserType().name() === 'chromium' ? await page.context().newCDPSession(page) : null;
      for (const [width, height] of [[320, 568], [412, 915], [667, 320], [844, 390], [820, 1024], [1280, 720]] as const) {
        await page.setViewportSize({ width, height });
        const top = device && width === 412 ? 47 : 0;
        const bottom = device && width === 412 ? 34 : 0;
        const side = device && (width === 667 || width === 844) ? 34 : 0;
        await device?.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, bottom, left: side, right: side } });
        await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const box = await toggle.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(side);
        expect(box!.y).toBeGreaterThanOrEqual(top);
        const area = await rows.boundingBox();
        expect(area!.y + area!.height).toBeLessThanOrEqual(height - bottom + 1);
        if (width < 768) expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true);
        await rows.evaluate(el => {
          el.scrollTop = el.scrollHeight;
          el.closest<HTMLElement>('[data-slot=sidebar-inset]')?.scrollTo(0, 600);
          el.closest<HTMLElement>('[data-zero-app-frame]')?.scrollTo(0, 600);
        });
        expect(await rows.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        expect((await toggle.boundingBox())!.y).toEqual(box!.y);
        if (width < 768) {
          const actions = page.locator('[data-slot=app-shell-actions]');
          expect(await actions.evaluate(el => {
            const bounds = el.getBoundingClientRect();
            return bounds.left >= 0 && bounds.right <= innerWidth + 1;
          })).toBe(true);
          expect(await actions.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          await actions.getByText('Filter appointments').scrollIntoViewIfNeeded();
          expect((await toggle.boundingBox())!.x).toEqual(box!.x);
          await toggle.tap();
          const sheet = page.getByRole('dialog');
          const last = sheet.getByText('Folder 28', { exact: true });
          await last.scrollIntoViewIfNeeded();
          const link = await last.boundingBox();
          expect(link!.x).toBeGreaterThanOrEqual(side);
          expect(link!.y + link!.height).toBeLessThanOrEqual(height - bottom + 1);
          expect((await sheet.boundingBox())!.width).toBeLessThanOrEqual(width);
          if (width === 412) {
            await sheet.getByRole('link', { name: 'Folder 27', exact: true }).tap();
            expect(await rows.getAttribute('data-path')).toBe('/first');
            expect(await sheet.isVisible()).toBe(true);
            await sheet.getByRole('link', { name: 'Folder 28', exact: true }).tap();
            expect(await rows.getAttribute('data-path')).toBe('/folder-27');
          } else if (width === 667) {
            await page.setViewportSize({ width: 844, height: 390 });
            await page.locator('[data-slot=sidebar-container]').waitFor();
            await page.setViewportSize({ width, height });
            await page.locator('[data-slot=sidebar-container]').waitFor({ state: 'detached' });
            expect(await sheet.isVisible()).toBe(false);
          } else {
            await page.keyboard.press('Escape');
          }
          await sheet.waitFor({ state: 'hidden' });
        } else {
          const nav = page.locator('[data-slot=sidebar-container]');
          await nav.waitFor();
          expect((await nav.boundingBox())!.x).toBeGreaterThanOrEqual(side);
          const folder = nav.getByRole('link', { name: 'Folder 28', exact: true });
          await folder.scrollIntoViewIfNeeded();
          const link = await folder.boundingBox();
          expect(link!.height).toBeGreaterThanOrEqual(44);
          expect(link!.y + link!.height).toBeLessThanOrEqual(height - bottom + 1);
        }
      }
      // A touch tablet may request larger controls. The action still owns its type recipe.
      await page.addStyleTag({ content: `
        [data-zero-app-frame] {
          --zero-theme-hit-target-min: 52px;
          --zero-theme-menu-row-min-height: 58px;
          --zero-type-control-leading: 31px;
          --zero-theme-control-padding-inline: 15px;
        }
        [data-zero-app-frame] :is(button, a) { transition: none }
      ` });
      const largeToggle = (await toggle.boundingBox())!;
      expect(Math.min(largeToggle.width, largeToggle.height)).toBeGreaterThanOrEqual(52);
      const action = page.getByRole('button', { name: 'Filter appointments' });
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(52);
      expect(await action.evaluate(el => getComputedStyle(el).lineHeight)).toBe('31px');
      expect(await action.evaluate(el => getComputedStyle(el).paddingInlineStart)).toBe('15px');
      const menuRow = page.getByRole('link', { name: 'Folder 28', exact: true });
      expect((await menuRow.boundingBox())!.height).toBeGreaterThanOrEqual(58);
      await page.setViewportSize({ width: 390, height: 844 });
      expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(52);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await device?.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
      for (const preset of ['minimal', 'simple']) {
        await page.goto(origin + '/login?document&short&' + preset);
        await rows.waitFor();
        expect((await rows.boundingBox())!.y).toBeGreaterThanOrEqual(device ? 47 : 0);
        expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
      }
      await page.goto(origin + '/login?document');
      await rows.waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  } finally {
    await stop?.(); await run.releaseAndWait(); await rm(root, { recursive: true });
  }
}, 120000);
