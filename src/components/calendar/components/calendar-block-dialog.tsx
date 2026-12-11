'use client';
import type { CalendarBlockInput, CalendarBlockView, CalendarResourceView } from '../../../calendar/contracts';
import { calendarWindowsValid } from '../models/calendar-management-model';
import { calendarWallTimeCandidates } from '../models/calendar-workspace-model';
import { CalendarCommandDialog, type CalendarCommandOwner } from './calendar-command-dialog';
import { CalendarUtcInterval } from './calendar-hours-fields';
import { Checkbox, Group, Text, TextInput } from './calendar-ui';

interface BlockProps extends CalendarCommandOwner {
  record?: CalendarBlockView;
  resources: readonly CalendarResourceView[];
  day: string;
  timeZone: string;
}
type BlockDraft = CalendarBlockInput & { cancel: boolean };

export function CalendarBlockDialog({ record, resources, day, timeZone, ...owner }: BlockProps) {
  const initialTime = (minute: number) => {
    const candidates = calendarWallTimeCandidates(day, minute, timeZone);
    return candidates.length === 1 ? candidates[0]! : '';
  };
  return <CalendarCommandDialog<BlockDraft> {...owner} title={record ? 'Manage block' : 'Block time'}
    action={record ? 'Confirm block change' : 'Block time'} target={record}
    operation={draft => !record ? 'block.created' : draft.cancel ? 'block.cancelled' : 'block.rescheduled'}
    initial={{ title: record?.title ?? '', timeZone: record?.timeZone ?? timeZone, cancel: false,
      resourceIds: record?.resourceIds ?? resources.map(item => item.id),
      startAt: record?.startAt ?? initialTime(540), endAt: record?.endAt ?? initialTime(600) }}
    validate={draft => !draft.resourceIds.length || draft.resourceIds.some(id => !resources.some(item => item.id === id))
      ? 'Choose currently managed calendars.' : !draft.cancel && !calendarWindowsValid([draft]) ? 'Choose a valid UTC interval.' : null}
    fields={(draft, change) => <>
      {record ? <Text fw="var(--calendar-weight-heading)">{record.title}</Text>
        : <TextInput label="Block title" required maxLength={512} value={draft.title} onChange={event => change({ ...draft, title: event.currentTarget.value })} />}
      <Group gap="xs">{resources.map(resource => <Checkbox key={resource.id} label={resource.label} disabled={!!record} checked={draft.resourceIds.includes(resource.id)}
        onChange={checked => change({ ...draft, resourceIds: checked ? [...draft.resourceIds, resource.id] : draft.resourceIds.filter(id => id !== resource.id) })} />)}</Group>
      <Text size="xs" c="dimmed">Scheduling zone · {draft.timeZone}. Enter exact UTC instants for all selected calendars.</Text>
      {!draft.cancel && <CalendarUtcInterval value={draft} onChange={next => change({ ...draft, ...next })} />}
      {record && <Checkbox label="Cancel this block and release all its calendars" checked={draft.cancel} onChange={cancel => change({ ...draft, cancel })} />}
      {draft.cancel && record && <Text size="sm" role="status">This releases the original interval: {record.startAt} – {record.endAt}.</Text>}
    </>}
    dispatch={({ cancel, resourceIds, title, startAt, endAt, timeZone }, options) => {
      const blocks = owner.client.calendar.blocks;
      if (!record) return blocks.create({ resourceIds, title, startAt, endAt, timeZone }, options);
      const control = { ...options, expectedRevision: record.revision };
      return cancel ? blocks.cancel(record.id, control) : blocks.reschedule(record.id, { startAt, endAt, timeZone }, control);
    }} />;
}
