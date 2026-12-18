/** Fixed-origin social sign-in transport. Never attach app cookies or follow upstream redirects. */
export type SocialTransport = (request: Request) => Promise<Response>;

const MAX_BODY = 64 * 1024;
const TIMEOUT_MS = 5_000;

/** Use the same size limit after decompression and when Content-Length is absent. */
export async function providerJson(
  send: SocialTransport,
  url: string,
  init: RequestInit,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const response = await send(new Request(url, {
    ...init, signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
  }));
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  try {
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
    if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > MAX_BODY
      || !(mime === 'application/json' || mime === 'application/jwk-set+json')) throw new Error();
    const buffer = new Uint8Array(MAX_BODY);
    let offset = 0;
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_BODY - offset) throw new Error();
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    signal.throwIfAborted();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)));
  } finally {
    void reader.cancel().catch(() => {});
  }
}
