'use client';
import { useEffect, useState } from 'react';
import type { CalendarCapabilities, CalendarResourceView } from '../../../calendar/contracts';
import { CalendarGrantDialog, CalendarOverrideDialog } from './calendar-staff-grants';
import { CalendarLocationsPanel, CalendarTypesPanel, type CalendarStaffOwner } from './calendar-staff-catalogs';
import { CalendarSiteAssignments, CalendarTypeAssignments } from './calendar-staff-assignments';
import { CalendarHoursDialog, CalendarLifecycleDialog, CalendarNewResource } from './calendar-staff-policy';
import { CalendarBookingReviewPanel } from './calendar-self-booking';
import { CalendarOperationsPanel } from './calendar-operations';
import { CalendarSelect } from './calendar-select';
import { Button, Group, Stack, Text, TextInput, Title } from './calendar-ui';
import { IconClock, IconMapPin, IconPlus, IconSettings } from './calendar-icons';

type Dialog = 'create' | 'hours' | 'locations' | 'types' | 'grants' | 'override' | 'lifecycle';
type Tab = 'calendars' | 'locations' | 'types' | 'requests' | 'operations';
interface ManagementProps {
  owner: CalendarStaffOwner;
  resources: readonly CalendarResourceView[];
  capabilities: CalendarCapabilities;
  onBack(): void;
}

export function CalendarManagementPanel({ owner, resources, capabilities: caps, onBack }: ManagementProps) {
  const [tab, setTab] = useState<Tab>('calendars');
  const [selection, select] = useState<string | null>(null);
  const [account, setAccount] = useState('');
  const [dialog, open] = useState<{ kind: Dialog; trigger: HTMLElement } | null>(null);
  const manageable = resources.filter(item => caps.manage || item.allowed?.includes('manage'));
  const resource = manageable.find(item => item.id === selection);
  const userId = account.trim(), validAccount = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(userId);
  const launch = (kind: Dialog) => (event: { currentTarget: HTMLElement }) => open({ kind, trigger: event.currentTarget });
  const command = { ...owner, trigger: dialog?.trigger, onClose: () => open(null) };
  const booking = caps.manage && caps.selfBooking ? owner.client.calendar.selfBooking : undefined;
  const operations = caps.manage && caps.reminders ? owner.client.calendar.operations : undefined;
  const retired = !!dialog && (dialog.kind === 'lifecycle' ? !caps.manage
    : dialog.kind === 'create' ? !caps.manage && !caps.createOwn : !resource
      || dialog.kind === 'locations' && !caps.locationPolicies || dialog.kind === 'types' && !caps.manage
      || dialog.kind === 'override' && !caps.overrideGrants);
  useEffect(() => {
    if (retired) open(null);
    if (selection && !resource) { select(null); setAccount(''); }
    if (!caps.manage || tab === 'requests' && !booking || tab === 'operations' && !operations) setTab('calendars');
  }, [retired, selection, resource, caps.manage, tab, booking, operations]);
  return <div className="calendar-scroll calendar-staff-settings" aria-label="Calendar management">
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={4}>Calendar management</Title>
        <Button variant="default" onClick={onBack}>Back to schedule</Button>
      </Group>
      {caps.manage && <Group gap="xs">
        {([['calendars', 'Calendars'], ['locations', 'Locations'], ['types', 'Appointment types'], ['requests', 'Booking requests'], ['operations', 'Reminder operations']] as const)
          .filter(([id]) => (id !== 'requests' || booking) && (id !== 'operations' || operations)).map(([id, label]) => <Button key={id} variant={tab === id ? 'light' : 'subtle'}
            aria-pressed={tab === id} onClick={() => { open(null); setTab(id); }}>{label}</Button>)}
      </Group>}
      {(!caps.manage || tab === 'calendars') && <>
        <Group gap="xs">
          {(caps.manage || caps.createOwn) && <Button disabled={owner.pending} onClick={launch('create')}><IconPlus />New calendar</Button>}
          {caps.manage && <Button disabled={owner.pending} variant="default" onClick={launch('lifecycle')}><IconSettings />Status and reason policy</Button>}
        </Group>
        {!manageable.length ? <Text size="sm">No manageable calendars on this page.</Text> : <>
          <CalendarSelect label="Manage calendar" value={resource?.id ?? null} placeholder="Choose a calendar" searchable
            data={manageable.map(item => ({ label: item.label, value: item.id }))}
            onChange={id => { select(id); open(null); setAccount(''); }} />
          {resource && <>
            <Text size="xs" c="dimmed">{resource.kind} · {resource.timeZone} · revision {resource.revision}</Text>
            <Group gap="xs">
              <Button variant="default" disabled={owner.pending} onClick={launch('hours')}><IconClock />Working hours</Button>
              {caps.locationPolicies && <Button variant="default" disabled={owner.pending} onClick={launch('locations')}><IconMapPin />Assign locations</Button>}
              {caps.manage && <Button variant="default" disabled={owner.pending} onClick={launch('types')}>Type policy</Button>}
            </Group>
            <Text size="xs" c="dimmed">To reserve time, select calendars on the schedule and choose Block time. Open an existing block to move or cancel it.</Text>
            <TextInput label="Guardian account ID" value={account} maxLength={128} autoComplete="off"
              onChange={event => { setAccount(event.currentTarget.value); open(null); }} />
            <Group gap="xs">
              <Button variant="default" disabled={owner.pending || !validAccount} onClick={launch('grants')}>Replace grants…</Button>
              {caps.overrideGrants && <Button variant="default" disabled={owner.pending || !validAccount} onClick={launch('override')}>Overlap exceptions…</Button>}
            </Group>
            {dialog?.kind === 'hours' && <CalendarHoursDialog {...command} resourceId={resource.id} />}
            {dialog?.kind === 'locations' && caps.locationPolicies && <CalendarSiteAssignments {...command} resourceId={resource.id} />}
            {dialog?.kind === 'types' && caps.manage && <CalendarTypeAssignments {...command} resourceId={resource.id} />}
            {dialog?.kind === 'grants' && validAccount && <CalendarGrantDialog {...command} resource={resource} userId={userId} />}
            {dialog?.kind === 'override' && caps.overrideGrants && validAccount && <CalendarOverrideDialog {...command} resource={resource} userId={userId} />}
          </>}
        </>}
        {dialog?.kind === 'lifecycle' && caps.manage && <CalendarLifecycleDialog {...command} />}
        {dialog?.kind === 'create' && (caps.manage || caps.createOwn) && <CalendarNewResource {...command} manage={caps.manage} timeZone={caps.timeZone} />}
      </>}
      {caps.manage && tab === 'locations' && <CalendarLocationsPanel owner={owner} />}
      {caps.manage && tab === 'types' && <CalendarTypesPanel owner={owner} />}
      {booking && tab === 'requests' && <CalendarBookingReviewPanel key={owner.scopeKey} booking={booking} timeZone={caps.timeZone} pending={owner.pending} />}
      {operations && tab === 'operations' && <CalendarOperationsPanel key={owner.scopeKey} client={owner.client} scopeKey={owner.scopeKey}
        operations={operations} pending={owner.pending} />}
    </Stack>
  </div>;
}
