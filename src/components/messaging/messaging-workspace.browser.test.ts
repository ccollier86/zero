/** Native browser acceptance: actual Guardian, public SDK, AppProvider, Fabric, private bytes and live streams. No external provider or app data. */
import { beforeAll, afterAll, expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Browser, BrowserContext, Locator } from 'playwright';
import { createApp } from '../../frontend/server/app-factory';
import { defineZeroPlugin } from '../../frontend/server/server-extensions';
import { AuthError } from '../../auth/types';
import { buildPlatformStyles } from '../../frontend/server/style-bundle';
import { acquirePlaywrightTestBrowser, playwrightTestBrowserAvailable, type PlaywrightTestBrowserLease } from '../../test-support/playwright-test-browser';
import { launchNativeWindowBrowser } from '../../test-support/playwright-native-window';
const browserTest = playwrightTestBrowserAvailable ? test : test.skip;
let scratch = '', evidence = '';
let lease: PlaywrightTestBrowserLease | undefined, scriptPath = '', css = '';
const browserAssets = new Map<string, { contents: Blob; type: string }>();
beforeAll(async () => {
  if (!playwrightTestBrowserAvailable) return;
  const mac = process.platform === 'darwin';
  scratch = await mkdtemp(join(mac ? '/Volumes/code-bank/tmp/scratch/zero-platform' : tmpdir(), 'zero-messaging-run-'));
  evidence = process.env.MESSAGING_SCREENSHOTS || (mac
    ? '/Volumes/code-bank/artifacts/zero-platform/diagnostics/blog-publishing/messaging-workspace-browser'
    : join(scratch, 'screens'));
  const root = await mkdtemp(join(scratch, 'messaging-workspace-build-'));
  const styles = await buildPlatformStyles(root, join(root, 'absent-app')); css = await Bun.file(styles.cssPath).text();
  const build = await Bun.build({ entrypoints: [join(import.meta.dir, 'messaging-workspace.browser-fixture.tsx')], outdir: join(root, 'browser'),
    target: 'browser', format: 'esm', splitting: true, define: { 'process.env.NODE_ENV': JSON.stringify('test') } });
  if (!build.success) throw new Error(build.logs.map(log => log.message).join('\n'));
  scriptPath = '/_fixture/' + basename(build.outputs.find(file => file.kind === 'entry-point')!.path);
  for (const output of build.outputs) browserAssets.set('/_fixture/' + basename(output.path), { contents: output,
    type: output.path.endsWith('.mp3') ? 'audio/mpeg' : output.path.endsWith('.css') ? 'text/css' : 'application/javascript' });
  for (const output of build.outputs.filter(file => file.path.endsWith('.css'))) css += '\n' + await output.text();
  await mkdir(evidence, { recursive: true }); lease = await acquirePlaywrightTestBrowser();
}, 90000);
afterAll(async () => {
  await lease?.release();
  browserAssets.clear();
  if (scratch) await rm(scratch, { recursive: true });
}, 30000);
async function fixture(support: boolean | 'website' | 'review' | 'notice-review' | 'notices' | 'portal' = false, maxParticipants = 100, stateSync = false) {
  const root = await mkdtemp(join(scratch, 'messaging-workspace-native-')); await mkdir(join(root, 'app'));
  const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('Synthetic port reservation') });
  const port = reservation.port!; await reservation.stop(true); const base = 'http://127.0.0.1:' + port;
  let providerCalls = 0;
  const noticeReview = support === 'notice-review';
  const notices = support === 'notices', hasSupport = !!support && !noticeReview && !notices;
  const provider = support === 'review' ? Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    if (++providerCalls === 1) return Response.json({ error: { message: 'Synthetic provider failure' } }, { status: 503 });
    return Response.json({ id: 'synthetic-reviewed-answer', object: 'chat.completion', created: 1, model: 'chat', choices: [{ index: 0, message: { role: 'assistant', content: 'SYNTHETIC_REVIEWED_BROWSER_ANSWER' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } });
  } }) : null;
  const app = await createApp({ projectRoot: root, appDir: join(root, 'app'), outDir: join(root, 'out'), generatedDir: join(root, 'generated'), storageDir: join(root, 'storage'),
    app: { publicUrl: base },
    db: { mode: 'file', path: join(root, 'app.db') }, systemDb: { mode: 'file', path: join(root, 'system.db') }, tables: {},
    auth: { bootstrap: 'public', presence: { enabled: true } }, messaging: { maxParticipants, ...(support === 'portal' ? { portal: true } : {}),
      support: support === 'website' ? { entries: { website: { origin: base, assistant: false } } } : support === 'portal' ? { inboxes: { frontdesk: { title: 'Front desk' }, billing: { title: 'Billing' } }, defaultInbox: 'frontdesk' } : hasSupport ? {} : false,
      ...(provider ? { assistant: { model: 'synthetic/chat' } } : {}), ...(noticeReview || notices ? { notifications: true } : {}) }, logging: false,
    ai: provider ? { autoDetect: false, providers: { synthetic: { type: 'openai-compatible', apiKey: 'synthetic-test-key', baseURL: 'http://127.0.0.1:' + provider.port + '/v1' } } } : false,
    email: false, workflows: provider || noticeReview || notices ? {} : false, vector: false, pdf: false, kv: false, stateSync, observability: false,
    ...(noticeReview ? { serverExtensions: [defineZeroPlugin({ name: 'synthetic-notice-review', setup({ zero }) {
      zero.notifications!.notifyUsersOnce = () => { throw new AuthError('Synthetic invalid native notice.', 'NOTIFICATION_INPUT_INVALID', 422); };
    } })] } : {}),
    serverResourcesDir: false, serverPluginsDir: false, serverMiddlewareDir: false, serverEndpointsDir: false, serverRoutesDir: false });
  app.get('/_fixture/*', ({ request }) => { const asset = browserAssets.get(new URL(request.url).pathname);
    return asset ? new Response(asset.contents, { headers: { 'Content-Type': asset.type } }) : new Response('Missing synthetic asset', { status: 404 }); });
  app.get('/workspace', () => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}\nhtml,body,#root{margin:0;height:100dvh}#root{box-sizing:border-box;padding:12px}#root:has([data-testid=sound-status]){display:flex;flex-direction:column}.zero-messaging-workspace{flex:1;min-height:0}</style><div id="root"></div><script>window.__PLATFORM_CONFIG__={auth:true,presence:true,logging:false,stateSync:${stateSync},routeAuth:'protected-by-default',publicPaths:['/workspace']}</script><script type="module" src="${scriptPath}"></script>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  app.get('/support', () => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}\nhtml,body,#root{margin:0;min-height:100dvh}#root{box-sizing:border-box;padding:12px;max-width:560px;margin:auto}</style><div id="root"></div><script type="module" src="${scriptPath}"></script>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  app.listen({ hostname: '127.0.0.1', port });
  const call = async (method: string, path: string, body?: unknown, token?: string, key?: string) => {
    const response = await fetch(base + path, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json(); if (!response.ok) throw new Error(`Synthetic native request rejected: ${response.status} ${value.code ?? ''}`); return value;
  };
  const admin = await call('POST', '/auth/register', { username: 'workspace-admin', email: 'workspace-admin@example.test', password: 'Synthetic-workspace-password-123' });
  const peer = await call('POST', '/auth/register', { username: 'workspace-peer', email: 'workspace-peer@example.test', password: 'Synthetic-workspace-password-123' });
  const other = await call('POST', '/auth/register', { username: 'workspace-other', email: 'workspace-other@example.test', password: 'Synthetic-workspace-password-123' });
  const conversation = support === 'portal' ? await call('POST', '/api/messaging/support', { inboxId: 'frontdesk', mode: 'human' }, peer.accessToken, 'native-portal-chat')
    : await call('POST', '/api/messaging/conversations', { userIds: [peer.user.userId] }, admin.accessToken, 'native-workspace-chat');
  const send = (text: string, key: string = crypto.randomUUID()) => call('POST', `/api/messaging/conversations/${conversation.id}/messages`, { text }, peer.accessToken, key);
  for (let i = 1; i <= (noticeReview || notices || support === 'portal' ? 0 : 55); i++) await send('Synthetic native history ' + i, 'history-' + i);
  return { base, app, call, admin, peer, other, conversation, send, close: async () => { await app.stop(true); await provider?.stop(true); } };
}
browserTest('a scoped chat theme updates the phone composer, timeline and open attachment menu', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 360, height: 600 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(12000);
  try {
    await page.goto(f.base + '/workspace?manual');
    const root = page.locator('#root');
    await root.evaluate(el => {
      el.setAttribute('data-zero-theme', 'next');
      el.setAttribute('data-zero-mode', 'light');
    });
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    const field = page.getByRole('textbox', { name: 'Message', exact: true });
    const add = page.getByRole('button', { name: 'Attach files', exact: true });
    const bubble = page.locator('.zero-messaging-message-text').last();
    await field.waitFor();
    await bubble.waitFor();
    const surface = () => bubble.evaluate(el => getComputedStyle(el).backgroundColor);
    const initial = await surface();
    await root.evaluate(el => el.setAttribute('data-zero-mode', 'dark'));
    await page.waitForFunction(bg => getComputedStyle(Array.from(document.querySelectorAll('.zero-messaging-message-text')).at(-1)!).backgroundColor !== bg, initial);
    await root.evaluate(el => {
      el.setAttribute('data-zero-mode', 'light');
      (el as HTMLElement).style.cssText += '; --zero-type-input-size:20px; --zero-type-input-leading:1.6;' +
        '--zero-type-caption-size:15px; --zero-theme-hit-target-min:50px; --zero-theme-primary-fill:#fffae4;' +
        '--zero-theme-primary-foreground:#362201; --zero-theme-raised:#ffe9ad; --zero-theme-text-primary:#271904;' +
        '--zero-theme-radius-surface:7px; --zero-theme-duration-fast:0ms';
    });
    expect(await field.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.fontSize, style.lineHeight, el.clientHeight >= parseFloat(style.lineHeight) + parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd)];
    })).toEqual(['20px', '32px', true]);
    expect((await add.boundingBox())!.width).toBeGreaterThanOrEqual(50);
    expect(await page.locator('.zero-messaging-message-foot').last().evaluate(el => getComputedStyle(el).fontSize)).toBe('15px');
    expect(await bubble.evaluate(el => getComputedStyle(el).borderTopRightRadius)).toBe('13.3px');
    await add.tap();
    const menu = page.getByRole('dialog', { name: 'Attachments', exact: true });
    await menu.waitFor();
    expect(await menu.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 233, 173)');
    expect(await add.evaluate(el => getComputedStyle(el.querySelector('svg')!).transitionDuration)).toBe('0s');
    await root.evaluate(el => (el as HTMLElement).style.setProperty('--zero-theme-raised', '#e6fffa'));
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.zero-messaging-attachments')!).backgroundColor === 'rgb(230, 255, 250)');
  } finally { await page.close(); await f.close(); }
}, 90000);

browserTest('chat popovers fit the active pane and attachment choices dispatch persistent native pickers', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    // Simulate only the capture hint. Browser filechooser events still require real user gestures.
    await page.addInitScript(() => {
      if (!('capture' in HTMLInputElement.prototype)) Object.defineProperty(HTMLInputElement.prototype, 'capture', {
        configurable: true, get() { return this.getAttribute('capture') ?? ''; },
      });
    });
    await page.goto(f.base + '/workspace?manual&actions');
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    const pane = page.locator('.zero-messaging-main'), header = pane.locator('.zero-messaging-header');
    const last = pane.locator('[data-message-id]').filter({ hasText: 'Synthetic native history 55' });
    const add = pane.getByRole('button', { name: 'Attach files' });
    const menu = page.getByRole('dialog', { name: 'Attachments', exact: true });
    const mic = pane.getByRole('button', { name: 'Record voice message', exact: true });
    await last.waitFor();
    await mic.waitFor();
    expect((await add.boundingBox())!.x + 44).toBeLessThanOrEqual((await mic.boundingBox())!.x);
    const checkPanel = async (trigger: Locator, label: string) => {
      await trigger.tap();
      const panel = page.getByRole('dialog', { name: label, exact: true });
      await panel.and(page.locator('[data-zero-anchored-ready]')).waitFor();
      const box = (await panel.boundingBox())!, main = (await pane.boundingBox())!;
      expect(box.width, label).toBeGreaterThan(160);
      expect(box.height, label).toBeGreaterThan(44);
      expect(box.x, label).toBeGreaterThanOrEqual(main.x);
      expect(box.y, label).toBeGreaterThanOrEqual(main.y);
      expect(box.x + box.width, label).toBeLessThanOrEqual(main.x + main.width);
      expect(box.y + box.height, label).toBeLessThanOrEqual(main.y + main.height);
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth), label).toBe(0);
      if (label === 'Attachments') {
        await menu.getByRole('button', { name: 'Record voice message' }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(evidence, 'attachments-' + page.viewportSize()!.height + '.png') });
      }
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await page.waitForFunction(el => document.activeElement === el, await trigger.elementHandle());
    };
    for (const size of [{ width: 320, height: 568 }, { width: 320, height: 312 }, { width: 1024, height: 660 }]) {
      await page.setViewportSize(size);
      if (size.width === 1024) {
        await page.addStyleTag({ content: '#root{width:620px;margin:auto}' });
        expect((await pane.boundingBox())!.width).toBeLessThan(300);
      }
      await checkPanel(header.getByRole('button', { name: 'Actions for workspace-peer' }), 'Actions for workspace-peer');
      await checkPanel(header.getByRole('button', { name: 'Conversation options' }), 'Conversation settings');
      await checkPanel(last.getByRole('button', { name: /^Message info/ }), 'Message info');
      await checkPanel(last.getByRole('button', { name: 'Message options' }), 'Message actions');
      await checkPanel(add, 'Attachments');
    }
    const pick = async (label: string, accept: string | null, multiple: boolean) => {
      await add.tap();
      const [choice] = await Promise.all([page.waitForEvent('filechooser'), menu.getByRole('button', { name: label, exact: true }).tap()]);
      await menu.waitFor({ state: 'hidden' });
      expect(await choice.element().evaluate(el => el.isConnected)).toBe(true);
      expect(choice.isMultiple()).toBe(multiple);
      expect(await choice.element().getAttribute('accept')).toBe(accept);
      expect(await choice.element().getAttribute('capture')).toBe(multiple ? null : 'environment');
      return choice;
    };
    await (await pick('Choose files', null, true)).setFiles([]);
    await (await pick('Record video', 'video/*', false)).setFiles([]);
    await (await pick('Take photo', 'image/*', false)).setFiles({
      name: 'unsupported.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>'),
    });
    await menu.getByRole('alert').waitFor();
    expect(await pane.getByRole('list', { name: 'Attachments' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    const library = await pick('Photos and videos', 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime', true);
    const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]!);
    await library.setFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await pane.getByText('Ready', { exact: true }).waitFor();
    await pane.getByRole('button', { name: 'Remove synthetic.png' }).tap();
    await pane.getByText('Ready', { exact: true }).waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);

browserTest('touch timeline keeps grouped messages accessible, scopes participant actions and preserves reading position', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    timezoneId: 'America/New_York', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(f.base + '/workspace?manual&actions');
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    const transcript = page.locator('.zero-messaging-transcript');
    const last = transcript.locator('[data-message-id]').filter({ hasText: 'Synthetic native history 55' });
    await last.waitFor();
    await transcript.getByRole('separator', { name: 'Today' }).waitFor();
    expect(await last.getAttribute('aria-label')).toBe('Message from workspace-peer');
    expect(await last.locator('.zero-messaging-message-avatar').count()).toBe(0);
    const avatars = await transcript.locator('.zero-messaging-message-avatar').count();
    expect(avatars).toBeGreaterThan(1);
    expect(avatars).toBeLessThan(await transcript.locator('[data-message-id]').count());
    const header = page.locator('.zero-messaging-header');
    const avatar = header.getByRole('button', { name: 'Actions for workspace-peer' });
    await avatar.tap();
    const action = page.getByRole('button', { name: 'View workspace-peer' });
    await action.waitFor();
    expect(await action.getAttribute('data-thread')).toBe(f.conversation.id);
    await page.keyboard.press('Escape');
    await action.waitFor({ state: 'hidden' });
    expect(await avatar.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await action.waitFor();
    await page.keyboard.press('Escape');
    const touch = { pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0, clientX: 20, clientY: 20 };
    await avatar.dispatchEvent('pointerdown', touch);
    await action.waitFor();
    await avatar.dispatchEvent('pointerup', touch);
    await avatar.dispatchEvent('click', { detail: 1 });
    expect(await action.isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    const text = last.locator('.zero-messaging-message-text');
    const info = page.locator('.zero-messaging-info');
    await text.dispatchEvent('pointerdown', touch);
    await text.dispatchEvent('pointermove', { ...touch, clientY: 45 });
    await page.waitForTimeout(520);
    expect(await info.count()).toBe(0);
    await text.dispatchEvent('pointerdown', touch);
    await info.waitFor();
    expect(await info.textContent()).toContain('Sent');
    expect(await info.textContent()).not.toContain('Read');
    await page.screenshot({ path: join(evidence, 'timeline-info.png') });
    await page.keyboard.press('Escape');
    await last.getByRole('button', { name: /^Message info/ }).tap();
    await info.waitFor();
    await page.keyboard.press('Escape');
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.fill('Synthetic draft');
    await page.setViewportSize({ width: 390, height: 460 });
    await page.waitForFunction(() => {
      const v = document.querySelector('.zero-messaging-main [data-radix-scroll-area-viewport]')!;
      return v.clientHeight < 400 && v.scrollHeight - v.scrollTop - v.clientHeight < 2;
    });
    await page.screenshot({ path: join(evidence, 'timeline-phone.png') });
    for (const name of ['Back to conversations', 'Attach files', 'Send message', 'Record voice message']) {
      if (name === 'Record voice message') {
        await input.fill('');
        if (!await page.evaluate(() => typeof MediaRecorder === 'function')) {
          expect(await page.getByRole('button', { name, exact: true }).count()).toBe(0);
          continue;
        }
      }
      const rect = await page.getByRole('button', { name, exact: true }).boundingBox();
      expect(Math.min(rect!.width, rect!.height)).toBeGreaterThanOrEqual(44);
    }
    const viewport = page.locator('.zero-messaging-main [data-radix-scroll-area-viewport]');
    await viewport.evaluate(v => { v.scrollTop = 400; });
    await page.getByRole('button', { name: /Jump to latest/ }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await input.fill('Synthetic draft '.repeat(12));
    expect(await viewport.evaluate(v => v.scrollTop)).toBeCloseTo(400, 0);
    await page.setViewportSize({ width: 320, height: 568 });
    const longWord = 'unbroken'.repeat(40);
    await f.send(longWord);
    // Measure the rendered bubble without bringing this off-screen arrival into the reader's viewport.
    await page.waitForFunction(word => [...document.querySelectorAll('.zero-messaging-transcript .zero-messaging-message-text')]
      .some(node => node.textContent === word && node.getBoundingClientRect().height > 0 && getComputedStyle(node).visibility === 'visible'), longWord);
    expect(await viewport.evaluate(v => v.scrollWidth - v.clientWidth)).toBe(0);
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(56);
    let resume!: () => void;
    const delayed = new Promise<void>(resolve => { resume = resolve; });
    await page.route('**/conversations/*/messages', async route => { await delayed; await route.continue(); }, { times: 1 });
    try {
      await input.fill('Synthetic phone send');
      await page.getByRole('button', { name: 'Send message', exact: true }).tap();
      const pending = page.getByRole('button', { name: 'Sending message' });
      await pending.waitFor();
      expect(await pending.isDisabled()).toBe(true);
      expect(await pending.getAttribute('aria-busy')).toBe('true');
      expect(await input.evaluate(field => document.activeElement === field)).toBe(true);
      await page.keyboard.type('x');
      await page.keyboard.press('Enter');
      expect(await input.inputValue()).toBe('Synthetic phone send');
    } finally { resume(); }
    await transcript.getByText('Synthetic phone send', { exact: true }).waitFor();
    expect(await input.evaluate(field => document.activeElement === field)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);

browserTest('portal members get a destination-only panel and staff receive the same private reactive conversation in its named inbox', async () => {
  const f = await fixture('portal'), member = await lease!.browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' }),
    staff = await lease!.browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
  const errors: string[] = [], forbiddenRequests: string[] = [];
  member.on('pageerror', error => errors.push(error.message)); staff.on('pageerror', error => errors.push(error.message));
  member.on('request', request => { if (/\/api\/messaging\/(directory|contacts|assistants)(?:\/|\?|$)/.test(new URL(request.url()).pathname)) forbiddenRequests.push(request.url()); });
  member.setDefaultTimeout(12000); staff.setDefaultTimeout(12000);
  try {
    let firstDestinations = true, acceptedOpens = 0;
    await member.route('**/api/messaging/support/inboxes', async route => {
      if (firstDestinations) { firstDestinations = false; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'MESSAGING_NOT_READY' }) }); }
      else await route.continue();
    });
    // Lose only the HTTP acknowledgment after the real native server commit.
    // Check change must use the public receipt, not repeat the accepted open.
    await member.route('**/api/messaging/support', async route => {
      if (route.request().method() !== 'POST') { await route.continue(); return; }
      const response = await route.fetch();
      if (response.status() !== 200) { await route.fulfill({ response }); return; }
      acceptedOpens++;
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'MESSAGING_OUTCOME_UNKNOWN', outcome: 'unknown' }) });
    });
    await member.goto(f.base + '/workspace?user=peer');
    await member.getByRole('button', { name: 'New message', exact: true }).click();
    await member.getByText('Message destinations could not be loaded.', { exact: true }).waitFor();
    await member.getByRole('button', { name: 'Retry destinations', exact: true }).click();
    await member.getByRole('button', { name: 'Message Billing', exact: true }).waitFor();
    expect(await member.getByRole('textbox', { name: 'Find people' }).count()).toBe(0);
    expect(await member.getByRole('button', { name: 'Request contact' }).count()).toBe(0);
    expect(await member.getByRole('button', { name: 'Open support queue' }).count()).toBe(0);
    await member.getByRole('button', { name: 'Message Billing', exact: true }).click();
    await member.getByRole('button', { name: 'Check change', exact: true }).click();
    await member.getByRole('button', { name: 'Check change', exact: true }).waitFor({ state: 'hidden' });
    await member.keyboard.press('Escape');
    const composer = member.getByRole('textbox', { name: 'Message', exact: true }); await composer.waitFor();
    await composer.fill('SYNTHETIC_PORTAL_BILLING_QUESTION'); await member.getByRole('button', { name: 'Send message', exact: true }).click();
    await member.locator('.zero-messaging-transcript').getByText('SYNTHETIC_PORTAL_BILLING_QUESTION', { exact: true }).waitFor();
    expect(await member.getByRole('button', { name: 'Conversation options' }).count()).toBe(0);
    expect(forbiddenRequests).toEqual([]);
    await staff.goto(f.base + '/workspace'); await staff.getByRole('button', { name: 'Open support queue', exact: true }).click();
    await staff.getByRole('combobox', { name: 'Support inbox', exact: true }).click();
    await staff.getByRole('option', { name: 'Billing', exact: true }).click();
    const requests = staff.getByRole('list', { name: 'Support requests', exact: true });
    await requests.locator('[data-support-request]').waitFor(); expect(await requests.locator('[data-support-request]').count()).toBe(1);
    await requests.locator('[data-support-request]').click();
    await staff.locator('.zero-messaging-transcript').getByText('SYNTHETIC_PORTAL_BILLING_QUESTION', { exact: true }).waitFor();
    await staff.getByRole('textbox', { name: 'Message', exact: true }).fill('SYNTHETIC_PORTAL_TEAM_REPLY');
    await staff.getByRole('button', { name: 'Send message', exact: true }).click();
    await member.locator('.zero-messaging-transcript').getByText('SYNTHETIC_PORTAL_TEAM_REPLY', { exact: true }).waitFor();
    expect(await member.getByText('Private team note', { exact: true }).count()).toBe(0);
    await member.screenshot({ path: join(evidence, 'portal-member.png') }); await staff.screenshot({ path: join(evidence, 'portal-staff.png') });
    expect(acceptedOpens).toBe(1);
    expect(errors).toEqual([]);
  } finally { await member.close(); await staff.close(); await f.close(); }
}, 90000);
browserTest('staff queue retry refreshes inbox choices and clears a withdrawn filter instead of leaving a blank Select', async () => {
  // Transport fault injection qualifies frontend recovery only. Native Guardian
  // withdrawal and current-scope enforcement have their own integration tests.
  const f = await fixture('portal'), page = await lease!.browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
  const errors: string[] = [], queries: Array<string | null> = []; let withdrawn = false;
  page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000);
  await page.route('**/api/messaging/support/inboxes', async route => {
    if (!withdrawn) { await route.continue(); return; }
    const response = await route.fetch(), body = await response.json();
    await route.fulfill({ response, json: { ...body, items: body.items.filter((item: { id: string }) => item.id !== 'billing') } });
  });
  await page.route('**/api/messaging/support/queue/live?**', async route => {
    const inbox = new URL(route.request().url()).searchParams.get('inboxId'); queries.push(inbox);
    if (withdrawn && inbox === 'billing') await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'MESSAGING_NOT_FOUND' }) });
    else await route.continue();
  });
  try {
    await page.goto(f.base + '/workspace'); await page.getByRole('button', { name: 'Open support queue', exact: true }).click();
    const select = page.getByRole('combobox', { name: 'Support inbox', exact: true });
    await select.click(); await page.getByRole('option', { name: 'Billing', exact: true }).click();
    await page.getByText('No requests waiting on this page.', { exact: true }).waitFor(); withdrawn = true;
    await page.getByRole('button', { name: 'AI', exact: true }).click(); await page.getByRole('button', { name: 'Waiting', exact: true }).click();
    await page.getByRole('button', { name: 'Retry support queue', exact: true }).click();
    await select.getByText('All admitted inboxes', { exact: true }).waitFor();
    await page.locator('[data-support-id="' + f.conversation.id + '"]').waitFor();
    expect(queries.at(-1)).toBeNull(); expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);
browserTest('native alert policy suppresses the active chat, chooses exactly one correct sound, and never replays history or muted alerts', () => qualifyAlertPolicy(lease!.browser), 120000);
async function qualifyAlertPolicy(browser: Browser, realBackground = false, nativeContext?: BrowserContext) {
  const f = await fixture('notices'), context = nativeContext ?? await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' }), page = await context.newPage();
  await page.setViewportSize({ width: 1100, height: 800 });
  page.setDefaultTimeout(12000); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  try {
    await f.send('SYNTHETIC_BEFORE_SUBSCRIPTION', 'audio-history');
    const waitNotices = async (count: number) => {
      const until = Date.now() + 12000;
      while ((await f.call('GET', '/notifications', undefined, f.admin.accessToken)).notifications.length < count) {
        if (Date.now() >= until) throw new Error('Synthetic native notice did not complete.');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    };
    await waitNotices(1);
    const played = await captureSounds(page);
    await page.goto(f.base + '/workspace?manual&sounds');
    await page.getByTestId('notice-count').getByText('1', { exact: true }).waitFor();
    await page.getByTestId('sound-status').getByText('locked', { exact: true }).waitFor();
    expect(await played()).toEqual([]); expect(await page.locator('[data-sonner-toast]').count()).toBe(0);
    await page.getByRole('button', { name: 'Enable test sounds', exact: true }).click();
    await page.getByTestId('sound-status').getByText('ready', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'workspace-peer', exact: false }).click();
    await page.getByRole('textbox', { name: 'Message', exact: true }).click();
    expect(await page.evaluate(() => document.hasFocus() && document.visibilityState === 'visible')).toBe(true);
    await f.send('SYNTHETIC_ACTIVE_QUIET', 'audio-active');
    await page.getByTestId('notice-count').getByText('2', { exact: true }).waitFor();
    await page.locator('.zero-messaging-transcript').getByText('SYNTHETIC_ACTIVE_QUIET', { exact: true }).waitFor();
    expect(await played()).toEqual([]); expect(await page.locator('[data-sonner-toast]').count()).toBe(0);
    const other = await f.call('POST', '/api/messaging/conversations', { userIds: [f.other.user.userId] }, f.admin.accessToken, 'audio-other');
    await f.call('POST', `/api/messaging/conversations/${other.id}/messages`, { text: 'SYNTHETIC_OTHER_ALERT' }, f.other.accessToken, 'audio-other-message');
    await page.waitForFunction(() => (window as unknown as { __played: string[] }).__played.length === 1);
    expect((await played())[0]).toMatch(/\/chat-message-[a-z0-9]+\.mp3$/);
    await page.getByTestId('notice-count').getByText('3', { exact: true }).waitFor();
    expect(await page.locator('[data-sonner-toast]').count()).toBe(1);
    // This grace exceeds the deliberate 750ms burst coalescing interval; it is
    // not a retry of failed publication or a way to make the active chat quiet.
    await page.waitForTimeout(800);
    await f.call('POST', '/notifications', { title: 'SYNTHETIC_GENERAL_ALERT', targetType: 'user', targetValue: f.admin.user.userId }, f.admin.accessToken);
    await page.waitForFunction(() => (window as unknown as { __played: string[] }).__played.length === 2);
    expect((await played())[1]).toMatch(/\/notification-[a-z0-9]+\.mp3$/);
    await page.getByRole('button', { name: 'Mute test sounds', exact: true }).click();
    await page.getByTestId('sound-status').getByText('disabled', { exact: true }).waitFor();
    await f.call('POST', '/notifications', { title: 'SYNTHETIC_MUTED_ALERT', targetType: 'user', targetValue: f.admin.user.userId }, f.admin.accessToken);
    await page.getByTestId('notice-count').getByText('5', { exact: true }).waitFor();
    expect(await played()).toHaveLength(2);
    await page.getByRole('button', { name: 'Unmute test sounds', exact: true }).click();
    await page.getByTestId('sound-status').getByText('locked', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Enable test sounds', exact: true }).click();
    await page.getByTestId('sound-status').getByText('ready', { exact: true }).waitFor();
    expect(await played()).toHaveLength(2);
    const current = await f.call('GET', '/api/messaging/conversations/' + f.conversation.id, undefined, f.admin.accessToken);
    expect(current.unreadCount).toBeGreaterThan(0); // Quiet is not a fabricated read acknowledgment.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole('button', { name: 'Back to conversations', exact: true }).click();
    expect(await page.locator('.zero-messaging-main').isVisible()).toBe(false);
    await f.send('SYNTHETIC_HIDDEN_MOBILE_PANE', 'audio-mobile-list');
    await page.getByTestId('notice-count').getByText('6', { exact: true }).waitFor();
    await page.waitForFunction(() => (window as unknown as { __played: string[] }).__played.length === 3);
    expect((await played())[2]).toMatch(/\/chat-message-[a-z0-9]+\.mp3$/);
    await page.setViewportSize({ width: 1100, height: 800 });
    // Headless pages do not model native-window visibility/focus. Minimize the
    // actual headed window; never replace a getter or dispatch lifecycle events.
    if (realBackground) {
      const cdp = await context.newCDPSession(page);
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      try {
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
        await page.waitForFunction(() => document.visibilityState !== 'visible' || !document.hasFocus());
        expect(await page.evaluate(() => document.visibilityState === 'visible' && document.hasFocus())).toBe(false);
        await page.waitForTimeout(800);
        await f.send('SYNTHETIC_BACKGROUND_CHAT', 'audio-background');
        await page.getByTestId('notice-count').getByText('7', { exact: true }).waitFor();
        await page.waitForFunction(() => (window as unknown as { __played: string[] }).__played.length === 4);
        expect((await played())[3]).toMatch(/\/chat-message-[a-z0-9]+\.mp3$/);
        await Bun.write(join(evidence, 'notification-real-window.json'), JSON.stringify({ headless: false, lifecycle: 'native-window-minimized',
          overriddenDocumentApis: false, syntheticLifecycleEvents: false, state: await page.evaluate(() => ({ focused: document.hasFocus(), visibility: document.visibilityState })),
          audio: (await played()).map(src => basename(new URL(src).pathname)) }, null, 2));
      } finally { await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }); }
    }
    await page.bringToFront(); await page.reload(); await page.getByTestId('notice-count').getByText(realBackground ? '7' : '6', { exact: true }).waitFor();
    expect(await played()).toEqual([]); expect(await page.locator('[data-sonner-toast]').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { if (nativeContext) await page.close(); else await context.close(); await f.close(); }
}
browserTest('the native operator review surface inspects retained failure and explicitly confirms one new AI attempt', async () => {
  const f = await fixture('review'), staff = await lease!.browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
  staff.setDefaultTimeout(12000); const errors: string[] = []; staff.on('pageerror', error => errors.push(error.message));
  try {
    const opened = await f.call('POST', '/api/messaging/support', {}, f.peer.accessToken, 'browser-review-open');
    await f.call('POST', '/api/messaging/conversations/' + opened.id + '/messages', { text: 'SYNTHETIC_REVIEW_BROWSER_QUESTION' }, f.peer.accessToken, 'browser-review-turn');
    await staff.goto(f.base + '/workspace?manual'); await staff.getByRole('button', { name: 'Open support queue', exact: true }).click();
    await staff.getByRole('button', { name: /^Claim support request / }).click();
    await staff.getByRole('button', { name: 'Review messaging work (1)', exact: true }).click();
    await staff.getByRole('button', { name: 'Inspect', exact: true }).click();
    const detail = staff.getByRole('dialog', { name: 'Review messaging work', exact: true }); await detail.waitFor();
    await detail.getByText('provider outcome unknown', { exact: true }).waitFor();
    await detail.getByRole('button', { name: 'Review and retry', exact: true }).click();
    const confirm = staff.getByRole('alertdialog', { name: 'Retry this work?', exact: true });
    await confirm.getByRole('button', { name: 'Acknowledge risk and retry', exact: true }).click();
    await detail.getByText('Resolved: a new attempt was requested. The original evidence is retained.', { exact: true }).waitFor();
    // Resolution accepts a new durable attempt; it is not proof that the
    // asynchronous provider reply has already committed. Observe that separately.
    await staff.locator('.zero-messaging-transcript').getByText('SYNTHETIC_REVIEWED_BROWSER_ANSWER', { exact: true }).waitFor();
    expect((await f.call('GET', '/api/messaging/conversations/' + opened.id + '/review', undefined, f.admin.accessToken)).items).toHaveLength(0);
    const rows = await f.call('GET', '/api/messaging/conversations/' + opened.id + '/messages', undefined, f.peer.accessToken);
    expect(rows.items.filter((row: any) => row.text === 'SYNTHETIC_REVIEWED_BROWSER_ANSWER')).toHaveLength(1);
    expect(errors).toEqual([]); await staff.screenshot({ path: join(evidence, 'operator-review-native.png') });
  } finally { await staff.close(); await f.close(); }
}, 90000);
browserTest('peer senders inspect and dismiss native notification failures without a support role or resend control', async () => {
  const f = await fixture('notice-review'), page = await lease!.browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
  const faults: string[] = []; page.on('pageerror', error => faults.push(error.message)); page.setDefaultTimeout(12000);
  try {
    await page.goto(f.base + '/workspace?manual'); await page.getByRole('button', { name: 'workspace-peer', exact: false }).click();
    expect(await page.getByRole('button', { name: /^Review messaging work/ }).count()).toBe(0);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Synthetic peer message with a failed native notice');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await page.getByRole('button', { name: 'Review messaging work (1)', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect', exact: true }).click();
    const detail = page.getByRole('dialog', { name: 'Review messaging work', exact: true }); await detail.waitFor();
    expect(await detail.getByRole('button', { name: 'Review and retry', exact: true }).count()).toBe(0);
    await detail.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Dismiss this work?', exact: true }).getByRole('button', { name: 'Dismiss work', exact: true }).click();
    await detail.getByText('Resolved: dismissed. The original evidence is retained.', { exact: true }).waitFor();
    expect((await f.call('GET', '/api/messaging/conversations/' + f.conversation.id + '/review', undefined, f.admin.accessToken)).items).toHaveLength(0);
    expect((await f.call('GET', '/api/messaging/conversations/' + f.conversation.id + '/messages', undefined, f.peer.accessToken)).items).toHaveLength(1);
    expect(faults).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);
browserTest('the anonymous website widget uses native cookies, private file stages and the same reactive staff handoff without a Guardian account', async () => {
  const f = await fixture('website'), staff = await lease!.browser.newPage({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' });
  const guestContext = await lease!.browser.newContext({ viewport: { width: 390, height: 760 }, reducedMotion: 'reduce' }), guest = await guestContext.newPage();
  const errors: string[] = []; for (const page of [staff, guest]) { page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000); }
  try {
    await staff.goto(f.base + '/workspace?manual'); await staff.getByRole('button', { name: 'Open support queue', exact: true }).click();
    await staff.getByText('No requests waiting on this page.', { exact: true }).waitFor();
    await guest.goto(f.base + '/support'); await guest.getByRole('button', { name: 'Start a conversation', exact: true }).click();
    await guest.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
    expect(await guest.getByRole('complementary', { name: 'Conversations' }).count()).toBe(0);
    expect(await guest.evaluate(() => document.cookie)).not.toContain('zero_support_');
    const cookie = (await guestContext.cookies()).find(value => value.name === 'zero_support_website')!;
    expect(cookie.httpOnly).toBe(true); expect(cookie.sameSite).toBe('Strict');
    await guest.getByRole('textbox', { name: 'Message', exact: true }).fill('SYNTHETIC_ANONYMOUS_QUESTION');
    await guest.getByRole('button', { name: 'Send message', exact: true }).click();
    await staff.getByRole('button', { name: /^Claim support request / }).click();
    await staff.locator('.zero-messaging-transcript').getByText('SYNTHETIC_ANONYMOUS_QUESTION', { exact: true }).waitFor();
    await guest.bringToFront(); await guest.getByRole('textbox', { name: 'Message', exact: true }).click();
    expect(await guest.evaluate(() => ({ focused: document.hasFocus(), visibility: document.visibilityState }))).toEqual({ focused: true, visibility: 'visible' });
    const typingResponse = guest.waitForResponse(response => new URL(response.url()).pathname.endsWith('/typing') && response.request().method() === 'POST');
    await guest.getByRole('textbox', { name: 'Message', exact: true }).fill('ACTIVITY_TEXT_MUST_NOT_LEAVE_TYPING');
    expect((await typingResponse).status()).toBe(200);
    await staff.getByText('Visitor is typing…', { exact: true }).waitFor();
    await guest.getByRole('textbox', { name: 'Message', exact: true }).fill('');
    await staff.bringToFront(); await staff.getByRole('textbox', { name: 'Message', exact: true }).click();
    await staff.getByRole('textbox', { name: 'Message', exact: true }).fill('SYNTHETIC_PUBLIC_HUMAN_REPLY');
    await guest.getByText('workspace-admin is typing…', { exact: true }).waitFor();
    await staff.getByRole('button', { name: 'Send message', exact: true }).click();
    await guest.locator('.zero-messaging-transcript').getByText('SYNTHETIC_PUBLIC_HUMAN_REPLY', { exact: true }).waitFor();
    await guest.locator('input[type=file]:not([accept])').setInputFiles({ name: 'website-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic website bytes') });
    await guest.getByText('Ready', { exact: true }).waitFor(); await guest.getByRole('button', { name: 'Send message', exact: true }).click();
    await staff.getByRole('button', { name: 'website-note.txt', exact: false }).waitFor();
    await guest.reload(); await guest.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
    await guest.locator('.zero-messaging-transcript').getByText('SYNTHETIC_PUBLIC_HUMAN_REPLY', { exact: true }).waitFor();
    expect((await guestContext.cookies()).find(value => value.name === 'zero_support_website')!.value).toBe(cookie.value);
    await staff.getByRole('button', { name: 'Conversation options', exact: true }).click();
    await staff.getByRole('button', { name: 'Resolve support request', exact: true }).click();
    await staff.getByRole('alertdialog').getByRole('button', { name: 'Resolve support request', exact: true }).click();
    await guest.getByText('Archived conversation', { exact: true }).waitFor(); expect(await guest.getByRole('textbox', { name: 'Message', exact: true }).isDisabled()).toBe(true);
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]); await guest.screenshot({ path: join(evidence, 'public-support-native.png') });
    await guest.getByRole('button', { name: 'End chat', exact: true }).click(); await guest.getByRole('alertdialog').getByRole('button', { name: 'End session', exact: true }).click();
    await guest.getByRole('button', { name: 'Reconnect to support', exact: true }).waitFor();
    expect((await guestContext.cookies()).some(value => value.name === 'zero_support_website')).toBe(false);
  } finally { await guestContext.close(); await staff.close(); await f.close(); }
}, 90000);
browserTest('native human-first support enters a live content-free staff queue and claims the same customer conversation', async () => {
  const f = await fixture(true), staff = await lease!.browser.newPage({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' }), customer = await lease!.browser.newPage({ viewport: { width: 390, height: 760 }, reducedMotion: 'reduce' });
  const errors: string[] = []; for (const page of [staff, customer]) { page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000); }
  try {
    await staff.goto(f.base + '/workspace?manual');
    await staff.getByRole('button', { name: 'Open support queue', exact: true }).click();
    await staff.getByText('No requests waiting on this page.', { exact: true }).waitFor();
    await customer.goto(f.base + '/workspace?user=peer&manual');
    await customer.getByRole('button', { name: 'New conversation', exact: true }).click();
    await customer.getByRole('button', { name: 'Talk to a person', exact: true }).click();
    await customer.getByText('Waiting for a person', { exact: true }).waitFor();
    await customer.getByRole('textbox', { name: 'Message', exact: true }).fill('SYNTHETIC_CUSTOMER_SUPPORT_QUESTION');
    await customer.getByRole('button', { name: 'Send message', exact: true }).click();
    const claim = staff.getByRole('button', { name: /^Claim support request / });
    await claim.waitFor(); expect(await staff.getByText('SYNTHETIC_CUSTOMER_SUPPORT_QUESTION', { exact: true }).count()).toBe(0);
    await claim.click();
    await staff.getByText('SYNTHETIC_CUSTOMER_SUPPORT_QUESTION', { exact: true }).waitFor();
    await customer.getByText('Assigned to support', { exact: true }).waitFor();
    await staff.getByRole('textbox', { name: 'Message', exact: true }).fill('SYNTHETIC_NATIVE_HUMAN_REPLY');
    await staff.getByRole('button', { name: 'Send message', exact: true }).click();
    await customer.locator('.zero-messaging-transcript').getByText('SYNTHETIC_NATIVE_HUMAN_REPLY', { exact: true }).waitFor();
    await staff.getByRole('checkbox', { name: 'Private team note' }).check();
    await staff.getByRole('textbox', { name: 'Message', exact: true }).fill('SYNTHETIC_PRIVATE_SUPPORT_NOTE');
    await staff.getByRole('button', { name: 'Send message', exact: true }).click();
    await staff.getByText('SYNTHETIC_PRIVATE_SUPPORT_NOTE', { exact: true }).waitFor();
    expect(await customer.getByText('SYNTHETIC_PRIVATE_SUPPORT_NOTE', { exact: true }).count()).toBe(0);
    expect(await customer.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(await customer.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(761);
    expect(errors).toEqual([]);
    await customer.screenshot({ path: join(evidence, 'support-human-native.png') });
  } finally { await staff.close(); await customer.close(); await f.close(); }
}, 90000);

browserTest('default AppProvider workspace loads real identities, retains rows on live append, backfills and privately uploads native attachments', async () => {
  const f = await fixture(), page = await lease!.browser.newPage({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000);
  const typing: object[] = [];
  page.on('websocket', socket => socket.on('framesent', frame => { try { const value = JSON.parse(String(frame.payload));
    if (value.type === 'ephemeral.set' && value.topic?.startsWith('typing:messaging:')) typing.push({ type: value.type, topic: value.topic, value: value.value });
  } catch { /* Ignore non-JSON control frames; never retain auth frames. */ } }));
  try {
    await page.goto(f.base + '/workspace?manual');
    await page.getByRole('button', { name: 'workspace-peer', exact: false }).click();
    const transcript = page.locator('.zero-messaging-transcript');
    await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
    await page.locator('.zero-messaging-conversation-header [data-slot="avatar-presence-indicator"]').waitFor();
    await transcript.getByText('Synthetic native history 55', { exact: true }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(761);
    expect(errors).toEqual([]);
    const retained = page.locator('[data-message-id]').filter({ hasText: 'Synthetic native history 55' });
    await retained.evaluate(element => { element.dataset.retained = 'kept'; });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await retained.evaluate(element => getComputedStyle(element.closest('.zero-messaging-workspace-message')!).animationName)).toBe('none');
    await f.send('Synthetic live incoming'); await transcript.getByText('Synthetic live incoming', { exact: true }).waitFor();
    expect(await retained.getAttribute('data-retained')).toBe('kept');
    const incoming = transcript.getByText('Synthetic live incoming', { exact: true });
    expect(await incoming.evaluate(element => getComputedStyle(element.closest('.zero-messaging-workspace-message')!).animationName)).toBe('zero-messaging-message-enter');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await incoming.evaluate(element => getComputedStyle(element.closest('.zero-messaging-workspace-message')!).animationName)).toBe('none');
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(56);
    const viewport = page.locator('.zero-messaging-main [data-radix-scroll-area-viewport]');
    await viewport.evaluate(element => { element.scrollTop = 0; });
    await page.getByRole('button', { name: 'Load earlier messages', exact: true }).click();
    await transcript.getByText('Synthetic native history 1', { exact: true }).waitFor();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Browser-authored native message');
    await page.waitForFunction(() => document.querySelector('[data-slot="messaging-composer"] textarea')?.getAttribute('disabled') === null);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await transcript.getByText('Browser-authored native message', { exact: true }).waitFor();
    const input = page.locator('input[type=file]:not([accept])'); await input.setInputFiles({ name: 'synthetic-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic private bytes') });
    await page.getByText('Ready', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await page.getByRole('button', { name: 'synthetic-note.txt', exact: false }).waitFor();
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'synthetic-note.txt', exact: false }).click();
    const downloaded = await downloadEvent; expect(downloaded.suggestedFilename()).toBe('synthetic-note.txt');
    const bytes = await downloaded.createReadStream(); let contents = '';
    for await (const chunk of bytes!) contents += chunk.toString();
    expect(contents).toBe('Synthetic private bytes');
    const messages = await f.call('GET', `/api/messaging/conversations/${f.conversation.id}/messages`, undefined, f.peer.accessToken);
    expect(messages.items.filter((row: any) => row.text === 'Browser-authored native message')).toHaveLength(1);
    expect(messages.items[0].attachmentIds).toHaveLength(1);
    expect(typing.length).toBeGreaterThan(0); expect(JSON.stringify(typing)).not.toContain('Browser-authored native message');
    // Lose only the response, after the native server accepted the exact intent.
    let lost = false;
    await page.route('**/api/messaging/conversations/*/messages', async route => {
      if (!lost && route.request().method() === 'POST') { lost = true; const response = await route.fetch(); expect(response.status()).toBe(200); await route.abort('failed'); }
      else await route.continue();
    });
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Native accepted response lost');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await page.getByRole('button', { name: 'Check send result', exact: true }).waitFor();
    expect(await page.getByRole('textbox', { name: 'Message', exact: true }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Check send result', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('[data-slot="messaging-composer"] textarea') as HTMLTextAreaElement)?.value === '' && !document.querySelector('[data-slot="messaging-composer"] textarea')?.hasAttribute('disabled'));
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}/messages`, undefined, f.peer.accessToken)).items.filter((row: any) => row.text === 'Native accepted response lost')).toHaveLength(1);
    await page.unroute('**/api/messaging/conversations/*/messages');
    const sent = messages.items.find((row: any) => row.text === 'Browser-authored native message');
    const ownMessage = page.locator(`[data-message-id="${sent.id}"]`);
    await ownMessage.getByRole('button', { name: 'Message options', exact: true }).click();
    await page.getByRole('button', { name: 'React 👍', exact: true }).click();
    await ownMessage.getByRole('button', { name: '👍, 1 reaction', exact: true }).waitFor();
    await ownMessage.getByRole('button', { name: 'Message options', exact: true }).click();
    await page.getByRole('button', { name: 'Edit message', exact: true }).click();
    await page.getByRole('textbox', { name: 'Edit message', exact: true }).fill('Browser-authored edited message');
    await page.getByRole('button', { name: 'Save message', exact: true }).click();
    await ownMessage.getByText('Browser-authored edited message', { exact: true }).waitFor();
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}/messages/${sent.id}`, undefined, f.peer.accessToken)).revision).toBe(2);
    await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.screenshot({ path: join(evidence, 'native-desktop-light.png'), fullPage: true });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.screenshot({ path: join(evidence, 'native-desktop-dark.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await page.screenshot({ path: join(evidence, 'native-mobile-light.png'), fullPage: true });
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.getByRole('button', { name: 'New conversation', exact: true }).click();
    const start = page.getByRole('dialog', { name: 'Start a conversation' });
    await start.getByRole('button', { name: 'workspace-peer', exact: true }).click();
    await start.getByRole('button', { name: 'workspace-other', exact: true }).click();
    await start.getByRole('textbox', { name: 'Group name', exact: true }).fill('Native browser group');
    await start.getByRole('button', { name: 'Start group (2)', exact: true }).click();
    // Acceptance of the group and retirement of the previous input surface are
    // separate milestones. Never type into a departing animated portal.
    await start.waitFor({ state: 'detached' });
    await page.locator('.zero-messaging-conversation-header').getByRole('heading', { name: 'Native browser group', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Conversation options', exact: true }).click();
    const settings = page.locator('[data-slot="popover-content"][data-state="open"][aria-label="Conversation settings"]');
    await settings.getByRole('textbox', { name: 'Conversation name', exact: true }).fill('Native renamed group');
    await settings.getByRole('button', { name: 'Save conversation name', exact: true }).click();
    await page.locator('.zero-messaging-conversation-header').getByRole('heading', { name: 'Native renamed group', exact: true }).waitFor();
    await page.screenshot({ path: join(evidence, 'native-group-settings.png'), fullPage: true });
    const otherMember = page.locator(`[data-participant-id="${f.other.user.userId}"]`);
    await otherMember.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Remove participant', exact: true }).getByRole('button', { name: 'Remove participant', exact: true }).click();
    await otherMember.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Conversation options', exact: true }).click();
    await page.getByRole('button', { name: 'Add workspace-other', exact: true }).click();
    await otherMember.waitFor();
    await page.getByRole('button', { name: 'Archive conversation', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Archive conversation', exact: true });
    await confirm.getByRole('button', { name: 'Archive conversation', exact: true }).click(); await confirm.waitFor({ state: 'detached' });
    await page.locator('.zero-messaging-conversation-header').getByText('Archived conversation', { exact: true }).waitFor();
    expect(await page.getByRole('textbox', { name: 'Message', exact: true }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Conversation options', exact: true }).click();
    await page.getByRole('button', { name: 'Restore conversation', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Restore conversation', exact: true }).getByRole('button', { name: 'Restore conversation', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('[data-slot="messaging-composer"] textarea')?.hasAttribute('disabled'));
    await page.getByRole('button', { name: 'Conversation options', exact: true }).click();
    await page.locator(`[data-participant-id="${f.peer.user.userId}"]`).getByRole('button', { name: 'Make owner', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Transfer ownership', exact: true }).getByRole('button', { name: 'Transfer ownership', exact: true }).click();
    await page.getByRole('button', { name: 'Conversation options', exact: true }).click();
    await page.getByRole('button', { name: 'Leave conversation', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Leave conversation', exact: true }).getByRole('button', { name: 'Leave conversation', exact: true }).click();
    await page.getByText('Select a conversation', { exact: true }).waitFor();
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);

browserTest('visible-end reads require viewport visibility and dwell, respect an explicit blur fence, and clear native revoked history', async () => {
  const f = await fixture(), context = await lease!.browser.newContext({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' }), page = await context.newPage();
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000);
  try {
    await page.goto(f.base + '/workspace'); await page.bringToFront();
    await page.getByRole('button', { name: 'workspace-peer', exact: false }).click();
    await page.evaluate(() => { document.getElementById('root')!.style.transform = 'translateY(1200px)'; });
    await page.locator('.zero-messaging-transcript').getByText('Synthetic native history 55', { exact: true }).waitFor({ state: 'attached' });
    // Negative observation spans the documented 750ms dwell, not a network-ready heuristic.
    await page.waitForTimeout(1000);
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(55);
    await page.evaluate(() => { document.getElementById('root')!.style.transform = ''; });
    const firstRead = page.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST' && response.status() === 200);
    await page.bringToFront(); await page.getByRole('textbox', { name: 'Message', exact: true }).focus(); await firstRead;
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(0);
    // Headless Chromium/Playwright force document focus; switching tabs is not
    // an OS-focus qualification. Exercise the explicit browser-event fence and
    // retain that limitation in the evidence instead of faking hasFocus().
    await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
    await f.send('Not read in an unfocused tab'); await page.waitForTimeout(1000);
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(1);
    const nextRead = page.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST' && response.status() === 200);
    await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus'))); await nextRead;
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(0);
    const revocable = await f.call('POST', '/api/messaging/conversations', { kind: 'group', title: 'Native revocation check', userIds: [f.admin.user.userId] }, f.peer.accessToken, 'revocable-group');
    await f.call('POST', `/api/messaging/conversations/${revocable.id}/messages`, { text: 'Revocable synthetic history' }, f.peer.accessToken, 'revocable-history');
    await page.getByRole('button', { name: 'Native revocation check', exact: false }).click();
    await page.locator('.zero-messaging-transcript').getByText('Revocable synthetic history', { exact: true }).waitFor();
    await page.getByRole('button', { name: /^Message info/ }).click();
    await page.locator('.zero-messaging-info').waitFor();
    await f.call('POST', `/api/messaging/conversations/${revocable.id}/remove`, { expectedRevision: revocable.revision, userId: f.admin.user.userId }, f.peer.accessToken, 'revoke-browser-membership');
    await page.getByRole('alert').filter({ hasText: 'This conversation is unavailable. Recheck your access before retrying.' }).waitFor();
    expect(await page.locator('.zero-messaging-transcript').getByText('Revocable synthetic history', { exact: true }).count()).toBe(0);
    expect(await page.locator('.zero-messaging-info').count()).toBe(0);
    expect(await page.getByRole('textbox', { name: 'Message', exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); await f.close(); }
}, 90000);

browserTest('read focus resamples a delayed getter, cancels on blur and requires trusted activity to recover a missed focus event', async () => {
  const f = await fixture(), page = await lease!.browser.newPage({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  try {
    await page.goto(f.base + '/workspace');
    const initial = page.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST' && response.status() === 200);
    await page.getByRole('button', { name: 'workspace-peer', exact: false }).click(); await page.getByRole('textbox', { name: 'Message', exact: true }).click(); await initial;
    // Deterministic event-order regression only, not OS-focus qualification.
    await page.evaluate(() => {
      let focused = false;
      Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused });
      Object.assign(window, { __syntheticFocus: (value: boolean) => { focused = value; } });
      window.dispatchEvent(new FocusEvent('blur'));
    });
    await f.send('Synthetic delayed focus getter');
    await page.locator('.zero-messaging-transcript').getByText('Synthetic delayed focus getter', { exact: true }).waitFor();
    const resumed = page.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST' && response.status() === 200);
    await page.evaluate(() => { window.dispatchEvent(new FocusEvent('focus')); (window as any).__syntheticFocus(true); }); await resumed;
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(0);
    await page.evaluate(() => { (window as any).__syntheticFocus(false); window.dispatchEvent(new FocusEvent('blur')); });
    await f.send('Synthetic blur cancels the pending frame');
    await page.locator('.zero-messaging-transcript').getByText('Synthetic blur cancels the pending frame', { exact: true }).waitFor();
    await page.evaluate(() => { window.dispatchEvent(new FocusEvent('focus')); (window as any).__syntheticFocus(true); window.dispatchEvent(new FocusEvent('blur')); });
    await page.waitForTimeout(1000);
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(1);
    await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    await page.waitForTimeout(1000);
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(1);
    const clicked = page.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST' && response.status() === 200);
    await page.getByRole('textbox', { name: 'Message', exact: true }).click(); await clicked;
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(0);
  } finally { await page.close(); await f.close(); }
}, 90000);

// Opt in on a workstation with a real window server. CI's headless event-fence
// check above cannot establish actual tab visibility/focus behavior.
const headedTest = playwrightTestBrowserAvailable && process.env.ZERO_MESSAGING_HEADED === '1' ? test : test.skip;
headedTest('headed Chromium qualifies native background-window admission and both notification audio files', async () => {
  const native = await launchNativeWindowBrowser();
  try { await qualifyAlertPolicy(native.browser, true, native.context); } finally { await native.close(); }
}, 120000);
headedTest('headed Chromium actual window focus interrupts read dwell and resumes only when visible and focused', async () => {
  const f = await fixture();
  const native = await launchNativeWindowBrowser(), context = native.context;
  const page = await context.newPage(), other = await context.newPage();
  await page.setViewportSize({ width: 1100, height: 760 });
  const faults: string[] = []; page.on('pageerror', error => faults.push(error.message)); page.setDefaultTimeout(12000);
  await page.addInitScript(() => {
    const rows: unknown[] = []; Object.assign(window, { __nativeReadFocus: rows });
    for (const type of ['focus', 'blur', 'focusin', 'visibilitychange', 'pointerdown']) {
      const target = type === 'visibilitychange' || type === 'focusin' || type === 'pointerdown' ? document : window;
      target.addEventListener(type, event => { rows.push({ type, trusted: event.isTrusted, focused: document.hasFocus(), visibility: document.visibilityState }); if (rows.length > 50) rows.shift(); });
    }
  });
  try {
    // Native default context with Playwright noDefaults: no focus emulation,
    // synthetic blur/focus/visibility events or overridden document getters.
    await page.goto(f.base + '/workspace'); await page.bringToFront();
    const initialRead = page.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST' && response.status() === 200);
    await page.getByRole('button', { name: 'workspace-peer', exact: false }).click();
    await page.getByRole('textbox', { name: 'Message', exact: true }).click(); await initialRead;
    await other.goto('about:blank'); await other.bringToFront();
    // Playwright opens separate native windows here. An unfocused window can
    // remain visible; requiring "hidden" would test a false browser premise.
    await page.waitForFunction(() => !document.hasFocus());
    const unfocused = await page.evaluate(() => ({ visibility: document.visibilityState, focused: document.hasFocus() }));
    await f.send('Synthetic unread while a real other window is active'); await page.waitForTimeout(1100);
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(1);
    const resumedRead = page.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST' && response.status() === 200);
    await page.bringToFront(); await page.getByRole('textbox', { name: 'Message', exact: true }).click();
    await page.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus()); await resumedRead;
    const visible = await page.evaluate(() => ({ visibility: document.visibilityState, focused: document.hasFocus() }));
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(0);
    expect(unfocused.focused).toBe(false); expect(visible).toEqual({ visibility: 'visible', focused: true }); expect(faults).toEqual([]);
    await Bun.write(join(evidence, 'headed-window-lifecycle.json'), JSON.stringify({ platform: process.platform, arch: process.arch, headless: false,
      syntheticLifecycleEvents: false, overriddenDocumentApis: false, unfocused, visible, unreadWhileUnfocused: 1, unreadAfterVisibleDwell: 0 }, null, 2));
  } catch (error) {
    const diagnostics = await page.evaluate(() => {
      const viewport = document.querySelector('.zero-messaging-transcript'), end = document.querySelector('.zero-messaging-workspace-end');
      const rect = (element: Element | null) => { const r = element?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, height: r.height } : null; };
      return { focused: document.hasFocus(), visibility: document.visibilityState, events: (window as unknown as { __nativeReadFocus: unknown[] }).__nativeReadFocus,
        viewport: rect(viewport), end: rect(end), innerHeight, scrollTop: viewport?.scrollTop, scrollHeight: viewport?.scrollHeight, clientHeight: viewport?.clientHeight,
        readError: document.body.textContent?.includes('Read position was not confirmed.') ?? false };
    });
    console.error('Synthetic native read diagnostics', JSON.stringify(diagnostics));
    throw error;
  } finally { await native.close(); await f.close(); }
}, 90000);

browserTest('voice recording survives disabled typing, discards locally, and plays after authorized send', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(12000);
  const writes: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => { if (request.url().includes('/attachments') && request.method() !== 'GET') writes.push(request.method()); });
  const action = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.addInitScript(() => {
      // Feed Chromium's real MediaRecorder a varying tone without opening any hardware.
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
        const context = new AudioContext(), output = context.createMediaStreamDestination();
        const tone = context.createOscillator(), gain = context.createGain();
        tone.connect(gain).connect(output);
        for (let n = 0; n < 80; n++) gain.gain.setValueAtTime(.003 * Math.pow(200, .5 + .5 * Math.sin(n * 1.12)), context.currentTime + n / 10);
        tone.start();
        await context.resume();
        const track = output.stream.getAudioTracks()[0]!;
        const stop = track.stop.bind(track);
        document.documentElement.dataset.mic = 'live';
        track.stop = () => { stop(); document.documentElement.dataset.mic = track.readyState; void context.close(); };
        return output.stream;
      } });
    });
    await page.goto(f.base + '/workspace?manual&quiet');
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.fill('Draft kept');
    await action('Attach files').tap();
    await page.locator('[data-source=voice]').tap();
    await page.getByText('0:01', { exact: true }).waitFor();
    expect(await page.locator('.zero-messaging-meter i').count()).toBe(40);
    // A pale brand fill needs its own contrasting text. Never use the fill as ink on a neutral surface.
    await page.locator('#root').evaluate(el => {
      (el as HTMLElement).style.cssText += '; --primary:#fffad0; --primary-foreground:#261e03; --card-foreground:#432d11; --zero-type-caption-size:15px; --zero-theme-duration-instant:0ms';
    });
    expect(await page.locator('.zero-messaging-meter i').first().evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s');
    await action('Stop recording').tap();
    await action('Attach voice message').waitFor();
    expect(await page.locator('.zero-voice-time').evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).fontSize]))
      .toEqual(['rgb(67, 45, 17)', '15px']);
    expect(await page.locator('html').getAttribute('data-mic')).toBe('ended');
    await action('Delete recording').tap();
    expect(await input.inputValue()).toBe('Draft kept');
    await input.fill('');
    await action('Record voice message').tap();
    await page.getByText('0:01', { exact: true }).waitFor();
    await action('Back to conversations').tap();
    await page.waitForFunction(() => document.documentElement.dataset.mic === 'ended');
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    expect(await page.getByRole('timer').count()).toBe(0);
    await action('Record voice message').tap();
    await page.getByText('0:01', { exact: true }).waitFor();
    await action('Stop recording').tap();
    await action('Attach voice message').waitFor();
    expect(writes).toHaveLength(0);
    await action('Attach voice message').tap();
    await page.getByText('Ready', { exact: true }).waitFor();
    expect(writes.length).toBeGreaterThan(0);
    await action('Send message').tap();
    const note = page.locator('.zero-messaging-transcript .zero-voice');
    await note.waitFor();
    expect(await note.locator('.zero-voice-time').evaluate(el => getComputedStyle(el).color)).toBe('rgb(38, 30, 3)');
    expect(await note.locator('audio').getAttribute('src')).toBeNull();
    await action('Play voice note').tap();
    await action('Pause voice note').tap();
    expect(await note.locator('audio').evaluate(a => (a as HTMLAudioElement).paused)).toBe(true);
    expect(await note.evaluate(node => node.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
    await action('Back to conversations').tap();
    await page.waitForFunction(() => !document.querySelector('.zero-voice audio[src]'));
    await page.locator('[data-conversation-id]').getByText('Attachment', { exact: true }).waitFor();
    const search = page.getByRole('textbox', { name: 'Search conversations' });
    expect(await search.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);


browserTest('missing optional capabilities leave ordinary chat, search and the directory usable', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.setDefaultTimeout(10000);
  let assistantRequests = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/messaging/assistants') assistantRequests++; });
  try {
    // Keep the real directory and message transports, but simulate a server predating the new controls.
    await page.route('**/api/messaging/config', async route => {
      const response = await route.fetch(), config = await response.json();
      delete config.reuseMatchingGroup;
      delete config.readSharing;
      delete config.historyPeriods;
      await route.fulfill({ response, json: config });
    });
    await page.goto(f.base + '/workspace?manual');
    await page.getByRole('button', { name: /workspace-peer/ }).click();
    const transcript = page.locator('.zero-messaging-transcript');
    await transcript.getByText('Synthetic native history 55', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Conversation options' }).click();
    await page.getByRole('button', { name: 'Search messages' }).waitFor();
    expect(await page.getByRole('button', { name: 'Start a group' }).count()).toBe(0);
    expect(await page.getByRole('switch', { name: 'Share read times' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    expect(await page.getByRole('button', { name: /Past groups|Start (audio|video) call/ }).count()).toBe(0);
    await page.getByRole('button', { name: 'New conversation', exact: true }).click();
    await page.locator('[data-start-person]').filter({ hasText: 'workspace-other' }).waitFor();
    expect(assistantRequests).toBe(0);
    await page.keyboard.press('Escape');
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.fill('Existing conversation still works');
    await input.press('Enter');
    await transcript.getByText('Existing conversation still works', { exact: true }).waitFor();
  } finally { await page.close(); await f.close(); }
}, 90000);

browserTest('starting a separate group preserves direct drafts and history, scopes calls and revokes history after leaving', async () => {
  const f = await fixture(false, 3);
  const options = { viewport: { width: 1100, height: 760 }, hasTouch: true, reducedMotion: 'reduce' as const };
  const admin = await lease!.browser.newPage(options), other = await lease!.browser.newPage(options);
  const errors: string[] = [];
  for (const page of [admin, other]) { page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message)); }
  const name = 'Weekend plans', draft = 'Unsent direct draft', message = 'Only the new group sees this';
  const direct = admin.locator(`[data-conversation-id="${f.conversation.id}"]`);
  const header = admin.locator('.zero-messaging-header'), transcript = admin.locator('.zero-messaging-transcript');
  const input = admin.getByRole('textbox', { name: 'Message', exact: true });
  const calls = async () => {
    await header.getByRole('button', { name: 'Start audio call', exact: true }).tap();
    await header.getByText('Missed audio call', { exact: true }).waitFor();
    await header.getByRole('button', { name: 'Start video call', exact: true }).tap();
    await header.getByText('Ongoing video call · 1:05', { exact: true }).waitFor();
    expect(await header.getByRole('button', { name: 'Start audio call', exact: true }).isDisabled()).toBe(true);
    await header.getByRole('button', { name: 'End test call', exact: true }).tap();
    await header.getByText('Video call ended · 1:27', { exact: true }).waitFor();
  };
  try {
    await admin.goto(f.base + '/workspace?manual&calls&rounded');
    await direct.tap();
    await transcript.getByText('Synthetic native history 55', { exact: true }).waitFor();
    await input.fill(draft);
    await calls();
    await header.getByRole('button', { name: 'Conversation options', exact: true }).tap();
    await admin.getByRole('button', { name: 'Start a group', exact: true }).tap();
    await admin.getByRole('textbox', { name: 'Find people', exact: true }).fill('workspace-other');
    const candidate = admin.locator('[data-start-person]').filter({ hasText: 'workspace-other' });
    expect(await candidate.locator('.zero-messaging-avatar').getAttribute('data-shape')).toBe('rounded');
    await candidate.tap();
    await admin.getByRole('textbox', { name: 'Group name', exact: true }).fill(name);
    await admin.getByRole('button', { name: 'Open group', exact: true }).tap();
    await header.getByRole('heading', { name, exact: true }).waitFor();
    await header.getByRole('button', { name: 'Start audio call' }).waitFor();
    expect(await header.locator('[data-call-status]').count()).toBe(0);
    expect(await input.inputValue()).toBe('');
    expect(await transcript.locator('[data-message-id]').count()).toBe(0);
    await calls();

    await other.goto(f.base + '/workspace?user=other&calls&manual');
    const row = other.locator('[data-conversation-open]').filter({ hasText: name });
    await row.tap();
    const groupId = await row.getAttribute('data-conversation-id');
    expect(groupId).toBeTruthy();
    expect(groupId).not.toBe(f.conversation.id);
    const groupPath = '/api/messaging/conversations/' + groupId;
    const group = await f.call('GET', groupPath, undefined, f.other.accessToken);
    expect(group.kind).toBe('group');
    expect(group.participants.map((person: { id: string }) => person.id).sort()).toEqual([f.admin.user.userId, f.peer.user.userId, f.other.user.userId].sort());
    const history = other.locator('.zero-messaging-transcript');
    await other.getByRole('button', { name: 'Start audio call', exact: true }).waitFor();
    expect(await history.locator('[data-message-id]').count()).toBe(0);
    expect(await other.locator('[data-call-status]').count()).toBe(0);
    await expect(f.call('GET', `/api/messaging/conversations/${f.conversation.id}/messages`, undefined, f.other.accessToken)).rejects.toThrow(/404 MESSAGING_NOT_FOUND/);
    await other.getByRole('textbox', { name: 'Message', exact: true }).fill(message);
    await other.getByRole('button', { name: 'Send message', exact: true }).tap();
    await transcript.getByText(message, { exact: true }).waitFor();
    await direct.tap();
    await transcript.getByText('Synthetic native history 55', { exact: true }).waitFor();
    expect(await input.inputValue()).toBe(draft);
    expect(await header.locator('[data-call-status]').count()).toBe(0);
    expect(await transcript.getByText(message, { exact: true }).count()).toBe(0);

    // The shortcut reopens the same authorized roster, without replacing the original name or duplicating the thread.
    await header.getByRole('button', { name: 'Conversation options', exact: true }).tap();
    await admin.getByRole('button', { name: 'Start a group', exact: true }).tap();
    await admin.locator('[data-start-person]').filter({ hasText: 'workspace-other' }).tap();
    await admin.getByRole('textbox', { name: 'Group name', exact: true }).fill('Ignore this new title');
    await admin.getByRole('button', { name: 'Open group', exact: true }).tap();
    await header.getByRole('heading', { name, exact: true }).waitFor();
    await transcript.getByText(message, { exact: true }).waitFor();
    expect(await admin.locator('[data-conversation-open]').count()).toBe(2);
    expect(await admin.locator('[data-conversation-open]').filter({ hasText: name }).getAttribute('data-conversation-id')).toBe(groupId);
    await header.getByRole('button', { name: 'Conversation options', exact: true }).tap();
    await admin.getByRole('button', { name: 'Make owner', exact: true }).first().waitFor();
    expect(await admin.locator('.zero-messaging-member-row .zero-messaging-avatar[data-shape="rounded"]').count()).toBe(3);
    const add = admin.getByRole('textbox', { name: 'Find participant to add' });
    expect(await add.count()).toBe(0);
    await other.reload();
    await row.tap();
    await history.getByText(message, { exact: true }).waitFor();
    expect(await history.locator('[data-message-id]').count()).toBe(1);
    await other.getByRole('button', { name: 'Conversation options', exact: true }).tap();
    await other.getByRole('button', { name: 'Leave conversation', exact: true }).tap();
    const confirm = other.getByRole('alertdialog', { name: 'Leave conversation', exact: true });
    await confirm.getByRole('button', { name: 'Leave conversation', exact: true }).tap();
    await other.getByText('Select a conversation', { exact: true }).waitFor();
    await row.waitFor({ state: 'detached' });
    await add.waitFor();
    const rejoin = admin.getByRole('button', { name: 'Add workspace-other', exact: true });
    expect(await rejoin.locator('.zero-messaging-avatar').getAttribute('data-shape')).toBe('rounded');
    await expect(f.call('GET', groupPath + '/messages', undefined, f.other.accessToken)).rejects.toThrow(/404 MESSAGING_NOT_FOUND/);
    expect(errors).toEqual([]);
  } finally { await admin.close(); await other.close(); await f.close(); }
}, 90000);

browserTest('conversation search pages to distant history without displacing the reader or marking messages read', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(f.base + '/workspace');
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    const transcript = page.locator('.zero-messaging-transcript');
    await transcript.getByText('Synthetic native history 55', { exact: true }).waitFor();
    expect(await transcript.getByText('Synthetic native history 1', { exact: true }).count()).toBe(0);
    const view = page.locator('.zero-messaging-main [data-radix-scroll-area-viewport]').first();
    const position = await view.evaluate(v => { v.scrollTop = 300; return v.scrollTop; });
    await page.getByRole('button', { name: 'Conversation options', exact: true }).tap();
    await page.getByRole('button', { name: 'Search messages', exact: true }).tap();
    const query = page.getByRole('textbox', { name: 'Search messages', exact: true });
    await query.fill('synthetic-no-such-word');
    await page.getByText('No matching messages.', { exact: true }).waitFor();
    await query.fill('native hist');
    const hits = page.locator('[data-search-result]');
    await hits.first().getByText('Synthetic native history 55', { exact: true }).waitFor();
    expect(await hits.count()).toBe(12);
    const older = page.getByRole('button', { name: 'Older results', exact: true });
    await older.tap();
    await hits.first().getByText('Synthetic native history 43', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Newer results', exact: true }).tap();
    await hits.first().getByText('Synthetic native history 55', { exact: true }).waitFor();
    for (const n of [43, 31, 19, 7]) {
      await older.tap();
      await hits.first().getByText('Synthetic native history ' + n, { exact: true }).waitFor();
    }
    await hits.getByText('Synthetic native history 1', { exact: true }).tap();
    const selected = page.locator('[data-search-anchor]');
    await selected.getByText('Synthetic native history 1', { exact: true }).waitFor();
    expect(await selected.textContent()).toContain('workspace-peer');
    expect(await selected.locator('mark').textContent()).toBe('native');
    expect(await page.getByRole('button', { name: 'Back to conversation settings' }).count()).toBe(0);
    expect(await page.locator('.zero-messaging-search article').count()).toBe(5);
    await page.getByRole('button', { name: 'Next match' }).tap();
    await selected.getByText('Synthetic native history 2', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Previous match' }).tap();
    await selected.getByText('Synthetic native history 1', { exact: true }).waitFor();
    await page.screenshot({ path: join(evidence, 'search-context.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'Back to results' }).tap();
    await hits.first().getByText('Synthetic native history 7', { exact: true }).waitFor();
    expect(await hits.last().evaluate(el => el === document.activeElement)).toBe(true);
    expect(await view.evaluate(v => v.scrollTop)).toBeCloseTo(position, 0);
    expect(await transcript.getByText('Synthetic native history 1', { exact: true }).count()).toBe(0);
    // Even when the live viewport is at its end, search must suspend visible-end confirmations.
    await view.evaluate(v => { v.scrollTop = v.scrollHeight; });
    await f.send('Unseen during search');
    await transcript.getByText('Unseen during search', { exact: true }).waitFor();
    await page.waitForTimeout(950);
    expect((await f.call('GET', '/api/messaging/conversations/' + f.conversation.id, undefined, f.admin.accessToken)).unreadCount).toBeGreaterThan(0);
    // Edits to messages outside the live transcript must retire their search results and context too.
    const thread = '/api/messaging/conversations/' + f.conversation.id + '/messages';
    const first = (await f.call('GET', thread + '?after=0&limit=2', undefined, f.admin.accessToken)).items;
    const edit = (index: number) => f.call('PUT', thread + '/' + first[index].id,
      { text: 'Changed outside the loaded page', expectedRevision: first[index].revision }, f.peer.accessToken, crypto.randomUUID());
    await edit(0);
    await page.getByText('Synthetic native history 1', { exact: true }).waitFor({ state: 'detached', timeout: 3500 });
    await hits.getByText('Synthetic native history 2', { exact: true }).tap();
    await selected.getByText('Synthetic native history 2', { exact: true }).waitFor();
    await edit(1);
    await selected.waitFor({ state: 'detached', timeout: 3500 });
    expect(await page.locator('.zero-messaging-search').getByText('Synthetic native history 2', { exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Back to conversation settings' }).tap();
    await query.waitFor({ state: 'detached' });
    expect(await hits.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);

browserTest('mobile composer stays visible and snug through overlay, pan, host resize and keyboard dismissal', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(f.base + '/workspace?manual');
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.waitFor();
    expect(await input.evaluate(field => document.activeElement === field)).toBe(false);
    await input.tap();
    await input.fill('A multiline draft\nsecond\nthird\nfourth\nfifth\nlast');
    // The soft keyboard may change the visual viewport, the host, or both, in either order.
    const issues: string[] = [];
    /** Check both edges of the controls, including the footer's own overflow clip. */
    async function check(label: string) {
      const result = await input.evaluate(async field => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const visual = visualViewport!;
        const layout = field.closest('.zero-messaging-layout')!;
        const footer = field.closest('footer')!.getBoundingClientRect();
        const edge = Math.min(visual.offsetTop + visual.height, layout.getBoundingClientRect().top + layout.clientTop + layout.clientHeight);
        const text = field.getBoundingClientRect(), send = field.closest('form')!.querySelector('button[type=submit]')!.getBoundingClientRect();
        const top = Math.max(footer.top, visual.offsetTop);
        return { gap: Math.round(edge - footer.bottom), clipped: Math.max(0, Math.ceil(top - Math.min(text.top, send.top)),
          Math.ceil(Math.max(text.bottom, send.bottom) - Math.min(edge, footer.bottom))), padding: Math.round(edge - text.bottom),
          focused: document.activeElement === field };
      });
      if (Math.abs(result.gap) > 1 || result.clipped || result.padding > 16 || !result.focused) issues.push(label + ' ' + JSON.stringify(result));
    }
    /** Simulate an overlay keyboard whose browser also pans to the caret. */
    const overlay = (height: number, offsetTop = 0) => page.evaluate(([height, offsetTop]) => {
      Object.defineProperties(visualViewport!, {
        height: { configurable: true, value: height }, offsetTop: { configurable: true, value: offsetTop },
      });
      visualViewport!.dispatchEvent(new Event('resize'));
      visualViewport!.dispatchEvent(new Event('scroll'));
    }, [height, offsetTop]);
    await check('opened');
    await overlay(620);
    await check('opening');
    await overlay(440, 40);
    await check('panned');
    await page.evaluate(() => { document.querySelector<HTMLElement>('#root')!.style.height = '540px'; });
    await check('host shrank');
    await page.evaluate(() => { document.querySelector<HTMLElement>('#root')!.style.height = ''; });
    await check('host restored');
    await page.evaluate(() => {
      const root = document.getElementById('root')!;
      root.style.overflowY = 'auto';
      root.appendChild(document.createElement('div')).style.height = '120px';
      root.scrollTop = 90;
    });
    await check('outer pane scrolled');
    await page.evaluate(() => {
      const root = document.getElementById('root')!;
      root.scrollTop = 0;
      root.lastElementChild!.remove();
      root.style.overflowY = '';
    });
    await check('outer pane restored');
    // User zoom shrinks the visual viewport too. It must not collapse the transcript.
    expect(await input.evaluate(async field => {
      Object.defineProperty(visualViewport!, 'scale', { configurable: true, value: 1.5 });
      visualViewport!.dispatchEvent(new Event('resize'));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      Reflect.deleteProperty(visualViewport!, 'scale');
      return field.closest('.zero-messaging-main')!.getBoundingClientRect().height;
    })).toBeGreaterThan(800);
    await overlay(180);
    await check('short pane');
    // Isolate the changing height of a typing indicator from the lifetime of a peer's activity.
    await input.evaluate(field => {
      const typing = document.createElement('div');
      typing.className = 'zero-messaging-typing';
      typing.textContent = 'Someone is typing…';
      field.closest('form')!.before(typing);
    });
    await check('typing indicator appeared');
    await input.evaluate(field => field.closest('form')!.previousElementSibling!.remove());
    await check('typing indicator cleared');
    await page.evaluate(() => {
      Reflect.deleteProperty(visualViewport!, 'height');
      Reflect.deleteProperty(visualViewport!, 'offsetTop');
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await check('dismissed with focus');
    await page.setViewportSize({ width: 740, height: 170 });
    await check('landscape with resizing keyboard');
    await page.setViewportSize({ width: 390, height: 844 });
    await check('portrait restored');
    await input.fill('Sent from the keyboard');
    await input.press('Enter');
    await page.locator('.zero-messaging-transcript').getByText('Sent from the keyboard', { exact: true }).waitFor();
    expect(await input.evaluate(field => document.activeElement === field)).toBe(true);
    expect(issues).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90_000);

browserTest('phone jump counts incoming rows, yields to touch and preserves the reader through keyboard reflow', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    reducedMotion: 'no-preference' });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(f.base + '/workspace?manual');
    await page.getByRole('button', { name: /workspace-peer/ }).tap();
    const viewport = page.locator('.zero-messaging-main [data-radix-scroll-area-viewport]');
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    const jump = page.getByRole('button', { name: /Jump to latest/ });
    await viewport.getByText('Synthetic native history 55', { exact: true }).waitFor();
    await input.focus();
    // Simulate an overlay keyboard that shrinks only the visual viewport.
    await page.evaluate(() => {
      Object.defineProperty(visualViewport!, 'height', { configurable: true, value: 480 });
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await page.waitForFunction(() => {
      const v = document.querySelector('.zero-messaging-main [data-radix-scroll-area-viewport]')!;
      const composer = document.querySelector('.zero-messaging-composer-area')!;
      return composer.getBoundingClientRect().bottom <= 481 && v.scrollHeight - v.scrollTop - v.clientHeight < 2;
    });
    await viewport.evaluate(v => { v.scrollTop = 320; });
    await jump.waitFor();
    await page.evaluate(() => {
      Reflect.deleteProperty(visualViewport!, 'height');
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    await page.setViewportSize({ width: 390, height: 520 });
    await f.send('New peer message A');
    await page.getByRole('button', { name: '1 new message · Jump to latest' }).waitFor();
    await f.send('New peer message B');
    await page.getByRole('button', { name: '2 new messages · Jump to latest' }).waitFor();
    expect(await viewport.evaluate(v => v.scrollTop)).toBeCloseTo(320, 0);
    expect((await jump.boundingBox())!.y - (await viewport.boundingBox())!.y).toBeLessThan(24);
    // Inspect real intermediate frames and interrupt with the same input event used during a touch drag.
    const interrupted = await viewport.evaluate(async v => {
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const start = v.scrollTop;
      document.querySelector<HTMLButtonElement>('.zero-workspace-jump button')!.click();
      for (let i = 0; i < 8 && v.scrollTop === start; i++) await frame();
      const middle = v.scrollTop;
      v.dispatchEvent(new Event('touchstart'));
      await frame(); await frame();
      return middle > start && middle < v.scrollHeight - v.clientHeight && v.scrollTop === middle;
    });
    expect(interrupted).toBe(true);
    await jump.tap();
    await jump.waitFor({ state: 'hidden' });
    expect(await viewport.evaluate(v => v.scrollHeight - v.scrollTop - v.clientHeight)).toBeLessThan(2);
    // Reflow from delayed attachment dimensions should not unpin a following reader.
    await viewport.evaluate(v => { v.querySelector<HTMLElement>('[data-message-id]')!.style.paddingBottom = '140px'; });
    await page.waitForFunction(() => {
      const v = document.querySelector('.zero-messaging-main [data-radix-scroll-area-viewport]')!;
      return v.scrollHeight - v.scrollTop - v.clientHeight < 2;
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await viewport.evaluate(v => { v.scrollTop = 320; });
    await jump.waitFor();
    expect(await jump.getAttribute('aria-label')).toBe('Jump to latest');
    await jump.tap();
    await jump.waitFor({ state: 'hidden' });
    expect(await viewport.evaluate(v => v.scrollHeight - v.scrollTop - v.clientHeight)).toBeLessThan(2);
    expect((await f.call('GET', `/api/messaging/conversations/${f.conversation.id}`, undefined, f.admin.accessToken)).unreadCount).toBe(57);
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90_000);

browserTest('direct read times require two opt-ins, an acknowledged read and continuing consent in the open panel', async () => {
  const f = await fixture();
  const admin = await lease!.browser.newPage(), peer = await lease!.browser.newPage();
  const errors: string[] = [];
  for (const page of [admin, peer]) {
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
  }
  const direct = '[data-conversation-id="' + f.conversation.id + '"]';
  const change = async (page: typeof admin, enabled: boolean) => {
    await page.getByRole('button', { name: 'Conversation options', exact: true }).click();
    const consent = page.getByRole('switch', { name: 'Share read times' });
    await consent.waitFor();
    expect(await consent.getAttribute('aria-checked')).toBe(String(!enabled));
    const saved = page.waitForResponse(response => response.url().endsWith('/read-sharing') && response.request().method() === 'POST');
    await consent.click();
    expect((await saved).ok()).toBe(true);
    await page.locator('[role=switch][aria-checked=' + enabled + ']').waitFor();
    await page.keyboard.press('Escape');
  };
  const transcript = admin.locator('.zero-messaging-transcript');
  const input = admin.getByRole('textbox', { name: 'Message', exact: true });
  try {
    await Promise.all([admin.goto(f.base + '/workspace?manual'), peer.goto(f.base + '/workspace?user=peer')]);
    for (const page of [admin, peer]) {
      await page.locator(direct).click();
      await page.locator('.zero-messaging-transcript').getByText('Synthetic native history 55', { exact: true }).waitFor();
    }
    await change(admin, true);
    await input.fill('Before both opted in'); await input.press('Enter');
    await peer.locator('.zero-messaging-transcript').getByText('Before both opted in', { exact: true }).waitFor();
    await change(peer, true);
    const confirmed = peer.waitForResponse(response => response.url().endsWith('/read') && response.request().method() === 'POST'
      && response.request().postDataJSON()?.throughSequence === 57);
    await input.fill('After both opted in'); await input.press('Enter');
    await peer.bringToFront();
    expect((await confirmed).ok()).toBe(true);
    await admin.bringToFront();
    const info = (text: string) => transcript.locator('[data-message-id]').filter({ hasText: text }).getByRole('button', { name: /Message info/ });
    const earlier = admin.waitForResponse(r => r.url().endsWith('/read-time/live'));
    await info('Before both opted in').click();
    expect((await earlier).ok()).toBe(true);
    expect(await admin.locator('[data-read-time]').count()).toBe(0);
    await admin.keyboard.press('Escape');
    await info('After both opted in').click();
    const receipt = admin.locator('[data-read-time]');
    await receipt.waitFor();
    expect(await receipt.textContent()).toContain('Read');
    const contact = '/api/messaging/contacts/' + f.admin.user.userId;
    await f.call('POST', contact + '/block', {}, f.peer.accessToken, crypto.randomUUID());
    await receipt.waitFor({ state: 'detached', timeout: 3500 });
    await f.call('POST', contact + '/unblock', {}, f.peer.accessToken, crypto.randomUUID());
    await receipt.waitFor({ timeout: 3500 });
    await change(peer, false);
    await receipt.waitFor({ state: 'detached' });
    expect(await admin.locator('.zero-messaging-info').isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally { await admin.close(); await peer.close(); await f.close(); }
}, 90000);

browserTest('past groups separate two voluntary periods, protect files and clear an open view on owner removal', async () => {
  const f = await fixture();
  const page = await lease!.browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  try {
    const owner = f.admin.accessToken, reader = f.other.accessToken, userId = f.other.user.userId;
    const api = '/api/messaging/history-periods', firstTitle = 'First membership', secondTitle = 'Second membership';
    const group = await f.call('POST', '/api/messaging/conversations', { kind: 'group', title: firstTitle, userIds: [userId, f.peer.user.userId] }, owner, crypto.randomUUID());
    const thread = '/api/messaging/conversations/' + group.id;
    const change = async (action: 'add' | 'remove' | 'rename', token = owner) => {
      const { revision } = await f.call('GET', thread, undefined, owner);
      await f.call('POST', thread + '/' + action, { expectedRevision: revision, ...(action === 'rename' ? { title: secondTitle } : { userId }) }, token, crypto.randomUUID());
    };
    const send = (text: string) => f.call('POST', thread + '/messages', { text }, owner, crypto.randomUUID());
    await send('Before departure');
    const editable = await send('Original text');
    const workspace = f.base + '/workspace?user=other&quiet';
    await page.goto(workspace);
    await page.locator('[data-conversation-open]').filter({ hasText: firstTitle }).tap();
    await page.locator('input[type=file]:not([accept])').setInputFiles({ name: 'before.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic past bytes') });
    await page.getByText('Ready', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Send message', exact: true }).tap();
    await page.getByRole('button', { name: /before\.txt/ }).waitFor();
    await page.goto('about:blank');
    await change('remove', reader);
    await send('First gap');
    await change('rename');
    await f.call('PUT', thread + '/messages/' + editable.id, { text: 'Changed during gap', expectedRevision: editable.revision }, owner, crypto.randomUUID());
    await expect(f.call('GET', thread + '/messages', undefined, reader)).rejects.toThrow(/404/);
    const first = (await f.call('GET', api, undefined, reader)).items[0];
    expect(first.title).toBe(firstTitle);
    const old = api + '/' + first.id + '/messages';
    await expect(f.call('GET', old, undefined, owner)).rejects.toThrow(/404/);
    await expect(f.call('GET', old + '?actor=other', undefined, reader)).rejects.toThrow(/422/);
    const rows = (await f.call('GET', old, undefined, reader)).items;
    expect(rows.map((row: { text: string }) => row.text)).toEqual(['', '', 'Before departure']);
    expect(rows[1].deleted).toBe(true);
    expect('reactions' in rows[0]).toBe(false);
    const attachment = thread + '/attachments/' + rows[0].attachmentIds[0];
    await expect(f.call('GET', attachment, undefined, reader)).rejects.toThrow(/404/);
    await change('add');
    await send('After first return');
    await change('remove', reader);
    await send('Second gap');
    const second = (await f.call('GET', api + '?limit=1', undefined, reader)).items[0];
    expect(second.title).toBe(secondTitle);
    await expect(f.call('GET', attachment + '?historyPeriodId=' + second.id, undefined, reader)).rejects.toThrow(/404/);
    const wrong = await fetch(f.base + attachment + '/content?historyPeriodId=' + second.id, { headers: { Authorization: 'Bearer ' + reader } });
    expect(wrong.status).toBe(404); await wrong.body?.cancel();
    await change('add');
    await send('Current membership');
    const current = await f.call('GET', thread + '/messages', undefined, reader);
    expect(current.items.map((row: { text: string }) => row.text)).toEqual(['Current membership']);
    await page.goto(workspace);
    await page.getByRole('button', { name: 'Past groups', exact: true }).tap();
    const panel = page.getByRole('dialog', { name: 'Past groups' });
    await panel.getByRole('button', { name: new RegExp(secondTitle) }).tap();
    await panel.getByText('After first return', { exact: true }).waitFor();
    expect(await panel.locator('article').count()).toBe(1);
    await panel.getByRole('button', { name: 'Back to past groups' }).tap();
    await panel.getByRole('button', { name: new RegExp(firstTitle) }).tap();
    await panel.getByText('Before departure', { exact: true }).waitFor();
    expect(await panel.getByText('Message unavailable').count()).toBe(1);
    expect(await panel.getByText(/gap|Current membership|After first return/).count()).toBe(0);
    expect(await panel.getByRole('button', { name: /Send message|Message options|Start .* call/ }).count()).toBe(0);
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    const bounds = await page.locator('.zero-messaging-sidebar').boundingBox();
    const body = await panel.boundingBox();
    expect(body!.x).toBeGreaterThanOrEqual(bounds!.x);
    expect(body!.x + body!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
    await page.screenshot({ path: join(evidence, 'past-groups.png'), animations: 'disabled' });
    const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Download past attachment 1' }).tap()]);
    expect(download.suggestedFilename()).toBe('before.txt');
    const source = await download.createReadStream(); let contents = '';
    for await (const chunk of source!) contents += chunk.toString();
    expect(contents).toBe('Synthetic past bytes');
    const search = panel.getByRole('textbox', { name: 'Search past messages' });
    await search.fill('gap');
    await panel.getByText('No matching past messages.').waitFor();
    await search.fill('before dep');
    await panel.getByText('Before departure', { exact: true }).waitFor();
    expect((await f.call('GET', thread, undefined, reader)).unreadCount).toBe(1);
    await change('remove');
    await panel.getByRole('alert').waitFor();
    expect(await panel.getByText(/Before departure|First membership/).count()).toBe(0);
    expect((await f.call('GET', api, undefined, reader)).items).toEqual([]);
    await expect(f.call('GET', old, undefined, reader)).rejects.toThrow(/404/);
    await expect(f.call('GET', attachment + '?historyPeriodId=' + first.id, undefined, reader)).rejects.toThrow(/404/);
    await panel.getByRole('button', { name: 'Close past groups' }).tap();
    await panel.waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  } finally { await page.close(); await f.close(); }
}, 90000);

/** Observe successful media playback without mocking authorization, playback or focus. */
async function captureSounds(page: import('playwright').Page) {
  await page.addInitScript(() => {
    const target = window as unknown as { __played: string[] }; target.__played = [];
    const original = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const audible = this.volume > 0, src = this.src;
      const result = original.call(this);
      void result.then(() => { if (audible) target.__played.push(src); }).catch(() => {});
      return result;
    };
  });
  return () => page.evaluate(() => (window as unknown as { __played: string[] }).__played);
}

browserTest('phone mention picker sends a real selection and only an unmuted active mention sounds', async () => {
  const f = await fixture('notices');
  const a = await lease!.browser.newContext({ viewport: { width: 390, height: 810 }, reducedMotion: 'reduce', hasTouch: true });
  const b = await lease!.browser.newContext({ viewport: { width: 360, height: 760 }, reducedMotion: 'reduce', hasTouch: true });
  const receiver = await a.newPage(), sender = await b.newPage();
  const errors: string[] = [];
  for (const page of [receiver, sender]) { page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message)); }
  try {
    const played = await captureSounds(receiver);
    await receiver.goto(f.base + '/workspace?manual&sounds');
    await receiver.getByTestId('sound-status').getByText('locked', { exact: true }).waitFor();
    await receiver.getByRole('button', { name: /workspace-peer/ }).tap();
    await receiver.getByRole('textbox', { name: 'Message', exact: true }).tap();
    await receiver.getByTestId('sound-status').getByText('ready', { exact: true }).waitFor();
    await sender.goto(f.base + '/workspace?user=peer&manual');
    await sender.getByRole('button', { name: /workspace-admin/ }).tap();
    const field = sender.getByRole('textbox', { name: 'Message', exact: true });
    await field.tap(); await field.fill('@work');
    const list = sender.getByRole('listbox', { name: 'Mention someone' });
    const choice = list.getByRole('option', { name: /workspace-admin/ });
    await choice.waitFor(); expect(await list.getByRole('option').count()).toBe(1);
    await sender.screenshot({ path: join(evidence, 'mention-picker.png') });
    const box = (await list.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(361);
    expect(box.y + box.height).toBeLessThanOrEqual(760);
    await field.press('Escape'); await list.waitFor({ state: 'hidden' });
    await field.fill('@other'); expect(await list.isVisible()).toBe(false);
    await field.fill('@adm'); await choice.waitFor(); await choice.tap();
    expect(await field.inputValue()).toBe('@workspace-admin ');
    await field.fill('@work'); await choice.waitFor(); await field.press('Enter');
    expect(await field.inputValue()).toBe('@workspace-admin ');
    await field.pressSequentially('hello');
    await receiver.bringToFront();
    await sender.getByRole('button', { name: 'Send message', exact: true }).click();
    await receiver.locator('.zero-messaging-transcript .zero-messaging-mention').filter({ hasText: '@workspace-admin' }).waitFor();
    await receiver.waitForFunction(() => (window as unknown as { __played: string[] }).__played.length > 0);
    expect(await played()).toHaveLength(1);
    expect((await played())[0]).toMatch(/\/mention-[a-z0-9]+\.mp3$/);
    expect(await receiver.locator('[data-sonner-toast]').count()).toBe(0);
    await receiver.getByRole('button', { name: 'Conversation options' }).tap();
    const person = receiver.getByRole('switch', { name: 'Mute workspace-peer across chats' });
    const conversation = receiver.getByRole('switch', { name: 'Mute conversation' });
    await person.waitFor();
    await receiver.screenshot({ path: join(evidence, 'mute-options.png') });
    const tag = '@workspace-admin';
    for (const [index, control] of [person, conversation].entries()) {
      await control.tap();
      expect(await control.isChecked()).toBe(true);
      await receiver.waitForTimeout(800); // Outside the independent burst coalescing window.
      await f.call('POST', '/api/messaging/conversations/' + f.conversation.id + '/messages', {
        text: tag + ' hello ' + index, mentions: [{ userId: f.admin.user.userId, start: 0, length: tag.length }],
      }, f.peer.accessToken, 'muted-' + index);
      await receiver.getByTestId('notice-count').getByText(String(index + 2), { exact: true }).waitFor();
      expect(await played()).toHaveLength(1);
      expect(await receiver.locator('[data-sonner-toast]').count()).toBe(0);
      await control.tap(); expect(await control.isChecked()).toBe(false);
    }
    expect(errors).toEqual([]);
  } finally { await a.close(); await b.close(); await f.close(); }
}, 90000);

for (const sync of [false, true]) browserTest('alert settings round trip, preview, DND and account isolation with ' + (sync ? 'StateSync' : 'device storage'), async () => {
  const f = await fixture('notices', 100, sync);
  const context = await lease!.browser.newContext({ viewport: { width: 360, height: 790 }, reducedMotion: 'reduce' });
  const page = await context.newPage(); page.setDefaultTimeout(10000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  try {
    const played = await captureSounds(page);
    const address = f.base + '/workspace?sounds&preferences' + (sync ? '&sync' : '');
    await page.goto(address);
    const dnd = page.getByRole('switch', { name: 'Do not disturb' });
    await dnd.waitFor();
    await page.getByText(sync ? 'Changes sync across your signed-in devices.' : 'Changes apply to this account on this device.').waitFor();
    await page.getByTestId('sound-status').getByText('locked', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Preview mentions sound' }).click();
    await page.waitForFunction(() => (window as unknown as { __played: string[] }).__played.length > 0);
    expect((await played())[0]).toMatch(/\/mention-[a-z0-9]+\.mp3$/);
    await page.getByRole('combobox', { name: 'Messages sound' }).click();
    await page.getByRole('option', { name: 'Glass' }).click();
    await page.getByRole('switch', { name: 'Quiet hours' }).click();
    await page.getByRole('combobox', { name: 'Quiet hours start' }).waitFor();
    if (!sync) await page.screenshot({ path: join(evidence, 'alert-settings.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('switch', { name: 'Quiet hours' }).click();
    await dnd.click();
    await f.send('Synthetic notification during DND', 'dnd-message');
    await page.getByTestId('notice-count').getByText('1', { exact: true }).waitFor();
    expect(await played()).toHaveLength(1);
    expect(await page.locator('[data-sonner-toast]').count()).toBe(0);
    await page.reload(); await dnd.waitFor();
    expect(await dnd.isChecked()).toBe(true);
    expect(await page.getByRole('combobox', { name: 'Messages sound' }).innerText()).toContain('Glass');
    await page.goto(address + '&user=peer'); await dnd.waitFor();
    expect(await dnd.isChecked()).toBe(false);
    expect(await page.getByRole('combobox', { name: 'Messages sound' }).innerText()).toContain('Pop');
    await page.goto(f.base + '/workspace?preferences');
    await page.getByRole('region', { name: 'Availability' }).waitFor();
    expect(await dnd.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); await f.close(); }
}, 90000);

browserTest('silencing Busy follows live Guardian status and keeps the toast and notification', async () => {
  const f = await fixture('notices');
  const context = await lease!.browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage(); page.setDefaultTimeout(14000);
  try {
    const played = await captureSounds(page);
    await page.goto(f.base + '/workspace?sounds&preferences');
    await page.getByTestId('sound-status').getByText('locked', { exact: true }).waitFor();
    await page.getByText('Silence sounds by status').click();
    await page.getByRole('switch', { name: 'Busy', exact: true }).click();
    const select = page.getByRole('combobox', { name: 'Status', exact: true });
    const choose = async (value: string) => {
      await select.click();
      await page.getByRole('option', { name: value, exact: true }).click();
      await page.getByTestId('observed-status').getByText(value.toLowerCase(), { exact: true }).waitFor();
    };
    await choose('Busy');
    await page.getByTestId('sound-status').getByText('ready', { exact: true }).waitFor();
    await f.send('Synthetic quiet Busy message', 'quiet-busy');
    await page.getByTestId('notice-count').getByText('1', { exact: true }).waitFor();
    await page.locator('[data-sonner-toast]').first().waitFor();
    expect(await played()).toEqual([]);
    await choose('Available');
    await f.send('Synthetic audible message', 'after-busy');
    await page.waitForFunction(() => (window as unknown as { __played: string[] }).__played.length === 1);
    expect((await played())[0]).toMatch(/\/chat-message-[a-z0-9]+\.mp3$/);
  } finally { await context.close(); await f.close(); }
}, 90000);
