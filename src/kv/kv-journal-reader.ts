/** Byte-preserving JSONL framing for large, populated journals. */
import { KvError } from './kv-errors';

interface JournalFrame {
  line: number;
  offset: number;
  complete: boolean;
  bytes: Uint8Array;
}

/** @internal Exclusive recovery consumes a tail proof after reading a diagnostic result. */
export const KV_RECOVERY_SCAN = Symbol('kv.recoveryScan');

/**
 * Keep only the current line across chunks. Decode after framing so invalid
 * UTF-8 cannot change a repair offset or swallow the next valid record.
 */
export async function* readJournalFrames(filePath: string): AsyncGenerator<JournalFrame> {
  const reader = Bun.file(filePath).stream().getReader();
  let done = false;
  let line = 1;
  let offset = 0;
  let pieces: Uint8Array[] = [];
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        done = true;
        break;
      }
      const chunk = result.value;
      let start = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
        const last = chunk.subarray(start, end);
        const bytes = pieces.length ? Buffer.concat([...pieces, last]) : last;
        pieces = [];
        yield { line, offset, bytes, complete: true };
        offset += bytes.byteLength + 1;
        line += 1;
        start = end + 1;
      }
      if (start < chunk.byteLength) pieces.push(chunk.subarray(start));
    }
    if (pieces.length) yield { line, offset, bytes: Buffer.concat(pieces), complete: false };
  } finally {
    if (!done) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** A replacement character in a previously valid JSON string would silently change live values. */
export function decodeJournalLine(bytes: Uint8Array, line: number): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new KvError('KV_JOURNAL_CORRUPT', 'KV journal record has invalid UTF-8.', { line });
  }
}
