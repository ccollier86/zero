'use client';

/** Format the admitted timeline without changing its order, message identities or read markers. */
import { useEffect, useMemo, useState } from 'react';
import type { DurableMessage } from '../../messaging/contracts';

export interface WorkspaceTimelineEntry {
  readonly day?: string;
  readonly continuation: boolean;
  readonly time: string;
  readonly sent: string;
}

interface Timestamp {
  readonly key: string;
  readonly day: string;
  readonly time: string;
  readonly sent: string;
}

/** An attachment-only message is a real inbox entry. Its private filename and bytes stay in the thread. */
export function messagePreview(message: DurableMessage | null) {
  if (!message) return 'No messages yet';
  if (message.deleted) return 'Message removed';
  if (message.text.trim()) return message.text;
  const count = message.attachmentIds.length;
  return count > 1 ? `${count} attachments` : count ? 'Attachment' : 'Message';
}

const GROUP_WINDOW_MS = 5 * 60_000;
// Keep the sender identifiable on a phone during a long burst of short messages.
const MAX_GROUP_SIZE = 4;

/** Give SSR and the browser's first render identical text independent of locale and clock. */
function utcTimestamp(date: Date): Timestamp {
  const [day, time] = date.toISOString().split('T') as [string, string];
  return { key: day, day, time: time.slice(0, 5) + ' UTC', sent: day + ' ' + time.slice(0, 8) + ' UTC' };
}

/** Format a civil day in a fixed Gregorian representation for comparisons across DST changes. */
function dayKey(format: Intl.DateTimeFormat, date: Date): string {
  const parts = format.formatToParts(date);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-');
}

/** Compute yesterday by calendar arithmetic, independent of the length of the current day. */
function previousDay(key: string): string {
  const date = new Date(key + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Allocate locale formatters once per calendar context, including a zone on the full timestamp. */
function localTimestamp(now: Date, locale?: string, timeZone?: string): (date: Date) => Timestamp {
  const calendar = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = dayKey(calendar, now), yesterday = previousDay(today);
  const dateLabel = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'medium' });
  const time = new Intl.DateTimeFormat(locale, { timeZone, timeStyle: 'short' });
  const sent = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'full', timeStyle: 'long' });
  return date => {
    const key = dayKey(calendar, date);
    return {
      key,
      day: key === today ? 'Today' : key === yesterday ? 'Yesterday' : dateLabel.format(date),
      time: time.format(date),
      sent: sent.format(date),
    };
  };
}

/** Only adjacent visible ordinals from one author and visibility lane can share a group. */
function continues(previous: DurableMessage, current: DurableMessage): boolean {
  const elapsed = current.createdAt - previous.createdAt;
  return !previous.deleted && !current.deleted && current.conversationId === previous.conversationId
    && current.sequence === previous.sequence + 1 && current.visibility === previous.visibility
    && current.authorId === previous.authorId && current.authorKind === previous.authorKind
    && elapsed >= 0 && elapsed <= GROUP_WINDOW_MS;
}

/** Reuse formatted timestamps for unchanged message objects while reevaluating adjacency after backfill. */
export function createWorkspaceTimeline(now?: Date, locale?: string, timeZone?: string) {
  const format = now && Number.isFinite(now.getTime()) ? localTimestamp(now, locale, timeZone) : utcTimestamp;
  const cache = new WeakMap<DurableMessage, Timestamp>();
  /** Use the same civil day for inbox summaries and open conversations. */
  function dayLabel(timestamp: number, compact = false): string {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return '';
    const stamp = format(date);
    return compact && stamp.day === 'Today' ? stamp.time : stamp.day;
  }
  /** Project the bounded window without folding a message into its neighbour's identity. */
  function project(messages: readonly DurableMessage[]): WorkspaceTimelineEntry[] {
    let priorDay: string | undefined;
    let previous: DurableMessage | undefined;
    let groupSize = 0;
    return messages.map(message => {
      let stamp = cache.get(message);
      if (!stamp) {
        const date = new Date(message.createdAt);
        if (!Number.isFinite(message.createdAt) || !Number.isFinite(date.getTime())) {
          previous = undefined;
          return { continuation: false, time: 'Time unavailable', sent: 'Time unavailable' };
        }
        stamp = format(date);
        cache.set(message, stamp);
      }
      const firstOfDay = priorDay !== stamp.key;
      const continuation = !firstOfDay && groupSize < MAX_GROUP_SIZE && !!previous && continues(previous, message);
      groupSize = continuation ? groupSize + 1 : 1;
      priorDay = stamp.key;
      previous = message;
      return {
        ...(firstOfDay ? { day: stamp.day } : {}),
        continuation,
        time: stamp.time,
        sent: stamp.sent,
      };
    });
  }
  return { project, dayLabel };
}

/** Hydrate in UTC, then refresh browser-local labels at midnight and after a suspended page returns. */
export function useWorkspaceTimeline(messages: readonly DurableMessage[], conversations: readonly { updatedAt: number }[]) {
  const [now, setNow] = useState<Date>();
  useEffect(() => {
    let timer: number | undefined;
    /** Recalculate the next local midnight after a date, zone or visibility transition. */
    function refresh() {
      window.clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      const current = new Date();
      setNow(current);
      const midnight = new Date(current);
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(refresh, Math.max(1, midnight.getTime() - current.getTime()));
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, []);
  const timeline = useMemo(() => createWorkspaceTimeline(now), [now]);
  const entries = useMemo(() => timeline.project(messages), [timeline, messages]);
  const updated = useMemo(() => conversations.map(row => timeline.dayLabel(row.updatedAt, true)), [timeline, conversations]);
  return { entries, updated };
}
