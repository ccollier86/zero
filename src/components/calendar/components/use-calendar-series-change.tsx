'use client';
import { useEffect, useRef, useState } from 'react';
import type { ModalContext } from '@zero/framework/modals';
import type { CalendarAppointmentView } from '../../../calendar/contracts';
import type { CalendarSeriesChangeReview, CalendarSeriesChangeSelection } from '../../../calendar/series-change-contracts';
import type { CalendarTimedSeriesAuthoring } from '../../../calendar/series-api';
import { calendarScopeReadable } from '../../../frontend/client/calendar-hooks';
import { calendarSeriesCut, type CalendarSeriesReplacement } from '../models/calendar-series-model';
import { calendarUtcField } from '../models/calendar-management-model';
import { repeatError, repeatSummary, type RepeatRule } from '../models/recurrence-model';
import { CalendarCivilDateField } from './calendar-civil-date-field';
import { CalendarSelect } from './calendar-select';
import { Button, Checkbox, Stack, Text, TextInput } from './calendar-ui';
import { RepeatPicker } from './repeat-picker';
import type { useCalendarSeriesRequest } from './use-calendar-series-request';

type Scope = CalendarSeriesChangeSelection['scope'];
type Actions = ReturnType<typeof useCalendarSeriesRequest>;
type Review = {
  source: CalendarTimedSeriesAuthoring;
  review: CalendarSeriesChangeReview;
  cut: string;
  title: string;
  day: string;
  clock: string;
  rule: RepeatRule | null;
  confirmed: boolean;
};
type Request = { scope: Scope; replace?: Review };

function replacement(value: Review): CalendarSeriesReplacement | null {
  const { source, review, day, clock, title, rule } = value;
  // Validate the exact civil spelling, without resolving a zone or guessing an offset.
  const dateTime = calendarUtcField(day + 'T' + clock).slice(0, -1);
  if (!dateTime || !title.trim() || !rule || repeatError(rule, day)
    || review.exceptions > 0 && review.selection.exceptions !== 'replace') return null;
  return { review, source: { ...source, template: { ...source.template, title: title.trim() },
    recurrence: { ...source.recurrence, localStart: dateTime, rule } } };
}

/** Read-only planning is deliberately separate from the locked, scope-owned publication command. */
export function useCalendarSeriesChange(record: CalendarAppointmentView | undefined, stale: boolean, actions: Actions) {
  const { client, scopeKey, pending } = actions, series = client.calendar.series;
  const seriesId = record?.series?.seriesId, appointmentId = record?.id;
  const supported = !!seriesId && typeof series.reviewChange === 'function' && typeof series.change === 'function';
  const [request, load] = useState<Request | null>(null);
  const [review, show] = useState<Review | null>(null);
  const [error, report] = useState('');
  const [sending, send] = useState(false);
  const [reviewAgain, requireReview] = useState(false);
  const current = useRef<Review | null>(null);
  current.current = stale || pending || !supported || sending || reviewAgain ? null : review;
  const disabled = !!pending || actions.busy || sending;
  useEffect(() => {
    if (!supported || !request || stale || !seriesId || !appointmentId || pending || reviewAgain) return;
    const controller = new AbortController(), { signal } = controller;
    const admitted = () => !signal.aborted && calendarScopeReadable(client, scopeKey);
    const selection: CalendarSeriesChangeSelection = { seriesId, scope: request.scope,
      ...(request.scope === 'following' ? { appointmentId } : {}), exceptions: request.replace ? 'replace' : 'reject' };
    async function read() {
      if (!admitted()) return;
      try {
        const [source, next] = await Promise.all([series.get(selection.seriesId, { signal }), series.reviewChange(selection, { signal })]);
        if (!admitted()) return;
        const cut = calendarSeriesCut(next, selection), previous = request!.replace;
        if (!cut || source.id !== selection.seriesId || source.lifecycle !== 'active' || source.plan.state !== 'published'
          || source.publishedGenerationId !== source.generationId || !source.publishedPublicationId
          || previous && (previous.cut !== cut || previous.review.exceptions !== next.exceptions
            || previous.review.affected !== next.affected || JSON.stringify(previous.source) !== JSON.stringify(source.authoring))) {
          report('The proposed replacement changed. Review the current series again.'); return;
        }
        show(previous ? { ...previous, review: next, confirmed: false } : {
          source: source.authoring, review: next, cut, title: source.authoring.template.title,
          day: cut.slice(0, 10), clock: cut.slice(11), rule: null, confirmed: false,
        });
      } catch {
        if (admitted()) report('This selection cannot be reviewed. Check the current series, unstarted visits and your access.');
      }
    }
    void read();
    return () => controller.abort();
  }, [client, scopeKey, series, supported, appointmentId, seriesId, request, stale, pending, reviewAgain]);

  function select(scope: string | null, replace?: Review) {
    if (disabled || stale || !calendarScopeReadable(client, scopeKey)) return;
    current.current = null; show(null); report(''); requireReview(false); actions.clearError();
    load(scope === 'following' || scope === 'unstarted' ? { scope, replace } : null);
  }
  const scopePicker = supported && <CalendarSelect label="Change scope" disabled={disabled || stale} value={request?.scope ?? 'one'}
    data={[{ value: 'one', label: 'Only this occurrence' },
      ...(record?.status === 'cancelled' ? [] : [{ value: 'following', label: 'This and following occurrences' }]),
      { value: 'unstarted', label: 'All unstarted occurrences' }]} onChange={value => select(value)} />;
  const proposal = review && replacement(review);
  const ready = !!(review?.confirmed && proposal && current.current === review);
  function edit(patch: Partial<Review>) {
    if (!review || current.current !== review) return;
    current.current = null; show({ ...review, confirmed: false, ...patch });
  }
  function submit(context: ModalContext<boolean>) {
    if (!ready || !proposal || !review || current.current !== review || context.signal.aborted || !calendarScopeReadable(client, scopeKey)) return;
    current.current = null;
    send(true); requireReview(true);
    void actions.run(proposal, context).finally(() => { if (!context.signal.aborted) send(false); });
  }
  return { scopePicker, multiple: !!request, ready, submit, fields: request && <Stack gap="sm">
    <Text size="xs">Earlier history stays in place. Published replacements receive new visit IDs. A plan is not a booking.</Text>
    {stale ? <Text role="status" size="xs">The selected occurrence changed. Close and review current details.</Text>
      : pending || sending ? <Text size="sm">Checking the original replacement request.</Text>
        : error || reviewAgain ? <>
          <Text role="status" size="xs">{error || 'Review the current selection before submitting another change.'}</Text>
          <Button variant="default" onClick={() => select(request.scope)}>Review again</Button>
        </> : !review ? <Text role="status" size="xs">Reviewing current occurrences…</Text>
          : replacementFields(review, edit, checked => select(request.scope, checked ? review : undefined), !!proposal)}
  </Stack> };
}

function replacementFields(value: Review, edit: (patch: Partial<Review>) => void, optIn: (checked: boolean) => void, valid: boolean) {
  const { source: { template, recurrence }, cut, review, day, title, clock, rule } = value;
  const optInRequired = review.exceptions > 0 && review.selection.exceptions !== 'replace';
  return <>
    <Text size="sm" fw="var(--calendar-weight-medium)">{review.affected} affected · {review.exceptions} exceptions</Text>
    <Text size="xs">From {cut.replace('T', ' ')} · {recurrence.timeZone}. This replaces the future pattern, including visits not yet published.</Text>
    {review.exceptions > 0 && <>
      <Text size="xs">Individual edits and cancellations in this selection will not carry over. Cancelled dates may be booked again.</Text>
      <Checkbox label="Replace the reviewed exceptions" checked={!optInRequired} onChange={optIn} />
    </>}
    {!optInRequired && <>
      <TextInput label="Replacement title" required maxLength={512} value={title} onChange={event => edit({ title: event.currentTarget.value })} />
      <div className="calendar-form-pair">
        <div><Text size="xs">First replacement date</Text>
          <CalendarCivilDateField label="First replacement date" value={day} onChange={next => edit({ day: next, rule: null })} /></div>
        <TextInput label="Local start time" value={clock} placeholder="HH:MM:SS.sss" maxLength={12}
          onChange={event => edit({ clock: event.currentTarget.value })} />
      </div>
      <Text size="xs">Choose a new repeat pattern. Its count begins at the first replacement, not the original series start.</Text>
      <RepeatPicker start={day} value={rule} onChange={next => edit({ rule: next })} />
      {rule && <Text size="sm">{repeatSummary(rule, day)}{rule.end.kind === 'never' && ' · no end date'}</Text>}
      <Text size="xs">Keeps the series template: {template.resourceIds.length} calendars · {template.participants.length} participants · {
        recurrence.durationMilliseconds / 60000} min · {recurrence.timeZone} ({recurrence.fold} repeated hour). Visit, type and buffers stay unchanged.</Text>
      {!valid && <Text size="xs" role="status">Enter a title, a valid local date and time, and a repeat pattern.</Text>}
      <Checkbox label="I understand the new pattern will create new visit IDs" disabled={!valid}
        checked={value.confirmed} onChange={confirmed => { if (valid) edit({ confirmed }); }} />
    </>}
  </>;
}
