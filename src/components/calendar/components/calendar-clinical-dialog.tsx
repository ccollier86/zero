'use client';
import { useEffect } from 'react';
import type { CalendarAppointmentTransitions, CalendarAppointmentView } from '../../../calendar/contracts';
import type { CalendarClinicalInput, CalendarClinicalView } from '../../../calendar/clinical-contracts';
import { useCalendarAppointmentTransitions } from '../../../frontend/client/calendar-hooks';
import { attentionReasons, visitStages } from '../models/appointment-presentation';
import { calendarClinicalCurrent, calendarClinicalError, calendarClinicalRooms } from '../models/calendar-clinical-model';
import { CalendarCommandDialog, type CalendarCommandOwner } from './calendar-command-dialog';
import { CalendarReadState } from './calendar-staff-catalogs';
import { Stack, Text, TextInput } from './calendar-ui';
import { CalendarSelect } from './calendar-select';

const rooms = { none: 'No lobby', office: 'Office lobby', virtual: 'Virtual lobby' };

export function CalendarClinicalSummary({ value, timeZone }: { value: CalendarClinicalView; timeZone: string }) {
  return <Stack gap="xs">
    <Text size="sm">{visitStages.find(item => item.value === value.stage)?.label} · {rooms[value.waitingRoom]} · {attentionReasons.find(item => item.value === value.attention)?.label}</Text>
    {value.arrivedAt && <Text size="xs">Arrival · {new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'long' }).format(new Date(value.arrivedAt))}</Text>}
    {value.reason && <Text size="sm">Visit reason · {value.reason}</Text>}
  </Stack>;
}

export function CalendarClinicalDialog({ record, policy, ...owner }: CalendarCommandOwner & { record: CalendarAppointmentView; policy: CalendarAppointmentTransitions }) {
  const live = useCalendarAppointmentTransitions(record.id);
  const rules = policy.clinical;
  const withdrawn = live.status === 'error' || live.status === 'ready' && !live.value?.clinical;
  useEffect(() => { if (withdrawn) owner.onAuthorityLost(); }, [withdrawn, owner.onAuthorityLost]);
  if (withdrawn || !rules) return null;
  if (!live.value) return <CalendarReadState read={live} />;
  const allowedRooms = calendarClinicalRooms(record, policy);
  return <CalendarCommandDialog<CalendarClinicalInput> {...owner} title="Visit progress" action="Confirm visit change"
    target={{ id: record.id, revision: record.revision }} operation="appointment.clinical-changed"
    blocked={!calendarClinicalCurrent(record, policy, live.value) ? 'The visit or its policy changed. Close and review current details.' : undefined}
    initial={{ stage: record.clinical?.stage ?? 'scheduled', waitingRoom: record.clinical?.waitingRoom ?? 'none',
      attention: record.clinical?.attention ?? 'none', policyRevision: policy.policyRevision }}
    validate={draft => calendarClinicalError(record, policy, draft)}
    fields={(draft, change) => <>
      <Text fw="var(--calendar-weight-heading)">{record.title}</Text>
      <Text size="xs" c="dimmed">Visit progress is independent of confirmation and outcome. Leaving Scheduled records arrival; going back clears it. Online presence never checks someone in.</Text>
      <CalendarSelect label="Visit progress" value={draft.stage}
        data={visitStages.filter(item => rules.stages.includes(item.value) && (item.value !== 'waiting' || allowedRooms.length))}
        onChange={value => {
          const stage = rules.stages.find(item => item === value);
          if (stage) change({ ...draft, stage, waitingRoom: stage === 'waiting' ? draft.waitingRoom : 'none' });
        }} />
      {draft.stage === 'waiting' && <CalendarSelect label="Waiting room" value={draft.waitingRoom}
        data={allowedRooms.map(value => ({ value, label: rooms[value] }))}
        onChange={value => { const waitingRoom = allowedRooms.find(room => room === value); if (waitingRoom) change({ ...draft, waitingRoom }); }} />}
      <CalendarSelect label="Attention" value={draft.attention} data={attentionReasons.filter(item => rules.attention.includes(item.value))}
        onChange={value => { const attention = rules.attention.find(item => item === value); if (attention) change({ ...draft, attention }); }} />
      <TextInput label={rules.requiresReason ? 'Reason (required)' : 'Reason (optional)'} maxLength={1024}
        value={draft.reason ?? ''} onChange={event => change({ ...draft, reason: event.currentTarget.value })} />
    </>}
    dispatch={({ reason, ...draft }, options) => owner.client.calendar.appointments.setClinical(record.id,
      { ...draft, ...(reason?.trim() ? { reason: reason.trim() } : {}) }, { ...options, expectedRevision: record.revision })} />;
}
