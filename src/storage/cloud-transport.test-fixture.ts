/** Disposable in-memory S3/R2 origin for local Storage integration and fault tests. */
import { createHash } from 'node:crypto';
import type { CloudBucketConfig } from './cloud-transport';

interface FixtureRequest {
  method: string;
  key: string;
  bucket: string;
  range: string | null;
  versionId: string | null;
}

export interface CloudFixture {
  config(type?: 's3' | 'r2', bucket?: string): CloudBucketConfig;
  readonly objects: Map<string, Uint8Array>;
  readonly requests: FixtureRequest[];
  readonly multipart: Map<string, Uint8Array[]>;
  intercept?: (request: Request) => Response | undefined | Promise<Response | undefined>;
  beforePartReply?: (part: number, request: Request) => Promise<void>;
  stop(): void;
}

/** Start an isolated loopback origin. Always call stop() in the owning test's finally block. */
export function createCloudFixture(): CloudFixture {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const versions = new Map<string, string>();
  const requests: FixtureRequest[] = [];
  const multipart = new Map<string, Uint8Array[]>();
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, maxRequestBodySize: 64 * 1024 * 1024,
    async fetch(request) {
      const url = new URL(request.url);
      const { method } = request;
      const [, bucket, ...parts] = url.pathname.split('/');
      const key = decodeURIComponent(parts.join('/'));
      const id = bucket + '/' + key;
      const range = request.headers.get('range');
      const versionId = url.searchParams.get('versionId');
      requests.push({ method, bucket, key, range, versionId });
      const injected = await fixture.intercept?.(request);
      if (injected) return injected;

      const signed = request.headers.get('authorization');
      const body = new Uint8Array(await request.arrayBuffer());
      if (!signed?.startsWith('AWS4-HMAC-SHA256 Credential=')
        || request.headers.get('x-amz-content-sha256') !== createHash('sha256').update(body).digest('hex')) {
        return new Response(null, { status: 403 });
      }
      const aws = !signed.includes('/auto/s3/');
      const headers = new Headers();
      const version = versions.get(id);
      if (versionId && versionId !== version) return new Response(null, { status: 404 });
      if (version) headers.set('x-amz-version-id', version);

      const upload = url.searchParams.get('uploadId');
      if (method === 'POST' && url.searchParams.has('uploads')) {
        const handle = 'test+/' + crypto.randomUUID() + '=';
        multipart.set(handle, []);
        return new Response('<InitiateMultipartUploadResult><UploadId>' + handle
          + '</UploadId></InitiateMultipartUploadResult>');
      }
      let bytes = body;
      if (upload) {
        const list = multipart.get(upload);
        if (!list) return new Response(null, { status: 404 });
        if (method === 'DELETE') {
          multipart.delete(upload);
          return new Response(null, { status: 204 });
        }
        if (method === 'PUT') {
          const part = Number(url.searchParams.get('partNumber'));
          if (!Number.isInteger(part) || part < 1 || part > 10_000 || list[part - 1]) return new Response(null, { status: 409 });
          list[part - 1] = body;
          await fixture.beforePartReply?.(part, request);
          return new Response(null, { headers: { etag: '"test-' + part + '"' } });
        }
        const ordered = Array.from(list, (bytes, index) => bytes
          ? `<Part><PartNumber>${index + 1}</PartNumber><ETag>"test-${index + 1}"</ETag></Part>` : 'missing');
        if (method !== 'POST' || !list.length || new TextDecoder().decode(body) !==
          '<CompleteMultipartUpload>' + ordered.join('') + '</CompleteMultipartUpload>') {
          return new Response(null, { status: 400 });
        }
        bytes = new Uint8Array(Buffer.concat(list));
        multipart.delete(upload);
      }

      if (method === 'PUT' || (method === 'POST' && upload)) {
        if (request.headers.get('if-none-match') !== '*' || objects.has(id)) return new Response(null, { status: 412 });
        objects.set(id, bytes);
        if (aws) {
          const next = 'version+/' + crypto.randomUUID() + '=';
          versions.set(id, next);
          headers.set('x-amz-version-id', next);
        }
        return new Response(upload ? '<CompleteMultipartUploadResult><ETag>"stored"</ETag></CompleteMultipartUploadResult>'
          : null, { headers });
      }
      if (method === 'DELETE') {
        if (version && !versionId) return new Response(null, { status: 400 });
        objects.delete(id);
        versions.delete(id);
        return new Response(null, { status: 204 });
      }
      const saved = objects.get(id);
      if (!saved) return new Response(null, { status: 404 });
      if (range) {
        const match = /^bytes=(\d+)-(\d+)$/u.exec(range);
        if (!match || +match[1] > +match[2] || +match[2] >= saved.length) return new Response(null, { status: 416 });
        headers.set('content-range', 'bytes ' + match[1] + '-' + match[2] + '/' + saved.length);
        return new Response(saved.slice(+match[1], +match[2] + 1), { status: 206, headers });
      }
      return new Response(saved, { headers });
    },
  });
  const fixture: CloudFixture = {
    objects, multipart, requests,
    config(type = 'r2', bucket = 'zero-test-bucket') {
      const root = { bucket, accessKeyId: 'test-only', secretAccessKey: 'synthetic-only', endpoint: server.url.origin };
      return type === 'r2'
        ? { ...root, type, accountId: 'a'.repeat(32) }
        : { ...root, type, region: 'us-east-1' };
    },
    stop() { void server.stop(true); },
  };
  return fixture;
}
