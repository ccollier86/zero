'use client';
import { useEffect, useRef, useState } from 'react';
import type { ModalContext } from '@zero/framework/modals';
import type { CalendarSeriesChildEditIntent, CalendarTimedSeriesAuthoring } from '../../../calendar/series-api';
import { CalendarMutationError } from '../../../frontend/client/calendar-mutation';
import { calendarScopeReadable } from '../../../frontend/client/calendar-hooks';
import type { Client } from '../../../frontend/client/sdk';
import { calendarSeriesResult, type CalendarSeriesAttempt, type CalendarSeriesReplacement } from '../models/calendar-series-model';
import { calendarTransitionAuthorityDenied } from '../models/calendar-transition-model';

type SeriesInput = CalendarTimedSeriesAuthoring | CalendarSeriesChildEditIntent | CalendarSeriesReplacement;
const messages = {
  published: 'Series published. Review the authorized schedule for booked occurrences.',
  edited: 'This occurrence was updated.',
  preparing: 'Series plan accepted. Preparation is not a booking. Check publication before relying on the schedule.',
  expired: 'Series preparation expired. Review the schedule before submitting a new request.',
  aborted: 'Series preparation stopped. No publication was confirmed.',
  blocked: 'Series preparation is blocked. Review the booking policy and schedule.',
  retired: 'This series was retired.',
};

/** Series receipts have their own proof model. Never convert a plan into an appointment receipt. */
export function useCalendarSeriesRequest(client: Client, scopeKey: string, enabled: boolean, notice: (value: string) => void, retire: () => void) {
  const [pending, track] = useState<CalendarSeriesAttempt | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const live = useRef(enabled), locked = useRef(false), owner = useRef<CalendarSeriesAttempt | null>(null);
  live.current = enabled;
  useEffect(() => { live.current = enabled; setBusy(locked.current); return () => { live.current = false; }; }, [enabled]);
  const current = () => live.current && calendarScopeReadable(client, scopeKey);
  async function run(input?: SeriesInput, modal?: ModalContext<boolean>) {
    if (!current() || locked.current || modal?.signal.aborted || (input ? !!owner.current : !owner.current)) return;
    const key = input ? 'calendar-ui:' + crypto.randomUUID() : owner.current!.key;
    const request: CalendarSeriesAttempt = !input ? owner.current!
      : 'review' in input ? { kind: 'change', key, previous: input.review.selection.seriesId }
      : 'kind' in input ? { kind: 'create', key } : { kind: 'edit', key, intent: input };
    owner.current = request; track(request); locked.current = true; setBusy(true); setError('');
    const options = { idempotencyKey: key, signal: modal?.signal };
    const report = (message: string) => { setError(message); notice(message); };
    function settle() { owner.current = null; track(null); }
    try {
      modal?.setBusy(true);
      const series = client.calendar.series;
      const proof = input
        ? 'review' in input ? await series.change(input.review, input.source, options)
          : 'kind' in input ? await series.create(input, options) : await series.editOne(input, options)
        : request.kind === 'edit' ? await series.reconcile(request.intent, options) : await series.receipt(key, { signal: modal?.signal });
      if (!current() || owner.current !== request) return;
      const state = calendarSeriesResult(request, proof);
      if (!state) { report('No matching proof is visible. Check the original request; do not submit again.'); return; }
      report(messages[state]);
      if (state === 'preparing') return;
      settle();
      if (modal && !modal.signal.aborted) modal.accept(true);
    } catch (cause) {
      if (!current() || owner.current !== request) return;
      const rejected = input && cause instanceof CalendarMutationError && !cause.requiresReconciliation && cause.idempotencyKey === request.key;
      if (rejected) settle();
      if (cause instanceof CalendarMutationError && calendarTransitionAuthorityDenied(cause)) { retire(); return; }
      report(rejected ? 'The series request was rejected. Review the pattern, dates and current permissions.'
        : 'The series outcome is unknown. Check the original request rather than submitting again.');
    } finally {
      locked.current = false;
      if (current()) { setBusy(false); if (modal && !modal.signal.aborted) modal.setBusy(false); }
    }
  }
  return { pending, busy, error, run, clearError: () => setError(''), client, scopeKey };
}
