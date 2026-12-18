/** Local-only protocol tests for private, immutable S3 and R2 generations. */
import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { createCloudTransport, type CloudBucketConfig } from './cloud-transport';
import { signCloudRequest } from './cloud-transport-signing';
import { createCloudFixture } from './cloud-transport.test-fixture';

const base = { bucket: 'test-bucket', accessKeyId: 'test-key', secretAccessKey: 'synthetic-secret' };
const r2: CloudBucketConfig = { ...base, type: 'r2', accountId: 'b'.repeat(32) };
const s3: CloudBucketConfig = {
  ...base, type: 's3', region: 'eu-west-2', expectedBucketOwner: '123456789012', sessionToken: 'test-session',
};

test('pins provider endpoints, signs exact bytes and scopes temporary credentials to one connection', async () => {
  const request = {
    method: 'PUT' as const, key: 'folder/literal%2F +/例', query: { uploadId: '+/=id' },
    body: new Uint8Array([1, 2]), headers: { 'if-none-match': '*' },
  };
  const [aws, cloudflare] = await Promise.all([signCloudRequest(s3, request), signCloudRequest(r2, request)]);
  expect(aws.url.href).toBe('https://test-bucket.s3.eu-west-2.amazonaws.com/folder/literal%252F%20%2B/%E4%BE%8B?uploadId=%2B%2F%3Did');
  expect(cloudflare.url.host).toBe(r2.accountId + '.r2.cloudflarestorage.com');
  expect(cloudflare.url.pathname).toStartWith('/test-bucket/folder/');
  expect(aws.headers.get('authorization')).toContain('/eu-west-2/s3/aws4_request');
  expect(aws.headers.get('authorization')).toContain('x-amz-security-token');
  expect(aws.headers.get('x-amz-security-token')).toBe(s3.sessionToken!);
  expect(aws.headers.get('x-amz-expected-bucket-owner')).toBe(s3.expectedBucketOwner!);
  expect(aws.headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update(request.body).digest('hex'));
  expect(cloudflare.headers.get('authorization')).toContain('/auto/s3/aws4_request');
  expect(cloudflare.headers.get('x-amz-security-token')).toBeNull();
  expect(cloudflare.headers.get('x-amz-expected-bucket-owner')).toBeNull();
});

test('validates config without I/O or credential disclosures', () => {
  for (const config of [
    { ...r2, accountId: 'elsewhere.example' }, { ...s3, region: 'us-east-1/../' },
    { ...r2, bucket: '../private' }, { ...s3, secretAccessKey: '' },
    { ...s3, sessionToken: 'one\r\nmalformed' }, { ...s3, expectedBucketOwner: 'wrong' },
    { ...r2, endpoint: 'http://127.0.0.1:1234@elsewhere.invalid' }, { ...s3, endpoint: 'https://other.example' },
  ]) expect(() => createCloudTransport(config)).toThrow('Invalid cloud bucket configuration.');
});

for (const type of ['r2', 's3'] as const) describe(type, () => {
  test('writes exact bytes once, reads inclusive ranges, retires the precise generation', async () => {
    const fixture = createCloudFixture();
    try {
      const transport = createCloudTransport(fixture.config(type));
      const key = 'one/file%2F +.bin';
      const mime: (string | null)[] = [];
      fixture.intercept = req => { if (req.method === 'PUT') mime.push(req.headers.get('content-type')); return undefined; };
      const { versionId } = await transport.write(key, new Blob(['abcdef']).stream(), 6, undefined, 'image/png');
      expect(mime).toEqual(['image/png']);
      expect(!!versionId).toBe(type === 's3');
      await expect(transport.write(key, new Blob(['other']).stream(), 5)).rejects.toThrow();
      expect(await new Response(await transport.read(key, undefined, undefined, versionId)).text()).toBe('abcdef');
      expect(await new Response(await transport.read(key, { start: 1, end: 3 }, undefined, versionId)).text()).toBe('bcd');
      expect(fixture.requests.at(-1)?.range).toBe('bytes=1-3');
      if (versionId) await expect(transport.read(key, undefined, undefined, 'wrong')).rejects.toThrow();
      await transport.remove(key, versionId);
      expect(fixture.requests.at(-1)?.versionId).toBe(versionId ?? null);
      expect(fixture.objects.size).toBe(0);
    } finally { fixture.stop(); }
  });

  test('handles empty files and resolves a lost S3 version before deleting', async () => {
    const fixture = createCloudFixture();
    try {
      const transport = createCloudTransport(fixture.config(type));
      const { versionId } = await transport.write('empty', new Blob().stream(), 0);
      expect((await new Response(await transport.read('empty')).arrayBuffer()).byteLength).toBe(0);
      await transport.remove('empty');
      if (type === 's3') expect(fixture.requests.at(-2)?.method).toBe('HEAD');
      expect(fixture.requests.at(-1)?.versionId).toBe(versionId ?? null);
      expect(fixture.objects.size).toBe(0);
      await transport.remove('empty');
    } finally { fixture.stop(); }
  });

  test('multipart uses fixed-size parts and journals the handle before sending bytes', async () => {
    const fixture = createCloudFixture();
    try {
      const transport = createCloudTransport(fixture.config(type));
      const bytes = new Uint8Array(8 * 1024 * 1024 + 2);
      bytes[0] = 27;
      bytes[bytes.length - 1] = 17;
      const marked: string[] = [];
      const { versionId } = await transport.write('large', new Blob([bytes]).stream(), bytes.length,
        undefined, undefined, uploadId => {
          marked.push(uploadId);
          expect(fixture.multipart.get(uploadId)?.length).toBe(0);
        });
      expect(marked).toHaveLength(1);
      expect(fixture.requests.map(r => r.method)).toEqual(['POST', 'PUT', 'PUT', 'POST']);
      const restored = await transport.read('large', undefined, undefined, versionId);
      const hash = (source: Uint8Array) => createHash('sha256').update(source).digest('hex');
      expect(hash(new Uint8Array(await new Response(restored).arrayBuffer()))).toBe(hash(bytes));
      expect(fixture.multipart.size).toBe(0);
      await transport.remove('large', versionId);
    } finally { fixture.stop(); }
  });
});

test('input size, unsafe key and range checks reject before sending object data', async () => {
  const fixture = createCloudFixture();
  try {
    const transport = createCloudTransport(fixture.config());
    for (const size of [-1, 0, 1, 4, Number.MAX_SAFE_INTEGER]) {
      await expect(transport.write('bad', new Blob(['abc']).stream(), size)).rejects.toThrow();
    }
    await expect(transport.read('x/../y')).rejects.toThrow();
    await expect(transport.read('k', { start: 4, end: 3 })).rejects.toThrow();
    expect(fixture.requests.length).toBe(0);
  } finally { fixture.stop(); }
});

test('rejects ignored or mismatched ranges, redirect responses and raw provider errors', async () => {
  const fixture = createCloudFixture();
  try {
    const transport = createCloudTransport(fixture.config());
    for (const response of [
      new Response('secret'),
      new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-0/4' } }),
      new Response('secret', { status: 403 }),
      Response.redirect(fixture.config().endpoint + '/escape/redirect', 307),
    ]) {
      fixture.intercept = () => response;
      await expect(transport.read('safe', { start: 1, end: 1 })).rejects.toThrow('Cloud storage request failed.');
    }
    expect(fixture.requests.map(r => r.key)).toEqual(['safe', 'safe', 'safe', 'safe']);
  } finally { fixture.stop(); }
});

test('cancels an idle input and a stalled origin read without exposing the abort reason', async () => {
  const fixture = createCloudFixture();
  try {
    const transport = createCloudTransport(fixture.config());
    let cancelled = false;
    const controller = new AbortController();
    const input = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const result = transport.write('cancel', input, 2, controller.signal);
    controller.abort(new Error('sensitive'));
    await expect(result).rejects.toThrow('Cloud storage request failed.');
    expect(cancelled).toBe(true);
    fixture.intercept = async request => {
      await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true }));
      return new Response();
    };
    await expect(transport.read('slow', undefined, AbortSignal.timeout(50))).rejects.toThrow('Cloud storage request failed.');
  } finally { fixture.stop(); }
});

test('rejects embedded HTTP 200 completion errors and aborts the retained upload ID', async () => {
  const fixture = createCloudFixture();
  try {
    const transport = createCloudTransport(fixture.config('s3'));
    fixture.intercept = req => req.method === 'POST' && new URL(req.url).searchParams.has('uploadId')
      ? new Response(' <?xml version="1.0"?><Error>secret</Error>') : undefined;
    const size = 8 * 1024 * 1024 + 1;
    let uploadId = '';
    await expect(transport.write('partial', new Blob([new Uint8Array(size)]).stream(), size, undefined, undefined,
      id => { uploadId = id; })).rejects.toThrow('Cloud write requires reconciliation.');
    expect(fixture.requests.at(-1)?.method).toBe('DELETE');
    expect(fixture.objects.size).toBe(0);
    expect(fixture.multipart.size).toBe(0);
    await transport.abortMultipart('partial', uploadId);
  } finally { fixture.stop(); }
});
