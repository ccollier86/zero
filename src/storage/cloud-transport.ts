/**
 * Server-only S3 and R2 transport for unique physical generations. Storage
 * owns authorization, the publication journal, integrity readback and retries.
 */
import { MAX_PART_BYTES, uploadCloudParts, type CloudMultipartBudget } from './cloud-multipart';
import { StorageDomainError } from './storage-domain-error';
import { signCloudRequest, validateCloudBucket, type CloudBucketConfig, type CloudRequest } from './cloud-transport-signing';

export { validateCloudBucket, type CloudBucketConfig };

export interface CloudTransport {
  write(
    key: string, data: ReadableStream<Uint8Array>, size: number, signal?: AbortSignal,
    contentType?: string, onMultipart?: (uploadId: string) => void, onPublish?: () => void,
  ): Promise<{ versionId?: string }>;
  read(
    key: string, range?: { start: number; end: number }, signal?: AbortSignal, versionId?: string, expectedSize?: number,
  ): Promise<ReadableStream<Uint8Array>>;
  remove(key: string, versionId?: string): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
}

const MIB = 1024 * 1024;
const MAX_PARTS = 10_000;
const EMPTY_PART = new Uint8Array(0);
const CREATE_ONLY = { 'if-none-match': '*' };

/** Never retain provider error text, signed requests, response URLs or stream causes. */
function unavailable(): StorageDomainError {
  return new StorageDomainError('STORAGE_PROVIDER_UNAVAILABLE', 'Cloud storage request failed.');
}

/** A rejected write may have reached the provider despite losing its response. */
function unknownWrite(): StorageDomainError {
  return new StorageDomainError('STORAGE_OPERATION_OUTCOME_UNKNOWN', 'Cloud write requires reconciliation.');
}

/** Preserve terminal errors from Storage while hiding arbitrary provider exceptions. */
function safe(cause: unknown): StorageDomainError {
  return cause instanceof StorageDomainError ? cause : unavailable();
}

/** Validate provider handles before round-tripping them as opaque parameters. */
function handle(id: string): string {
  if (!id || id.length > 2048 || !/^[!-~]+$/u.test(id)) throw unavailable();
  return id;
}

/** Discard HTTP response bodies on failure without consuming unbounded XML. */
function discard(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

/** Fetch once. Never forward signed headers through a redirect or decode stored bytes. */
async function send(config: CloudBucketConfig, request: CloudRequest, signal?: AbortSignal, beforeSend?: () => void): Promise<Response> {
  const { headers, url } = await signCloudRequest(config, request);
  const timeout = AbortSignal.timeout(request.method === 'GET' ? 300_000 : 90_000);
  signal?.throwIfAborted();
  beforeSend?.();
  return fetch(url, {
    method: request.method, headers, body: request.body, redirect: 'error', decompress: false,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

/** Check status before exposing a response. Only cleanup accepts absent objects. */
function expectStatus(response: Response, status: number): Response {
  if (response.status === status) return response;
  discard(response);
  throw unavailable();
}

/** Multipart completion can carry an XML error inside HTTP 200. Accept only the expected success envelope. */
async function envelope(response: Response, tag: 'InitiateMultipartUploadResult' | 'CompleteMultipartUploadResult'): Promise<string> {
  const reader = expectStatus(response, 200).body?.getReader();
  if (!reader) throw unavailable();
  const decoder = new TextDecoder();
  let xml = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (xml.length + value.length > 32 * 1024) throw unavailable();
      xml += decoder.decode(value, { stream: true });
    }
    xml = (xml + decoder.decode()).trim().replace(/^<\?xml[^>]*>\s*/u, '');
    if (!new RegExp('^<' + tag + '(?: [^>]*)?>').test(xml)
      || !xml.endsWith('</' + tag + '>') || xml.includes('<Error')) throw unavailable();
    return xml;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** Read one part at a time and refuse both short and overlong upload bodies. */
async function* chunks(source: ReadableStream<Uint8Array>, size: number, partBytes: number, signal: AbortSignal) {
  const reader = source.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let part = new Uint8Array(Math.min(size, partBytes));
  // The suspended generator must not retain a completed part while another
  // transfer owns the next reservation. The signed body has just one owner.
  const takePart = () => {
    const body = part;
    part = EMPTY_PART;
    return body;
  };
  let received = 0, used = 0;
  const mismatch = () => new StorageDomainError('STORAGE_INPUT_INVALID', 'Cloud upload size mismatch.');
  try {
    signal.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.length > size - received) throw mismatch();
      let offset = 0;
      while (offset < value.length) {
        const length = Math.min(part.length - used, value.length - offset);
        part.set(value.subarray(offset, offset + length), used);
        received += length;
        used += length;
        offset += length;
        if (used === part.length && received < size) {
          yield takePart();
          signal.throwIfAborted();
          part = new Uint8Array(Math.min(size - received, partBytes));
          used = 0;
        }
      }
    }
    if (received !== size) throw mismatch();
    yield takePart();
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    try { reader.releaseLock(); } catch { /* Native readers can release themselves at EOF. */ }
  }
}

/** Read only the exact bytes promised by an origin, propagating backpressure and cancellation. */
function download(response: Response, range?: { start: number; end: number }, expectedSize?: number): ReadableStream<Uint8Array> {
  const length = response.headers.get('content-length');
  let remaining = Number(length);
  const interval = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
  if (!length || !Number.isSafeInteger(remaining) || remaining < 0
    || (expectedSize !== undefined && (range ? Number(interval?.[3]) : remaining) !== expectedSize)
    || (!range && response.headers.has('content-range'))
    || (range && (!interval || +interval[1] !== range.start || +interval[2] !== range.end
      || +interval[3] <= range.end || remaining !== range.end - range.start + 1))) {
    discard(response);
    throw unavailable();
  }
  const reader = response.body?.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader?.read();
        if (!chunk || chunk.done) {
          if (remaining !== 0) throw unavailable();
          controller.close();
        } else {
          remaining -= chunk.value.length;
          if (remaining < 0) throw unavailable();
          controller.enqueue(chunk.value);
        }
      } catch {
        void reader?.cancel().catch(() => {});
        controller.error(unavailable());
      }
    },
    cancel() { return reader?.cancel().catch(() => {}); },
  });
}

/** Keep multipart data private until one conditional completion. Abort on any interrupted part. */
async function multipart(
  config: CloudBucketConfig, key: string, contentType: string,
  data: ReadableStream<Uint8Array>, size: number, partBytes: number,
  signal: AbortSignal, budget: CloudMultipartBudget | undefined,
  onMultipart: ((id: string) => void) | undefined, abort: CloudTransport['abortMultipart'], publish: () => void,
): Promise<Response> {
  const initiated = await send(config, {
    method: 'POST', key, query: { uploads: '' }, headers: { 'content-type': contentType },
  }, signal);
  const xml = await envelope(initiated, 'InitiateMultipartUploadResult');
  const uploadId = handle(/<UploadId>([^<]+)<\/UploadId>/u.exec(xml)?.[1] ?? '');
  try {
    onMultipart?.(uploadId);
    const completed = await uploadCloudParts(
      size, partBytes, signal, budget,
      active => chunks(data, size, partBytes, active),
      async (body, number, active) => {
        const partNumber = String(number);
        const response = expectStatus(await send(config, {
          method: 'PUT', key, query: { partNumber, uploadId }, body,
        }, active), 200);
        discard(response);
        const etag = response.headers.get('etag');
        if (!etag || !/^"[a-zA-Z0-9_./+=:-]{1,256}"$/u.test(etag)) throw unavailable();
        return '<Part><PartNumber>' + partNumber + '</PartNumber><ETag>' + etag + '</ETag></Part>';
      },
    );
    const response = await send(config, {
      method: 'POST', key, query: { uploadId }, headers: { ...CREATE_ONLY, 'content-type': 'application/xml' },
      body: '<CompleteMultipartUpload>' + completed.join('') + '</CompleteMultipartUpload>',
    }, signal, publish);
    await envelope(response, 'CompleteMultipartUploadResult');
    return response;
  } catch (error) {
    await abort(key, uploadId).catch(() => {});
    throw error;
  }
}

/** Capture an immutable server-only connection. No network or credential discovery occurs here. */
export function createCloudTransport(input: CloudBucketConfig, budget?: CloudMultipartBudget): CloudTransport {
  const config = Object.freeze({ ...input });
  validateCloudBucket(config);

  async function abortMultipart(key: string, uploadId: string): Promise<void> {
    try {
      const response = await send(config, { method: 'DELETE', key, query: { uploadId: handle(uploadId) } }, AbortSignal.timeout(10_000));
      if (response.status !== 404) expectStatus(response, 204);
      discard(response);
    } catch { throw unavailable(); }
  }

  return {
    abortMultipart,
    async write(key, data, size, signal, contentType = 'application/octet-stream', onMultipart, onPublish) {
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_PARTS * MAX_PART_BYTES
        || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/iu.test(contentType)) {
        throw new StorageDomainError('STORAGE_INPUT_INVALID', 'Invalid cloud upload declaration.');
      }
      const deadline = AbortSignal.timeout(30 * 60_000);
      const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const partBytes = Math.max(8, Math.ceil(size / MAX_PARTS / MIB)) * MIB;
      const parts = size <= partBytes ? chunks(data, size, partBytes, operation) : undefined;
      let sent = false;
      const publish = () => {
        onPublish?.();
        sent = true;
      };
      try {
        operation.throwIfAborted();
        let response: Response;
        if (!parts) {
          response = await multipart(config, key, contentType, data, size, partBytes,
            operation, budget, onMultipart, abortMultipart, publish);
        } else {
          const { value: body } = await parts.next();
          if (!body) throw unavailable();
          response = expectStatus(await send(config, {
            method: 'PUT', key, headers: { ...CREATE_ONLY, 'content-type': contentType }, body,
          }, operation, publish), 200);
          discard(response);
        }
        const versionId = response.headers.get('x-amz-version-id');
        return versionId ? { versionId: handle(versionId) } : {};
      } catch (cause) {
        // Initiation or admission can fail before the first stream pull.
        if (!data.locked) void data.cancel().catch(() => {});
        if (sent) throw unknownWrite();
        if (cause instanceof StorageDomainError && (cause.code === 'STORAGE_INPUT_INVALID'
          || cause.code === 'STORAGE_LIMIT_EXCEEDED')) {
          throw new StorageDomainError(cause.code, 'Cloud upload size or object declaration is invalid.');
        }
        throw unavailable();
      } finally {
        await parts?.return();
      }
    },

    async read(key, range, signal, versionId, expectedSize) {
      if (range && (!Number.isSafeInteger(range.start) || range.start < 0
        || !Number.isSafeInteger(range.end) || range.end < range.start)) {
        throw new StorageDomainError('STORAGE_RANGE_NOT_SATISFIABLE', 'Invalid byte range.');
      }
      try {
        const response = await send(config, {
          method: 'GET', key, query: versionId ? { versionId: handle(versionId) } : {},
          headers: range ? { range: 'bytes=' + range.start + '-' + range.end } : {},
        }, signal);
        if (versionId && response.headers.get('x-amz-version-id') !== versionId) {
          discard(response);
          throw unavailable();
        }
        return download(expectStatus(response, range ? 206 : 200), range, expectedSize);
      } catch (cause) { throw safe(cause); }
    },

    async remove(key, versionId) {
      try {
        // Unacknowledged writes can have a version. Resolve only this immutable,
        // never-reused key. A bare DELETE on versioned S3 leaves billable bytes.
        if (config.type === 's3' && !versionId) {
          const head = await send(config, { method: 'HEAD', key });
          if (head.status === 404) return;
          versionId = expectStatus(head, 200).headers.get('x-amz-version-id') ?? undefined;
        }
        const response = await send(config, {
          method: 'DELETE', key, query: versionId ? { versionId: handle(versionId) } : {},
        });
        expectStatus(response, 204);
        discard(response);
      } catch (cause) { throw safe(cause); }
    },
  };
}
