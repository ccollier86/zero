/**
 * Optional Cloudflare module Worker for one private R2 binding. Install on a
 * dedicated hostname with no public bucket endpoints or upstream response cache.
 * Bind ZERO_ORIGIN, the secret ZERO_EDGE_SECRET and R2. CACHE_SMALL_OBJECTS
 * optionally caches complete immutable bodies inside the authorization checks.
 */

import { deliveryEnvelope } from './cloud-delivery-response';
import { parseStorageHttpByteRange } from './storage-http-range';

interface EdgeObject {
  readonly key: string;
  readonly size: number;
  readonly sha256: string;
  readonly contentType: string;
}

interface R2Metadata {
  key: string;
  size: number;
  range?: { offset?: number; length?: number };
}

export interface CloudDeliveryWorkerEnv {
  readonly ZERO_ORIGIN: string;
  readonly ZERO_EDGE_SECRET: string;
  readonly CACHE_SMALL_OBJECTS?: 'true' | 'false';
  readonly R2: {
    head(key: string): Promise<R2Metadata | null>;
    get(key: string, options?: { range: { offset: number; length: number } }):
      Promise<(R2Metadata & { body: ReadableStream<Uint8Array> }) | null>;
  };
}

interface Execution {
  waitUntil(task: Promise<unknown>): void;
}

interface WorkerServices {
  send(request: Request): Promise<Response>;
  cache?: {
    match(request: Request): Promise<Response | undefined>;
    put(request: Request, response: Response): Promise<void>;
  };
}

const PRIVATE = {
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
};

/** Minimize observable data on both provider failures and access denials. */
function denial(status: number): Response {
  return new Response(null, { status, headers: PRIVATE });
}

/** Never forward a user credential, redirect to another host or cache the authorization response. */
async function authorize(request: Request, env: CloudDeliveryWorkerEnv, services: WorkerServices): Promise<EdgeObject | null> {
  const origin = new URL(env.ZERO_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== env.ZERO_ORIGIN
    || !/^[a-zA-Z0-9._~-]{32,512}$/u.test(env.ZERO_EDGE_SECRET)) throw new Error('Invalid service configuration.');
  const result = await services.send(new Request(origin.origin + '/storage/edge/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Zero-Edge-Secret': env.ZERO_EDGE_SECRET },
    redirect: 'error', cache: 'no-store',
    body: JSON.stringify({ url: request.url, method: request.method }),
    signal: AbortSignal.timeout(4000),
  }));
  if (result.status === 401 || result.status === 403 || result.status === 404) {
    void result.body?.cancel().catch(() => {});
    return null;
  }
  const info = JSON.parse(await deliveryEnvelope(result, 8192));
  if (result.status !== 200 || typeof info?.key !== 'string' || !info.key || info.key.length > 1024
    || typeof info.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(info.sha256)
    || !Number.isSafeInteger(info.size) || info.size < 0 || typeof info.contentType !== 'string'
    || info.contentType.length > 255 || !/^[\x20-\x7e]+$/u.test(info.contentType)) throw new Error('Invalid authority response.');
  return info;
}

/** Never use the incoming URL, grant or client-provided cache selectors as a storage key. */
async function cacheKey(request: Request, env: CloudDeliveryWorkerEnv, file: EdgeObject): Promise<Request> {
  const data = JSON.stringify(['zero.storage.cache.v1', env.ZERO_ORIGIN, env.ZERO_EDGE_SECRET,
    file.key, file.sha256, file.size]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return new Request(new URL('/.zero-cache/' + id, request.url));
}

/** Verify origin metadata against the current representation before releasing its stream. */
function checkMetadata(file: EdgeObject, item: R2Metadata | null): void {
  if (!item || item.key !== file.key || item.size !== file.size) throw new Error('Object unavailable.');
}

/** Recheck access after every origin or cache lookup and cancel held bytes on failure. */
async function handle(
  request: Request, env: CloudDeliveryWorkerEnv, ctx: Execution, services: WorkerServices,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return denial(405);
  if (request.url.length > 8192 || !request.url.startsWith('https://') || !request.url.includes('?ticket=')) return denial(403);
  const file = await authorize(request, env, services);
  if (!file) return denial(403);
  const etag = '"' + file.sha256 + '"';
  const rangeHeader = request.headers.get('range');
  const interval = rangeHeader === null ? null : parseStorageHttpByteRange(rangeHeader, file.size);
  if (rangeHeader !== null && !interval) {
    return new Response(null, { status: 416, headers: { ...PRIVATE, 'content-range': 'bytes */' + file.size } });
  }
  const validator = request.headers.get('if-range');
  const range = validator === null || validator === etag ? interval : null;
  const length = range ? range.end - range.start + 1 : file.size;
  const matches = request.headers.get('if-none-match')?.split(',').some(value =>
    value.trim() === '*' || value.trim().replace(/^W\//u, '') === etag);
  let body: ReadableStream<Uint8Array> | null = null;
  try {
    const noBody = matches || request.method === 'HEAD';
    const cache = !noBody && !range && file.size > 0 && file.size <= 8 * 1024 * 1024
      && env.CACHE_SMALL_OBJECTS === 'true'
      ? services.cache : undefined;
    const key = cache ? await cacheKey(request, env, file) : undefined;
    const hit = key ? await cache!.match(key).catch(() => undefined) : undefined;
    if (hit) {
      body = hit.body;
      if (hit.status !== 200 || hit.headers.get('content-length') !== String(length)
        || hit.headers.get('etag') !== etag || !body) throw new Error('Invalid cache entry.');
    } else if (noBody) {
      checkMetadata(file, await env.R2.head(file.key));
    } else {
      const item = await env.R2.get(file.key, range ? { range: { offset: range.start, length } } : undefined);
      body = item?.body ?? null;
      checkMetadata(file, item);
      if (!body || (range && (item?.range?.offset !== range.start || item.range.length !== length))) {
        throw new Error('Invalid origin response.');
      }
    }
    const current = await authorize(request, env, services);
    if (!current || current.key !== file.key || current.sha256 !== file.sha256 || current.size !== file.size
      || current.contentType !== file.contentType || request.signal.aborted) return denial(403);
    if (matches) return new Response(null, { status: 304, headers: { ...PRIVATE, etag } });
    const headers = new Headers({
      ...PRIVATE, etag, 'accept-ranges': 'bytes', 'content-length': String(length),
      'content-type': file.contentType, 'content-disposition': 'attachment',
    });
    if (range) headers.set('content-range', 'bytes ' + range.start + '-' + range.end + '/' + file.size);
    const response = new Response(body, { status: range ? 206 : 200, headers });
    if (!hit && cache && key && body) {
      const internal = new Response(response.clone().body, { headers: {
        'cache-control': 'public, max-age=300', 'content-length': String(length), etag,
      } });
      ctx.waitUntil(cache.put(key, internal).catch(() => {}));
    }
    body = null;
    return response;
  } finally {
    if (body && !body.locked) void body.cancel().catch(() => {});
  }
}

/** Suppress origin and authority errors, including on cache hits. */
export async function serveCloudDelivery(
  request: Request, env: CloudDeliveryWorkerEnv, ctx: Execution, services: WorkerServices,
): Promise<Response> {
  try {
    return await handle(request, env, ctx, services);
  } catch {
    return denial(503);
  }
}

export default {
  /** Cloudflare module entry point. */
  fetch(request: Request, env: CloudDeliveryWorkerEnv, ctx: Execution): Promise<Response> {
    return serveCloudDelivery(request, env, ctx, {
      send: input => fetch(input),
      cache: (globalThis.caches as CacheStorage & { default?: Cache })?.default,
    });
  },
};
