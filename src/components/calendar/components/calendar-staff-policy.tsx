'use client';
import type { CalendarLifecyclePolicyInput, CalendarResourceInput } from '../../../calendar/contracts';
import { useCalendarAvailabilityPolicy, useCalendarLifecycle } from '../../../frontend/client/calendar-hooks';
import { calendarHoursError } from '../models/calendar-management-model';
import { CalendarCommandDialog, type CalendarCommandOwner } from './calendar-command-dialog';
import { CalendarHoursFields } from './calendar-hours-fields';
import { CalendarReadState } from './calendar-staff-catalogs';
import { CalendarSelect } from './calendar-select';
import { Switch, Text, TextInput } from './calendar-ui';

export function CalendarNewResource({ manage, timeZone, ...owner }: CalendarCommandOwner & { manage: boolean; timeZone: string }) {
  return <CalendarCommandDialog<CalendarResourceInput> {...owner} title="New calendar" action="Create calendar" operation="resource.created"
    initial={{ label: '', kind: 'person', timeZone }}
    validate={draft => {
      try { new Intl.DateTimeFormat('en', { timeZone: draft.timeZone }); return null; }
      catch { return 'Enter an IANA scheduling timezone, for example America/New_York.'; }
    }}
    fields={(draft, change) => <>
      <TextInput label="Calendar name" value={draft.label} required maxLength={256} onChange={event => change({ ...draft, label: event.currentTarget.value })} />
      {manage && <CalendarSelect label="Resource" data={['person', 'room', 'equipment']} value={draft.kind}
        onChange={kind => { if (kind === 'person' || kind === 'room' || kind === 'equipment') change({ ...draft, kind }); }} />}
      <TextInput label="Scheduling timezone" required value={draft.timeZone} onChange={event => change({ ...draft, timeZone: event.currentTarget.value })} />
      {manage && <TextInput label="Owner account ID (optional)" value={draft.ownerId ?? ''} maxLength={128}
        onChange={event => change({ ...draft, ownerId: event.currentTarget.value || undefined })} />}
      <Text size="xs">{draft.kind === 'person' ? 'A person calendar defaults to your account.' : 'Rooms and equipment default to no owner.'}</Text>
    </>}
    dispatch={(draft, options) => owner.client.calendar.resources.create(draft, options)} />;
}

export function CalendarHoursDialog({ resourceId, ...owner }: CalendarCommandOwner & { resourceId: string }) {
  const read = useCalendarAvailabilityPolicy(resourceId);
  if (!read.value) return <CalendarReadState read={read} />;
  const { resourceRevision: revision, policy, timeZone, materialization } = read.value;
  return <CalendarCommandDialog {...owner} title="Working hours" action="Replace hours" operation="resource.availability-policy-changed"
    target={{ id: resourceId, revision }} initial={policy} validate={calendarHoursError}
    fields={(draft, change) => <>
      {materialization && <Text size="xs">Accepted policy · {materialization.windowCount} intervals · skipped dates: {materialization.skippedDates.join(', ') || 'none'}</Text>}
      <CalendarHoursFields value={draft} onChange={change} timeZone={timeZone} />
    </>}
    dispatch={(draft, options) => owner.client.calendar.availability.policy.replace(resourceId, draft, { ...options, expectedRevision: revision })} />;
}

export function CalendarLifecycleDialog(owner: CalendarCommandOwner) {
  const read = useCalendarLifecycle();
  if (!read.value) return <CalendarReadState read={read} />;
  const { revision, extended, cancellationReason, noShowReason } = read.value;
  return <CalendarCommandDialog<CalendarLifecyclePolicyInput> {...owner} title="Confirmation and outcomes" action="Save policy" operation="lifecycle.policy-changed"
    target={{ id: 'policy', revision }} initial={{ extended, cancellationReason, noShowReason }}
    fields={(draft, change) => <>
      <Text size="sm">This policy applies to all calendars in the current scope.</Text>
      <Switch label="Extended outcomes and confirmation" checked={draft.extended} onChange={extended => change({ ...draft, extended })} />
      <Switch label="Require a cancellation reason" checked={draft.cancellationReason === 'required'}
        onChange={required => change({ ...draft, cancellationReason: required ? 'required' : 'optional' })} />
      <Switch label="Require a no-show reason" checked={draft.noShowReason === 'required'}
        onChange={required => change({ ...draft, noShowReason: required ? 'required' : 'optional' })} />
    </>}
    dispatch={(draft, options) => owner.client.calendar.lifecycle.replace(draft, { ...options, expectedRevision: revision })} />;
}
