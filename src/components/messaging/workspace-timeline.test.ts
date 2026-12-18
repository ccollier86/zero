/** Synthetic timeline checks for hydration, visible grouping, local calendar boundaries and sent details. */
import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DurableMessage } from '../../messaging/contracts';
import { createWorkspaceTimeline, messagePreview, useWorkspaceTimeline } from './workspace-timeline';
import { workspaceMessage } from './workspace.test-fixtures';

const zone = 'America/New_York';

test('inbox summaries distinguish private attachments, removed messages and empty conversations', () => {
  const note = { ...workspaceMessage(1), text: '', attachmentIds: ['private-file'] };
  expect(messagePreview(null)).toBe('No messages yet');
  expect(messagePreview(note)).toBe('Attachment');
  expect(messagePreview({ ...note, text: '  ', attachmentIds: ['a', 'b'] })).toBe('2 attachments');
  expect(messagePreview({ ...note, text: 'Caption' })).toBe('Caption');
  expect(messagePreview({ ...note, text: 'Caption', deleted: true })).toBe('Message removed');
});

/** Build a message at a precise instant without changing the process clock or time zone. */
function row(sequence: number, iso: string, change: Partial<DurableMessage> = {}): DurableMessage {
  return { ...workspaceMessage(sequence), createdAt: Date.parse(iso), ...change };
}

test('the hook server-renders deterministic UTC dividers and details before hydration', () => {
  const messages = [row(1, '2026-12-17T23:59:10Z'), row(2, '2026-12-18T00:01:15Z')];
  /** Render the real hook in a server component tree without a browser clock. */
  function Probe() {
    return useWorkspaceTimeline(messages, []).entries.map(entry => [entry.day, entry.time, entry.sent].join('|')).join('/');
  }
  expect(renderToStaticMarkup(createElement(Probe))).toBe(
    '2026-12-17|23:59 UTC|2026-12-17 23:59:10 UTC/2026-12-18|00:01 UTC|2026-12-18 00:01:15 UTC',
  );
});

test('local midnight splits runs, while UTC midnight inside a local day does not', () => {
  const timeline = createWorkspaceTimeline(new Date('2026-12-18T06:00:00Z'), 'en-US', zone);
  expect(timeline.dayLabel(Date.parse('2026-12-18T04:59:59Z'), true)).toBe('Yesterday');
  expect(timeline.dayLabel(Date.parse('2026-12-18T05:01:00Z'), true)).toMatch(/^12:01\sAM$/);
  const projected = timeline.project([
    row(1, '2026-12-17T23:59:59Z'), row(2, '2026-12-18T00:00:01Z'),
    row(3, '2026-12-18T04:59:59Z'), row(4, '2026-12-18T05:00:00Z'),
  ]);
  expect(projected.map(entry => entry.day)).toEqual(['Yesterday', undefined, undefined, 'Today']);
  expect(projected.map(entry => entry.continuation)).toEqual([false, true, false, false]);
});

test.each([
  ['spring forward', '2026-03-09T04:30:00Z', '2026-03-08T06:59:00Z', '2026-03-08T07:00:00Z', 'Yesterday'],
  ['fall back', '2026-11-02T04:30:00Z', '2026-11-01T05:59:00Z', '2026-11-01T06:00:00Z', 'Today'],
] as const)('%s uses civil days for labels and elapsed time for grouping', (_, now, before, after, day) => {
  const timeline = createWorkspaceTimeline(new Date(now), 'en-US', zone);
  const result = timeline.project([row(1, before), row(2, after)]);
  expect(result.map(entry => entry.day)).toEqual([day, undefined]);
  expect(result[1]?.continuation).toBe(true);
  const full = new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'full', timeStyle: 'long' });
  expect(result[0]?.sent).toBe(full.format(Date.parse(before)));
  expect(result[1]?.sent).toBe(full.format(Date.parse(after)));
});

test('older dates and short times follow the selected locale, even across the year boundary', () => {
  const timeline = createWorkspaceTimeline(new Date('2027-01-01T03:00:00Z'), 'de-DE', 'Europe/Berlin');
  const message = row(1, '2026-12-25T16:42:11Z');
  const result = timeline.project([message, row(2, '2026-12-31T16:42:11Z')]);
  expect(result[0]?.day).toBe(new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin', dateStyle: 'medium',
  }).format(message.createdAt));
  expect(result[0]?.time).toBe('17:42');
  expect(result[1]?.day).toBe('Yesterday');
  expect(result[0]?.day).toBe(timeline.dayLabel(message.createdAt));
});

test('the five-minute limit is inclusive and a prepended message changes only adjacency', () => {
  const timeline = createWorkspaceTimeline();
  const first = row(1, '2026-05-01T09:00:00Z');
  const second = row(2, '2026-05-01T09:05:00Z');
  const last = row(3, '2026-05-01T09:10:00.001Z');
  expect(timeline.project([])).toEqual([]);
  expect(timeline.project([second, last])[0]).toMatchObject({ continuation: false, day: '2026-05-01' });
  const result = timeline.project([first, second, last]);
  expect(result.map(entry => entry.continuation)).toEqual([false, true, false]);
  expect(result[1]?.day).toBeUndefined();
});

test('a long burst repeats the sender without inserting another day marker', () => {
  const timeline = createWorkspaceTimeline();
  const entries = timeline.project(Array.from({ length: 6 }, (_, i) => row(i + 1, '2026-05-01T09:00:00Z')));
  expect(entries.map(entry => entry.continuation)).toEqual([false, true, true, true, false, true]);
  expect(entries.filter(entry => entry.day)).toHaveLength(1);
});

test('a group never crosses an author, identity kind, visibility, gap or conversation boundary', () => {
  const timeline = createWorkspaceTimeline();
  const first = row(1, '2026-05-01T09:00:00Z');
  const changes: Partial<DurableMessage>[] = [
    { authorId: 'another' }, { authorKind: 'assistant' }, { authorKind: 'external' },
    { visibility: 'staff' }, { conversationId: 'other' }, { sequence: 3 },
    { createdAt: first.createdAt - 1 },
  ];
  for (const change of changes) {
    expect(timeline.project([first, row(2, '2026-05-01T09:01:00Z', change)])[1]?.continuation).toBe(false);
  }
});

test('removal and invalid dates break both sides of a run and keep every message index', () => {
  const timeline = createWorkspaceTimeline(new Date('2026-05-01T12:00:00Z'), 'en-US', zone);
  const result = timeline.project([
    row(1, '2026-05-01T09:00:00Z'), row(2, '2026-05-01T09:01:00Z', { deleted: true }),
    row(3, '2026-05-01T09:02:00Z'), row(4, 'invalid'), row(5, '2026-05-01T09:04:00Z'),
  ]);
  expect(result.map(entry => entry.continuation)).toEqual([false, false, false, false, false]);
  expect(result[3]).toEqual({ continuation: false, time: 'Time unavailable', sent: 'Time unavailable' });
  expect(result[4]?.day).toBeUndefined();
  const fallback = createWorkspaceTimeline(new Date(NaN));
  expect(fallback.project([row(1, '2026-05-01T09:00:00Z')])[0]?.time).toBe('09:00 UTC');
});
