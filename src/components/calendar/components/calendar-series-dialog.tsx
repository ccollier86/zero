'use client';
import { useRef, useState } from 'react';
import { ControlledModal } from '@zero/framework/modals';
import type { CalendarAppointmentView } from '../../../calendar/contracts';
import type { CalendarTimedSeriesAuthoring } from '../../../calendar/series-api';
import { useCalendarAppointmentParticipants, useCalendarLifecycle } from '../../../frontend/client/calendar-hooks';
import { calendarOccurrenceIntent } from '../models/calendar-series-model';
import { calendarWindowsValid } from '../models/calendar-management-model';
import { CalendarUtcInterval } from './calendar-hours-fields';
import { Button, Checkbox, Group, Stack, Text, TextInput } from './calendar-ui';
import type { useCalendarSeriesRequest } from './use-calendar-series-request';
import { useCalendarSeriesChange } from './use-calendar-series-change';

export type CalendarSeriesSelection = { record: CalendarAppointmentView; source?: never } | { source: CalendarTimedSeriesAuthoring; record?: never };
type SeriesDialogProps = CalendarSeriesSelection & {
  trigger?: HTMLElement;
  actions: ReturnType<typeof useCalendarSeriesRequest>;
  participants: boolean;
  currentRevision?: number;
  onClose(): void;
  onAccepted(): void;
};

export function CalendarSeriesDialog({ source, record, trigger, actions, participants, onClose, onAccepted, currentRevision }: SeriesDialogProps) {
  const people = useCalendarAppointmentParticipants(participants && record ? record.id : null);
  const lifecycle = useCalendarLifecycle();
  const [draft, change] = useState({ title: record?.title ?? '', startAt: record?.startAt ?? '', endAt: record?.endAt ?? '', reason: '', cancel: false });
  const refs = !participants ? [] : record && people.value?.id === record.id && people.value.revision === record.revision
    ? people.value.participants.map(person => person.ref) : null;
  const input = source ?? calendarOccurrenceIntent(record!, draft, refs);
  const stale = record && currentRevision !== record.revision;
  const replacement = useCalendarSeriesChange(record, !!stale, actions);
  const required = lifecycle.value?.cancellationReason === 'required';
  const blocked = !input || stale || (draft.cancel
    ? !lifecycle.value || required && !draft.reason.trim()
    : !source && (!draft.title.trim() || !calendarWindowsValid([draft])));
  const single = useRef(input);
  single.current = blocked || replacement.multiple || actions.pending ? null : input;
  return <ControlledModal<boolean> open identityKey={record?.id ?? 'create-series'} busy={actions.busy}
    onResult={result => { if (result.kind === 'accepted') onAccepted(); }}
    onOpenChange={open => { if (!open) onClose(); }} descriptor={{ trigger, title: source ? 'Review recurring appointment' : 'Series actions',
      size: 'md', customSize: { width: 'var(--calendar-size-560)' }, className: 'calendar-managed-dialog calendar-managed-radius-md',
      body: context => <Stack gap="sm" p="md">
        {replacement.scopePicker}
        {replacement.multiple ? replacement.fields : source ? <>
          <Text fw="var(--calendar-weight-heading)">{source.template.title}</Text>
          <Text size="sm">{source.recurrence.localStart.replace('T', ' ').slice(0, 16)} · {source.recurrence.timeZone} · {source.recurrence.durationMilliseconds / 60000} min</Text>
          <Text size="sm">{source.recurrence.rule.frequency} · every {source.recurrence.rule.interval} period(s) · {
            source.recurrence.rule.end.kind === 'on' ? 'through ' + source.recurrence.rule.end.date :
              source.recurrence.rule.end.kind === 'after' ? source.recurrence.rule.end.count + ' occurrences' : 'no end date'}</Text>
          <Text size="xs" c="dimmed">{source.template.resourceIds.length} calendars · {source.template.participants.length} participants · repeated local hours use the {source.recurrence.fold} time.</Text>
          <Text size="xs">Plan acceptance is not a booking. Only published occurrences reserve time.</Text>
        </> : <>
          <Text fw="var(--calendar-weight-heading)">{record!.title}</Text>
          <Text size="xs">Applies only to this occurrence, not later visits. Resource and participant assignments are preserved.</Text>
          <Checkbox label="Cancel this occurrence" checked={draft.cancel} disabled={!!actions.pending}
            onChange={cancel => change({ ...draft, cancel })} />
          {draft.cancel ? <>
            <TextInput label={required ? 'Cancellation reason (required)' : 'Cancellation reason (optional)'}
              value={draft.reason} maxLength={1024} disabled={!!actions.pending} onChange={event => change({ ...draft, reason: event.currentTarget.value })} />
            {!lifecycle.value && <Text size="xs">A current cancellation policy is required.</Text>}
          </> : <>
            <TextInput label="Occurrence title" maxLength={512} value={draft.title} disabled={!!actions.pending}
              onChange={event => change({ ...draft, title: event.currentTarget.value })} />
            <fieldset disabled={!!actions.pending}><CalendarUtcInterval value={draft} onChange={window => change({ ...draft, ...window })} /></fieldset>
            {!refs && <Text size="xs">Current authorized participant bindings are required to replace this occurrence.</Text>}
          </>}
          {stale && <Text size="xs" role="status">The occurrence changed. Close and review current details.</Text>}
        </>}
        {actions.error && <Text size="xs" role="status">{actions.error}</Text>}
        {actions.pending && <Text size="xs">Original request · {actions.pending.key}</Text>}
        <Group justify="space-between">
          <Button variant="subtle" onClick={() => { void context.requestClose('cancel'); }}>Close</Button>
          {actions.pending ? <Button disabled={actions.busy} onClick={() => { void actions.run(undefined, context); }}>Check original request</Button>
            : replacement.multiple ? <Button disabled={!replacement.ready || actions.busy} onClick={() => replacement.submit(context)}>Replace future visits</Button>
            : <Button color={draft.cancel ? 'red' : 'blue'} disabled={actions.busy || !!blocked}
              onClick={() => { if (input && input === single.current) void actions.run(input, context); }}>{source ? 'Create series' : draft.cancel ? 'Confirm cancellation' : 'Save occurrence'}</Button>}
        </Group>
      </Stack> }} />;
}
