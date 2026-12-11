'use client';
import { useEffect, useState } from 'react';
import type { CalendarSeriesHorizonReview } from '../../../calendar/series-api';
import { calendarScopeReadable } from '../../../frontend/client/calendar-hooks';
import type { Client } from '../../../frontend/client/sdk';
import { Button, Stack, Text } from './calendar-ui';

/** Current manager observation only. An enrollment or scheduled job is not a booking. */
export function CalendarSeriesProgress({ seriesId, client, scopeKey }: { seriesId: string; client: Client; scopeKey: string }) {
  const [review, setReview] = useState<CalendarSeriesHorizonReview | 'loading' | 'unavailable' | null>('loading');
  const [refresh, retry] = useState(0);
  const horizons = client.calendar.series.horizons;
  useEffect(() => {
    if (!horizons || !calendarScopeReadable(client, scopeKey)) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && calendarScopeReadable(client, scopeKey);
    void horizons.get(seriesId, { signal: controller.signal }).then(result => {
      if (!current()) return;
      if (result && (result.seriesId !== seriesId || result.frontier && result.frontier.seriesId !== seriesId)) return setReview('unavailable');
      setReview(result);
    }, () => { if (current()) setReview('unavailable'); });
    return () => controller.abort();
  }, [client, scopeKey, seriesId, horizons, refresh]);
  if (!horizons) return null;
  const frontier = typeof review === 'object' ? review?.frontier : undefined;
  return <Stack gap="xs">
    {frontier ? <>
      <Text size="xs">Series progress · {frontier.state}{frontier.nominalThrough ? ' · through ' + frontier.nominalThrough + ' (exclusive)' : ''}</Text>
      {review && typeof review === 'object' && review.materialization && <Text size="xs">Extension · {review.materialization.state}</Text>}
      <Text size="xs" c="dimmed">This observation does not guarantee availability or future bookings. Check the published appointments.</Text>
    </> : <Text size="xs">{review === 'loading' ? 'Checking series progress…' : review === 'unavailable'
      ? 'Series progress unavailable.' : 'No current extension progress reported.'}</Text>}
    <Button variant="subtle" disabled={review === 'loading'} onClick={() => { setReview('loading'); retry(value => value + 1); }}>Refresh series progress</Button>
  </Stack>;
}
