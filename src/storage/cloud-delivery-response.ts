/** Bound the delivery control plane. Never buffer object bytes or expose upstream error bodies. */

/** Read only a small success envelope. Discard error responses and cancel oversized reads. */
export async function deliveryEnvelope(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('[storage] Empty response.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  try {
    if (!response.ok) throw new Error('[storage] Unavailable response.');
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      limit -= value.byteLength;
      if (limit < 0) throw new Error('[storage] Response exceeded limit.');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
