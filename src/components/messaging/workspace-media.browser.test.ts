/** Synthetic attachment admission and playback checks for the real workspace message component. */
import { expect, test } from 'bun:test';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable } from '../../test-support/playwright-test-browser';

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;

/** Compile a private synthetic source that can delay completion or return mismatched attachment metadata. */
async function mediaFixture() {
  const bundle = await Bun.build({
    entrypoints: [import.meta.path], format: 'iife', target: 'browser', define: { 'process.env.NODE_ENV': '"test"' },
    plugins: [{
      name: 'private-media-fixture',
      /** Replace only this test entry with the isolated browser host. */
      setup(plugin) {
        plugin.onLoad({ filter: /workspace-media\.browser\.test\.ts$/ }, () => ({
          loader: 'tsx', contents: `
            import { createRoot } from 'react-dom/client';
            import { flushSync } from 'react-dom';
            import { StrictMode } from 'react';
            import { WorkspaceMessage } from './workspace-message';
            import { workspaceMessage } from './workspace.test-fixtures';
            const root = createRoot(document.getElementById('root'));
            window.reads = 0;
            /** Replace the attachment scope while keeping the same message and file identifiers. */
            window.show = (body, changes = {}, pending = false) => {
              const message = { ...workspaceMessage(1), attachmentIds: ['a'] };
              const file = { id:'a', state:'ready', conversationId:'one', messageId:'one-1', visibility:'conversation',
                fileName:'Example', sizeBytes:body.size, mimeType:body.type, ...changes };
              const controller = {
                userId:'peer', current: () => true, source: { attachments: { get: async () => file } },
                getSnapshot: () => ({ selectedId:'one', messages:[message], conversation:{ archived:true } }),
                /** Honor the caller's signal for observation while deliberately allowing a late completion. */
                async attachment(id, signal) {
                  window.reads++;
                  window.lastSignal = signal;
                  if (pending) await new Promise(done => window.finish = done);
                  return body;
                },
              };
              /** Keep the same owner and file IDs when the message is removed. */
              const render = (row) => flushSync(() => root.render(<StrictMode><WorkspaceMessage message={row} controller={controller}
                participant={{ id:'peer', kind:'user', label:'Me' }} timeline={{ time:'12:00', sent:'Today' }} /></StrictMode>));
              window.removeMessage = () => render({ ...message, deleted:true });
              render(message);
            };
          `,
        }));
      },
    }],
  });
  if (!bundle.success) throw new AggregateError(bundle.logs);
  return {
    js: await bundle.outputs.find(output => output.path.endsWith('.js'))!.text(),
    css: await bundle.outputs.find(output => output.path.endsWith('.css'))!.text(),
  };
}

browserTest('private previews reject mismatches, retire late bytes, and release video on mobile back', async () => {
  const fixture = await mediaFixture(), lease = await acquirePlaywrightTestBrowser();
  const page = await lease.browser.newPage({ viewport: { width: 320, height: 640 } });
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  page.setDefaultTimeout(5_000);
  try {
    await page.setContent('<div id="root"></div>');
    await page.addStyleTag({ content: fixture.css });
    await page.addScriptTag({ content: fixture.js });
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas'), paint = canvas.getContext('2d')!;
      const image = await new Promise<Blob | null>(done => canvas.toBlob(done));
      const stream = canvas.captureStream(12);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
      const video = new Promise<Blob>(done => { recorder.ondataavailable = event => done(event.data); });
      recorder.start();
      for (let i = 0; i < 12; i++) {
        paint.fillRect(i * 4, 10, 4, 4);
        await new Promise(done => setTimeout(done, 90));
      }
      recorder.stop();
      Object.assign(window, { image, video: new Blob([await video], { type: 'video/webm' }) });
      stream.getTracks().forEach(track => track.stop());
    });
    const preview = page.locator('.zero-messaging-media');
    const viewImage = page.getByRole('button', { name: 'View image, Example' });
    for (const mismatch of [{ id: 'wrong' }, { messageId: 'wrong' }, { conversationId: 'wrong' }, { visibility: 'staff' }]) {
      await page.evaluate('show(image, ' + JSON.stringify(mismatch) + ')');
      await page.getByText('Retry attachments').waitFor();
      expect(await preview.count()).toBe(0);
      await page.evaluate('show(image)');
      await viewImage.waitFor();
    }
    expect(await page.evaluate<number>('reads')).toBe(0);
    await viewImage.click();
    await preview.locator('img').evaluate(node => (node as HTMLImageElement).decode());
    expect(await preview.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.keyboard.press('Escape');
    await preview.locator('img').waitFor({ state: 'detached' });
    await page.evaluate('show(new Blob(["<svg></svg>     "], { type: "image/png" }))');
    await viewImage.click();
    await page.getByText(/Preview unavailable/).waitFor();
    expect(await preview.locator('img').count()).toBe(0);
    await page.getByRole('button', { name: 'Download, Example' }).waitFor();
    await page.evaluate('show(image, {}, true)');
    await viewImage.click();
    await page.getByText('Loading preview…').waitFor();
    await page.evaluate('removeMessage()');
    expect(await page.evaluate<boolean>('lastSignal.aborted')).toBe(true);
    await page.evaluate('finish()');
    expect(await preview.count()).toBe(0);
    await page.evaluate('show(image, {}, true)');
    await viewImage.click();
    await page.getByText('Loading preview…').waitFor();
    await page.evaluate('show(video)');
    const viewVideo = page.getByRole('button', { name: 'View video, Example' });
    await viewVideo.waitFor();
    expect(await page.evaluate<boolean>('lastSignal.aborted')).toBe(true);
    await page.evaluate('finish()');
    await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }));
    await viewVideo.click();
    await page.getByRole('button', { name: 'Play video' }).click();
    await page.getByRole('button', { name: 'Pause video' }).waitFor();
    expect(await page.getByRole('button', { name: 'Fullscreen video' }).count()).toBe(0);
    const pause = await page.getByRole('button', { name: 'Pause video' }).boundingBox();
    expect(Math.min(pause!.height, pause!.width)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.evaluate('window.oldVideo = document.querySelector("video"); window.previewUrl = oldVideo.src');
    await page.locator('#root').evaluate(root => { root.style.display = 'none'; });
    await page.waitForFunction('oldVideo.paused && !oldVideo.hasAttribute("src")');
    expect(await page.evaluate<boolean>('fetch(previewUrl).then(() => true, () => false)')).toBe(false);
    await page.locator('#root').evaluate(root => { root.style.display = ''; });
    await page.evaluate('show(image, {}, true)');
    await viewImage.click();
    await page.getByText('Loading preview…').waitFor();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    expect(await page.evaluate<boolean>('lastSignal.aborted')).toBe(true);
    await page.evaluate('finish()');
    await viewImage.waitFor();
    expect(await preview.locator('img').count()).toBe(0);
    expect(failures).toEqual([]);
  } finally { await page.close(); lease.release(); }
}, 30_000);
