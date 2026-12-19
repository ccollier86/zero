import { expect, test } from 'bun:test';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable } from '../../../test-support/playwright-test-browser';

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;

browserTest('Lucide and Hugeicons keep their own geometry, theme and interactive motion', async () => {
  const build = await Bun.build({
    entrypoints: [`${import.meta.dir}/catalog.browser-fixture.tsx`],
    target: 'browser',
    format: 'iife',
    define: { 'process.env.NODE_ENV': JSON.stringify('test') },
  });
  if (!build.success) throw new Error(build.logs.map(log => log.message).join('\n'));
  const lease = await acquirePlaywrightTestBrowser();
  try {
    const page = await lease.browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: await build.outputs[0]!.text() });
    await page.locator('svg[aria-label="Registry"]').waitFor();
    const icons = await page.locator('svg').evaluateAll(nodes => nodes.map(node => ({
      path: node.querySelector('path')!.getAttribute('d'),
      stroke: getComputedStyle(node).stroke,
      width: node.getBoundingClientRect().width,
    })));
    expect(icons.map(i => i.width)).toEqual([24, 28, 20, 28, 28]);
    expect(icons.every(i => i.stroke === 'rgb(22, 68, 111)')).toBe(true);
    expect(icons[0]!.path).not.toBe(icons[1]!.path);
    expect(icons[1]!.path).toBe(icons[2]!.path);

    const waitForMotion = (name: string) => page.waitForFunction(label => {
      const svg = document.querySelector(`svg[aria-label="${label}"]`)!;
      return getComputedStyle(svg).transform !== 'none' && getComputedStyle(svg).transform !== 'matrix(1, 0, 0, 1, 0, 0)';
    }, name, { timeout: 5000 });
    await page.locator('svg[aria-label="Lucide"]').hover();
    await waitForMotion('Lucide');
    await page.locator('svg[aria-label="Hugeicons"]').hover();
    await page.mouse.down();
    await waitForMotion('Hugeicons');
    await page.mouse.up();
    for (const label of ['Info', 'Repeat']) {
      await page.locator(`svg[aria-label="${label}"]`).hover();
      await page.waitForFunction(name => {
        const svg = document.querySelector(`svg[aria-label="${name}"]`)!;
        const strokes = Array.from(svg.querySelectorAll('path,circle'));
        return strokes.length > 1 && strokes.every(part => {
          const length = parseFloat(getComputedStyle(part).strokeDasharray);
          return length > 0 && length < 1;
        });
      }, label, { timeout: 5000 });
    }
    expect(errors).toEqual([]);
    await page.close();
  } finally {
    await lease.releaseAndWait();
  }
}, 30000);
