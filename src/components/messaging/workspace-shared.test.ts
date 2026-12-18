/** Synthetic projections exercise admission, exclusive upper/lower bounds and late private reads. */
import { expect, test } from 'bun:test';
import type { MessagingAttachment } from '../../messaging/attachment-contracts';
import type { DurableMessage, MessageHistoryQuery, MessagingPage } from '../../messaging/contracts';
import { MessagingWorkspaceController } from './messaging-workspace-controller';
import { workspaceFixture, workspaceMessage } from './workspace.test-fixtures';
import { sharedScope, watchSharedPage, type SharedPage, type SharedRequest } from './workspace-shared-page';
import { sharedReferences } from './workspace-shared-references';

test('shared links admit web URLs and www names without credentials, hidden direction changes or scripts', () => {
  const text = '(HTTPS://Example.test/book_(one)). www.example.test, <http://example.test:8080/next?a=1&b=2> ' +
    'https://www.example.test/ javascript:alert(1) data:text/html,example https://admin:pass@example.test ' +
    'https:///missing-host.test https://exam\u202Eple.test http://bad\\path.test www. www..example.test';
  expect(sharedReferences({ ...workspaceMessage(10), text }, 'links').map(row => row.href)).toEqual([
    'https://example.test/book_(one)', 'https://www.example.test/', 'http://example.test:8080/next?a=1&b=2',
  ]);
});

test('mailboxes are distinct from selected names, other links, mail headers and ordinary @mentions', () => {
  const mention = '@Alex synthetic@example.test';
  const text = mention + ' @Alex @example.test <Test+ok@Example.test>, mailto:Test+ok@example.test ' +
    'https://example.test/mail?id=abc@example.test Test%0a@example.test mailto:abc@example.test?cc=bad@example.test';
  const mentions = [{ userId: 'alex', start: 0, length: mention.length }];
  const emails = sharedReferences({ ...workspaceMessage(10), text, mentions }, 'emails');
  expect(emails.map(item => [item.label, item.href])).toEqual([['Test+ok@Example.test', 'mailto:Test%2Bok@example.test']]);
});

type Page = MessagingPage<DurableMessage>;
const grant = { revision: 1, from: 1, visibility: 'conversation' } as const;
function page(items: DurableMessage[], more = false): Page {
  return { items, hasMore: more, nextCursor: more ? String(items.at(-1)!.sequence) : null, history: grant };
}

async function fixture() {
  const f = workspaceFixture(90);
  const io = {
    async get(id: string): Promise<MessagingAttachment> {
      return { id, messageId: 'one-4', conversationId: 'one', visibility: 'conversation', state: 'ready',
        fileName: id + '.txt', sizeBytes: 1, mimeType: 'text/plain', createdAt: 1, expiresAt: 2, checksum: 'a'.repeat(64) };
    },
    download: async () => new Blob(['a']),
  };
  let listener!: (value: Page) => void, query!: MessageHistoryQuery, stops = 0;
  const controller = new MessagingWorkspaceController({
    ...f.source,
    capabilities: async () => ({ ...await f.source.capabilities(), sharedItems: true }),
    attachments: { ...f.source.attachments, get: async (_, id) => io.get(id), download: () => io.download() },
    watchMessages(id, next, options) {
      if (!options?.query?.shared) return f.source.watchMessages(id, next, options);
      listener = next; query = options.query;
      return () => { stops++; };
    },
  }, 'me', { isCurrent: f.current });
  await controller.start();
  await controller.select('one');
  const scope = sharedScope(controller, controller.getSnapshot())!;
  function watch(request: SharedRequest) {
    let value: SharedPage | null | undefined;
    let resolve!: (value: SharedPage | null) => void;
    const first = new Promise<SharedPage | null>(done => { resolve = done; });
    const close = watchSharedPage(controller, scope, request, response => {
      value = response;
      if (response !== undefined) resolve(response);
    });
    return { close, query, first, send: listener, value: () => value };
  }
  return { controller, f, io, watch, stops: () => stops };
}

test('candidate pages retain both directions across false positives without touching the transcript or receipts', async () => {
  const { controller, f, watch, stops } = await fixture();
  try {
    const transcript = controller.getSnapshot().messages;
    const range = watch({ shared: 'emails', cursor: { from: 1, before: 18 } });
    expect(range.query).toEqual({ shared: 'emails', before: 18, limit: 12 });
    range.send(page([17, 12].map(i => ({ ...workspaceMessage(i), text: '@friend' })), true));
    const result = (await range.first)!;
    expect(result.references).toEqual([]);
    expect(result.newer).toEqual({ from: 1, after: 17 });
    expect(result.older).toEqual({ from: 1, before: 12 });
    range.close();
    expect(result.current()).toBe(false);
    const next = watch({ shared: 'emails', cursor: result.newer });
    expect(next.query).toEqual({ shared: 'emails', after: 17, limit: 12 });
    next.send(page([18, 20].map(i => ({ ...workspaceMessage(i), text: 'test' + i + '@example.test' }))));
    const back = (await next.first)!;
    expect(back.references.map(item => item.label)).toEqual(['test20@example.test', 'test18@example.test']);
    expect(back.newer).toBeUndefined();
    expect(back.older).toEqual({ from: 1, before: 18 });
    next.close();
    expect(stops()).toBe(2);
    expect(controller.getSnapshot().messages).toBe(transcript);
    expect(f.reads).toEqual([]);
  } finally { controller.dispose(); }
});

test('legacy servers, portal members, private notes, denied history and mismatched grants fail closed', async () => {
  const { controller, watch } = await fixture();
  try {
    const state = controller.getSnapshot(), capabilities = state.capabilities!;
    expect(sharedScope(controller, { ...state, capabilities: { ...capabilities, sharedItems: undefined } })).toBeUndefined();
    expect(sharedScope(controller, { ...state, capabilities: { ...capabilities, portal: true } })).toBeUndefined();
    const row = { ...workspaceMessage(5), text: 'www.example.test' }, valid = page([row]);
    const invalid: Page[] = [
      { ...valid, history: undefined }, { ...valid, history: { ...grant, revision: 2 } },
      { ...valid, history: { ...grant, visibility: 'staff' } }, { ...valid, history: { ...grant, from: 3 } },
      page([{ ...row, deleted: true }]), page([{ ...row, visibility: 'staff' }]), page([{ ...row, conversationId: 'two' }]),
      page([{ ...row, sequence: 6 }]), page([row, row]),
    ];
    for (const value of invalid) {
      const range = watch({ shared: 'links', cursor: { before: 6, from: 1 } });
      range.send(valid);
      const prior = (await range.first)!;
      range.send(value);
      expect(range.value()).toBeNull();
      expect(prior.current()).toBe(false);
      range.send(valid);
      expect(range.value()).toBeNull();
      range.close();
    }
  } finally { controller.dispose(); }
});

test('metadata concurrency is bounded, duplicates do not refetch, and a live removal aborts late byte reads', async () => {
  const { controller, watch, io } = await fixture();
  try {
    const get = io.get;
    let active = 0, peak = 0, requests = 0, downloads = 0;
    io.get = async id => {
      requests++; peak = Math.max(peak, ++active);
      try { return await get(id); } finally { active--; }
    };
    let finish!: (blob: Blob) => void;
    io.download = () => { downloads++; return new Promise(resolve => { finish = resolve; }); };
    const range = watch({ shared: 'attachments' });
    const attachmentIds = Array.from({ length: 10 }, (_, i) => 'file-' + i);
    const shared = page([{ ...workspaceMessage(4), attachmentIds }]);
    range.send(shared);
    const results = (await range.first)!;
    expect(results.files.map(entry => entry.file.id)).toEqual(attachmentIds);
    range.send(shared);
    expect(range.value()).toBe(results);
    expect(peak).toBe(4);
    expect(requests).toBe(10);
    expect(downloads).toBe(0);
    const read = results.files[0]!.read;
    const pending = read(new AbortController().signal);
    range.send(page([]));
    finish(new Blob(['a']));
    await expect(pending).rejects.toThrow();
    await expect(read(new AbortController().signal)).rejects.toThrow();
    expect(downloads).toBe(1);
    range.close();
  } finally { controller.dispose(); }
});

test.each(['foreign', 'leave', 'switch', 'cancel'])('late metadata after %s cannot be published', async reason => {
  const { controller, watch, io, f } = await fixture();
  try {
    const record = await io.get('file');
    let finish!: (info: MessagingAttachment) => void;
    io.get = () => new Promise(resolve => { finish = resolve; });
    const range = watch({ shared: 'attachments' });
    range.send(page([{ ...workspaceMessage(4), attachmentIds: ['file'] }]));
    if (reason === 'leave') f.retire();
    if (reason === 'switch') await controller.select('two');
    if (reason === 'cancel') range.close();
    finish(reason === 'foreign' ? { ...record, messageId: 'other' } : record);
    if (reason === 'cancel') {
      await Bun.sleep(0);
      expect(range.value()).toBeUndefined();
    } else expect(await range.first).toBeNull();
    range.close();
  } finally { controller.dispose(); }
});
