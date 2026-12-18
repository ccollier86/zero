/** Exercise the standalone Cloudflare Worker with a private, local R2 and authorization boundary. */

import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { issueWorkerUrl, verifyWorkerTicket } from './cloud-delivery';
import { serveCloudDelivery, type CloudDeliveryWorkerEnv } from './cloud-delivery-worker';

const config = { type: 'worker', secret: 'local-service-key-'.repeat(2), baseUrl: 'https://edge.test' } as const;
const data = 'abcdefghijkl';
const metadata = {
  key: 'opaque/sealed-generation', sha256: createHash('sha256').update(data).digest('hex'),
  contentType: 'text/plain', size: data.length,
};

/** Build a new service double per check. Each worker hop records the caller and origin scope. */
function fixture() {
  const trace: string[] = [];
  const authRequests: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];
  const cache = new Map<string, Response>();
  const jobs: Promise<unknown>[] = [];
  const controls = {
    permitted: true, failAuth: false, revokeDuringRead: false, changedDuringRead: false, corruptOrigin: false,
  };
  const env: CloudDeliveryWorkerEnv = {
    ZERO_ORIGIN: 'https://app.test', ZERO_EDGE_SECRET: config.secret, CACHE_SMALL_OBJECTS: 'true',
    R2: {
      async head(key) {
        trace.push('head');
        return { key, size: data.length };
      },
      async get(key, options) {
        const range = options?.range;
        trace.push(range ? 'get ' + range.offset + ':' + range.length : 'get');
        if (controls.revokeDuringRead) controls.permitted = false;
        const chunk = range ? data.slice(range.offset, range.offset + range.length) : data;
        const body = new ReadableStream<Uint8Array>({
          start(stream) { stream.enqueue(new TextEncoder().encode(chunk)); },
          pull(stream) { stream.close(); },
          cancel() { trace.push('cancel'); },
        });
        return { key, size: data.length, range: controls.corruptOrigin ? undefined : range, body };
      },
    },
  };
  const services = {
    async send(request: Request) {
      trace.push('check');
      const body = await request.json() as { url: string; method: string };
      authRequests.push({ url: request.url, method: request.method, headers: request.headers, body });
      if (controls.failAuth) throw new Error('synthetic authority outage');
      if (!controls.permitted || verifyWorkerTicket(config, body.url)?.proof !== 'permitted') {
        return new Response('private denial', { status: 403 });
      }
      return Response.json(controls.changedDuringRead && authRequests.length > 1
        ? { ...metadata, key: 'other/version' } : metadata);
    },
    cache: {
      async match(request: Request) {
        trace.push('cache');
        return cache.get(request.url)?.clone();
      },
      async put(request: Request, response: Response) {
        trace.push('store');
        cache.set(request.url, response);
      },
    },
  };
  const url = issueWorkerUrl(config, 'opaque/version', 'permitted', Date.now() + 30_000).url;
  async function read(headers: Record<string, string> = {}, method = 'GET', target = url) {
    const request = new Request(target, { method, headers });
    const response = await serveCloudDelivery(request, env, { waitUntil: task => jobs.push(task) }, services);
    await Promise.all(jobs);
    return response;
  }
  return { read, trace, authRequests, cache, controls, url };
}

test('Worker checks a minimal service request before origin and again before serving', async () => {
  const f = fixture();
  const result = await f.read({ authorization: 'Bearer synthetic-private', cookie: 'private=1' });
  expect(f.trace).toEqual(['check', 'cache', 'get', 'check', 'store']);
  expect(result.status).toBe(200);
  expect(result.headers.get('etag')).toBe('"' + metadata.sha256 + '"');
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(result.headers.get('content-disposition')).toBe('attachment');
  expect(await result.text()).toBe(data);
  for (const service of f.authRequests) {
    expect(service.method).toBe('POST');
    expect(service.url).toBe('https://app.test/storage/edge/authorize');
    expect(service.headers.get('x-zero-edge-secret')).toBe(config.secret);
    expect(service.headers.has('authorization')).toBe(false);
    expect(service.headers.has('cookie')).toBe(false);
    expect(service.body).toEqual({ url: f.url, method: 'GET' });
  }
  expect([...f.cache.keys()][0]).toMatch(/^https:\/\/edge\.test\/\.zero-cache\/[0-9a-f]{64}$/);
  expect(await [...f.cache.values()][0].text()).toBe(data);
});

test('warm cache hits are reauthorized and neither a denial nor an outage falls back to cached data', async () => {
  const f = fixture();
  await (await f.read()).text();
  f.trace.length = 0;
  expect(await (await f.read()).text()).toBe(data);
  expect(f.trace).toEqual(['check', 'cache', 'check']);
  f.trace.length = 0;
  f.controls.permitted = false;
  const result = await f.read({ 'if-none-match': '*' });
  expect(result.status).toBe(403);
  expect(result.headers.has('etag')).toBe(false);
  expect(result.body).toBeNull();
  f.controls.failAuth = true;
  expect((await f.read()).status).toBe(503);
  expect(f.trace).toEqual(['check', 'check']);
});

test('loss of authority or version change during a read cancels body and prevents cache insertion', async () => {
  for (const control of ['revokeDuringRead', 'changedDuringRead'] as const) {
    const f = fixture();
    f.controls[control] = true;
    const result = await f.read();
    expect(result.status).toBe(403);
    expect(result.body).toBeNull();
    expect(f.trace).toEqual(['check', 'cache', 'get', 'check', 'cancel']);
    expect(f.cache.size).toBe(0);
  }
});

test('single closed and open ranges use true bounded origin reads, never full cache writes', async () => {
  const f = fixture();
  const range = await f.read({ range: 'bytes=2-4' });
  expect(range.status).toBe(206);
  expect(range.headers.get('content-length')).toBe('3');
  expect(range.headers.get('content-range')).toBe('bytes 2-4/12');
  expect(await range.text()).toBe('cde');
  expect(await (await f.read({ range: 'bytes=10-' })).text()).toBe('kl');
  expect(f.trace).toEqual(['check', 'get 2:3', 'check', 'check', 'get 10:2', 'check']);
  f.controls.corruptOrigin = true;
  expect((await f.read({ range: 'bytes=5-6' })).status).toBe(503);
  expect(f.cache.size).toBe(0);
});

test('a malformed, multiple, reversed or unsatisfied range cannot trigger a full object read', async () => {
  const f = fixture();
  for (const range of ['bytes=3-4,6-7', 'bytes=-3', 'bytes=9-5', 'bogus', 'bytes=12-', 'bytes=0-20']) {
    const result = await f.read({ range });
    expect(result.status).toBe(416);
    expect(result.headers.get('content-range')).toBe('bytes */12');
  }
  expect(f.trace.every(hop => hop === 'check')).toBe(true);
});

test('HEAD and 304 observe fresh authority without fetching body bytes', async () => {
  const f = fixture();
  const head = await f.read({}, 'HEAD');
  expect(head.status).toBe(200);
  expect(head.headers.get('content-length')).toBe('12');
  expect(head.body).toBeNull();
  const cached = await f.read({ 'if-none-match': 'W/"' + metadata.sha256 + '"' });
  expect(cached.status).toBe(304);
  expect(cached.body).toBeNull();
  expect(f.trace).toEqual(['check', 'head', 'check', 'check', 'head', 'check']);
  expect((await f.read({}, 'DELETE')).status).toBe(405);
  expect((await f.read({}, 'GET', f.url.replace('version', 'other'))).status).toBe(403);
});
