/** Exercise real playback, authorization timing and scope cleanup using a synthetic WebM tone in Chromium. */
import { expect, test } from 'bun:test';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable } from '../../test-support/playwright-test-browser';

const browserTest = playwrightTestBrowserAvailable ? test : test.skip;

/** Bundle an in-memory host that deliberately changes the remote callback on every render. */
async function voiceFixture() {
  const build = await Bun.build({
    entrypoints: [import.meta.path], target: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"test"' },
    plugins: [{
      name: 'synthetic-voice-host',
      /** Substitute the test entry only, importing the real component and stylesheet. */
      setup(plugin) {
        plugin.onLoad({ filter: /voice-player\.browser\.test\.ts$/ }, () => ({
          loader: 'tsx', contents: `
            import { createRoot } from 'react-dom/client';
            import { flushSync } from 'react-dom';
            import { VoicePlayer } from './voice-player';
            import { VoiceComposer } from './voice-composer';
            const root = createRoot(document.getElementById('root'));
            const details = window.details = { loads: 0, downloads: 0, aborts: 0 };
            /** Render a supplied file or an intentionally delayed private read. */
            window.mount = (mode) => {
              if (!mode) return root.render(null);
              if (mode === 'capture') return root.render(<VoiceComposer active maxBytes={1_000_000}
                stage={() => { details.staged = true; return true; }}
                composer={{ value: '', onAttach() {}, onChange() {}, onSubmit() {} }} />);
              const source = mode === 'local' ? window.clip : async (signal) => {
                details.loads++;
                signal.addEventListener('abort', () => details.aborts++);
                if (mode === 'pending') await new Promise(done => window.resumeLoad = done);
                if (mode === 'failed') throw new Error('private');
                return window.clip;
              };
              flushSync(() => root.render(<VoicePlayer key={mode === 'local' ? 'local' : 'remote'} name="Note.webm"
                source={source} onDownload={() => details.downloads++} />));
            };
            window.mount('pending');
          `,
        }));
      },
    }],
  });
  if (!build.success) throw new AggregateError(build.logs);
  return {
    js: await build.outputs.find(output => output.path.endsWith('.js'))!.text(),
    css: await build.outputs.find(output => output.path.endsWith('.css'))!.text(),
  };
}

browserTest('voice notes load on request, seek, pause, revoke hidden bytes and ignore late completions', async () => {
  const fixture = await voiceFixture();
  const lease = await acquirePlaywrightTestBrowser();
  const page = await lease.browser.newPage({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5_000);
  try {
    await page.setContent('<div id="root" style="width:190px"></div>');
    await page.addStyleTag({ content: fixture.css });
    await page.addScriptTag({ content: fixture.js });
    const play = page.getByRole('button', { name: 'Play voice note', exact: true });
    const slider = page.getByRole('slider', { name: 'Seek voice note' });
    await play.waitFor();
    // Zero's tooltip adds its trigger slot to the button itself, without a second focus stop.
    expect(await page.getByRole('button').count()).toBe(2);
    expect(await page.locator('button[data-slot="tooltip-trigger"][data-variant][data-size]').count()).toBe(2);
    await play.hover();
    await page.getByRole('tooltip', { name: 'Play voice note' }).waitFor();
    await page.mouse.move(220, 100);
    expect(await page.locator('audio').getAttribute('src')).toBeNull();
    expect(await page.evaluate<number>('details.loads')).toBe(0);
    expect(await page.locator('#root').evaluate(root => root.scrollWidth)).toBe(190);
    await page.evaluate(async () => {
      const context = new AudioContext();
      try {
        const oscillator = context.createOscillator(), output = context.createMediaStreamDestination();
        oscillator.connect(output); oscillator.start();
        const recorder = new MediaRecorder(output.stream, { mimeType: 'audio/webm' });
        const blob = new Promise<Blob>(done => { recorder.ondataavailable = event => done(event.data); });
        recorder.start();
        await new Promise(done => setTimeout(done, 1_600));
        recorder.stop();
        Object.assign(window, { clip: new File([await blob], 'Note.webm', { type: 'audio/webm' }) });
      } finally { await context.close(); }
    });
    await play.click();
    await page.getByRole('button', { name: 'Cancel loading voice note' }).click();
    await page.evaluate('resumeLoad()');
    expect(await page.evaluate<number>('details.aborts')).toBe(1);
    expect(await page.locator('audio').getAttribute('src')).toBeNull();
    await page.evaluate('mount("failed")');
    await play.click();
    await page.getByText('Can’t play').waitFor();
    await page.getByRole('button', { name: 'Download voice note' }).click();
    expect(await page.evaluate<number>('details.downloads')).toBe(1);
    await page.evaluate('mount("remote")');
    await page.locator('audio').evaluate(audio => {
      Object.defineProperty(audio, 'duration', { value: Infinity, configurable: true });
      /** Simulate a browser requiring a fresh gesture after an asynchronous download. */
      (audio as HTMLAudioElement).play = async () => {
        Reflect.deleteProperty(audio, 'play');
        throw new DOMException('Gesture required', 'NotAllowedError');
      };
    });
    await play.click();
    await page.getByText('Tap play').waitFor();
    await play.click();
    await page.getByRole('button', { name: 'Pause voice note' }).waitFor();
    expect(await page.locator('input').isDisabled()).toBe(true);
    await page.locator('audio').evaluate(audio => {
      Reflect.deleteProperty(audio, 'duration');
      audio.dispatchEvent(new Event('durationchange'));
    });
    await page.locator('.zero-blog-player-waveform rect[data-played]').first().waitFor();
    expect(await page.locator('.zero-blog-player-progress').isEnabled()).toBe(true);
    await page.getByRole('button', { name: 'Pause voice note' }).click();
    await slider.press('Home'); await slider.press('ArrowRight');
    expect(await page.locator('audio').evaluate(audio => (audio as HTMLAudioElement).currentTime)).toBeCloseTo(.1, 1);
    await page.evaluate('mount("remote")');
    await play.click();
    expect(await page.evaluate<number>('details.loads')).toBe(3);
    await page.getByRole('button', { name: 'Pause voice note' }).waitFor();
    const backgrounded = await page.locator('audio').getAttribute('src');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Reflect.deleteProperty(document, 'hidden');
    });
    await play.waitFor();
    expect(await page.locator('audio').evaluate(audio => (audio as HTMLAudioElement).paused)).toBe(true);
    expect(await page.locator('audio').getAttribute('src')).toBeNull();
    expect(await page.evaluate(src => fetch(src!).then(() => true, () => false), backgrounded)).toBe(false);
    await play.click();
    await page.getByRole('button', { name: 'Pause voice note' }).waitFor();
    expect(await page.evaluate<number>('details.loads')).toBe(4);
    const url = await page.locator('audio').getAttribute('src');
    await page.locator('#root').evaluate(root => { root.style.display = 'none'; });
    await page.waitForFunction(() => !document.querySelector('audio')!.hasAttribute('src'));
    expect(await page.evaluate(src => fetch(src!).then(() => true, () => false), url)).toBe(false);
    await page.locator('#root').evaluate(root => { root.style.display = ''; });
    await page.evaluate('mount("local")');
    await slider.waitFor();
    expect(await page.locator('audio').evaluate(audio => (audio as HTMLAudioElement).paused)).toBe(true);
    await play.click();
    await page.getByRole('button', { name: 'Pause voice note' }).waitFor();
    const localUrl = await page.locator('audio').getAttribute('src');
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await play.waitFor();
    expect(await page.locator('audio').getAttribute('src')).toBe(localUrl);
    await play.click();
    await page.getByRole('button', { name: 'Pause voice note' }).waitFor();
    await page.evaluate('window.oldAudio = document.querySelector("audio"); mount(null)');
    await page.waitForFunction('oldAudio.paused && !oldAudio.hasAttribute("src")');
    const previousAborts = await page.evaluate<number>('details.aborts');
    await page.evaluate('mount("pending")');
    await play.click();
    await page.evaluate('mount(null)');
    await page.locator('audio').waitFor({ state: 'detached' });
    await page.evaluate('resumeLoad()');
    expect(await page.evaluate<number>('details.aborts')).toBe(previousAborts + 1);
    expect(errors).toEqual([]);
  } finally { await page.close(); lease.release(); }
}, 30_000);

browserTest('keyboard users can cancel a microphone request and reach playback before attaching', async () => {
  const fixture = await voiceFixture(), lease = await acquirePlaywrightTestBrowser();
  const page = await lease.browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5_000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.route('https://voice.test/**', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto('https://voice.test/');
    await page.addStyleTag({ content: fixture.css });
    await page.addScriptTag({ content: fixture.js });
    await page.evaluate(() => {
      let requests = 0;
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
        ++requests;
        if (requests === 1) return new Promise<void>(resolve => Object.assign(window, { deny: resolve }))
          .then(() => { throw new DOMException('Blocked', 'NotAllowedError'); });
        if (requests === 2) throw new DOMException('Blocked', 'NotAllowedError');
        const context = new AudioContext(), tone = context.createOscillator(), output = context.createMediaStreamDestination();
        tone.connect(output);
        tone.start();
        const track = output.stream.getAudioTracks()[0]!, stop = track.stop.bind(track);
        track.stop = () => { stop(); void context.close(); };
        return output.stream;
      } });
    });
    await page.evaluate('mount("capture")');
    const mic = button('Record voice message');
    await mic.press('Enter');
    await page.getByText('Waiting for microphone access…').waitFor();
    await page.keyboard.press('Escape');
    await mic.waitFor();
    expect(await mic.evaluate(node => node === document.activeElement)).toBe(true);
    await page.evaluate('deny()');
    expect(await page.getByRole('alert').count()).toBe(0);
    await mic.press('Enter');
    await page.getByRole('alert').waitFor();
    expect(await mic.evaluate(node => node === document.activeElement)).toBe(true);
    await mic.press('Enter');
    await page.getByText('0:01', { exact: true }).waitFor();
    expect(await button('Stop recording').evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await button('Attach voice message').waitFor();
    expect(await button('Play voice note').evaluate(node => node === document.activeElement)).toBe(true);
    const playBox = await button('Play voice note').boundingBox();
    expect(Math.min(playBox!.height, playBox!.width)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => !!(window as unknown as { details: { staged?: unknown } }).details.staged)).toBe(false);
    await page.keyboard.press('Escape');
    await mic.waitFor();
    expect(await mic.evaluate(node => node === document.activeElement)).toBe(true);
    const plus = button('Attach files');
    await plus.press('Enter');
    await page.getByRole('dialog', { name: 'Attachments' }).getByRole('button', { name: 'Record voice message' }).press('Enter');
    await page.getByText('0:01', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await plus.waitFor();
    expect(await plus.evaluate(node => node === document.activeElement)).toBe(true);
    expect(await page.evaluate(() => !!(window as unknown as { details: { staged?: unknown } }).details.staged)).toBe(false);
    expect(await page.locator('#root').evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
  } finally { await page.close(); lease.release(); }
}, 30_000);
