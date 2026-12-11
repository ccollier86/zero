/** Synthetic transport only; the managed staff browser test also exercises the HTTP/1 connection budget. */
import { expect, test } from 'bun:test';
import type { CalendarWatchUpdate } from '../../calendar/contracts';
import type { FetchInit } from './sdk';
import { createCalendarClient } from './calendar-client';

async function until(ready: () => boolean) {
  for (let i = 0; i < 100 && !ready(); i++) await new Promise<void>(resolve => setTimeout(resolve, 1));
  expect(ready()).toBe(true);
}

const discovery = { timeZone: 'UTC', createOwn: true, manage: true, participants: false,
  limits: { maxRangeDays: 31, maxPageSize: 25, maxResources: 8, maxParticipants: 20 } };
const page = { items: [], truncated: false, nextAfter: null };

test('one capability stream drives fresh independent reads, coalesces stale results and retires late work', async () => {
  const reads: { path: string; signal: AbortSignal; resolve(value: unknown): void }[] = [];
  let controller!: ReadableStreamDefaultController<Uint8Array>, cancelled = 0, opens = 0, pulses = 0;
  const updates: (CalendarWatchUpdate | undefined)[] = [];
  const client = createCalendarClient(<T>(path: string, init?: FetchInit) => new Promise<T>(resolve =>
    reads.push({ path, signal: init!.signal!, resolve: value => resolve(value as T) })), async path => {
    expect(path).toBe('/api/calendar/capabilities/live'); opens++;
    return new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel() { cancelled++; } }),
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const pulse = (invalidated: boolean) => controller.enqueue(new TextEncoder().encode(
    'data: ' + JSON.stringify({ version: 1, value: discovery, invalidated }) + '\n\n'));
  try {
    const stop = client.capabilities.watch(() => { pulses++; });
    client.resources.watch({ regions: ['East'] }, (_value, update) => updates.push(update));
    expect(reads).toHaveLength(0); pulse(false);
    await until(() => reads.length === 1);
    expect(reads[0]!.path).toBe('/api/calendar/resources?regions=East');
    pulse(true); pulse(true); await until(() => pulses === 3);
    reads[0]!.resolve(page); await until(() => reads.length === 2);
    expect(updates).toHaveLength(0);
    reads[1]!.resolve(page); await until(() => updates.length === 1);
    expect(updates).toEqual([{ invalidated: true }]);
    stop(); pulse(true); await until(() => reads.length === 3);
    client.clear(); expect(reads[2]!.signal.aborted).toBe(true); reads[2]!.resolve(page);
    await until(() => cancelled === 1);
    expect(updates).toHaveLength(1); expect(opens).toBe(1);
  } finally { client.clear(); }
});

test('a dependent read denial withdraws only that query; capability withdrawal stops all remaining reads', async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>, locations = 0, denied = 0, retired = 0;
  const client = createCalendarClient(async <T>(path: string) => {
    if (path.endsWith('/resources')) throw new Error('denied');
    return page as T;
  }, async () => new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }),
    { headers: { 'Content-Type': 'text/event-stream' } }));
  const emit = (frame: object) => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ version: 1, ...frame }) + '\n\n'));
  try {
    client.capabilities.watch(() => {}, { onError: () => retired++ });
    client.resources.watch({}, () => { throw new Error('Forbidden'); }, { onError: () => denied++ });
    client.locations.watch({}, () => { locations++; }, { onError: () => retired++ });
    emit({ value: discovery }); await until(() => denied === 1 && locations === 1);
    emit({ value: discovery, invalidated: true }); await until(() => locations === 2);
    expect(denied).toBe(1);
    emit({ error: true }); await until(() => retired === 2);
  } finally { client.clear(); }
});
