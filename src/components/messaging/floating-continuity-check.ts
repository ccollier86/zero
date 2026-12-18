/** Exercise a host without a Messages route, using the real SDK and a synthetic microphone. */
import { expect } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright';

export async function checkFloatingContinuity(page: Page, base: string, evidence: string) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const context = new AudioContext(), output = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      tone.connect(output);
      tone.start();
      await context.resume();
      const track = output.stream.getAudioTracks()[0]!;
      const stop = track.stop.bind(track);
      document.documentElement.dataset.mic = track.readyState;
      track.stop = () => { stop(); document.documentElement.dataset.mic = track.readyState; void context.close(); };
      return output.stream;
    } });
  });
  const writes: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && /\/(attachments|messages|read)(\/|$)/.test(path)) writes.push(path);
  });
  const action = (name: string) => page.getByRole('button', { name, exact: true });
  const minimize = action('Minimize conversation');
  const restore = page.getByRole('button', { name: /^Restore workspace-peer/ });
  await page.goto(base + '/workspace?floating&manual');
  await page.locator('.zero-chat-launcher').click();
  await page.getByRole('button', { name: /workspace-peer/ }).click();
  await action('Load earlier messages').click();
  const early = page.locator('[data-message-sequence="3"]');
  await early.waitFor();
  const before = await early.evaluate(async row => {
    const viewport = row.closest<HTMLElement>('[data-radix-scroll-area-viewport]')!;
    const offset = () => row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.scrollTop += offset() + 6;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return offset();
  });
  expect(Math.abs(before + 6)).toBeLessThan(1);
  await minimize.click();
  await restore.click();
  await early.waitFor();
  const after = await early.evaluate(row =>
    row.getBoundingClientRect().top - row.closest('[data-radix-scroll-area-viewport]')!.getBoundingClientRect().top);
  expect(Math.abs(after - before)).toBeLessThan(2);
  await action('Record voice message').click();
  await page.getByText('0:01', { exact: true }).waitFor();
  expect(await page.locator('html').getAttribute('data-mic')).toBe('live');
  await minimize.click();
  await page.waitForFunction(() => document.documentElement.dataset.mic === 'ended');
  await restore.click();
  await action('Attach voice message').waitFor();
  await page.screenshot({ path: join(evidence, 'floating-voice-review.png') });
  await action('Delete recording').click();
  await action('Record voice message').waitFor();
  expect(writes).toEqual([]);
}
