'use client';
import { useEffect, useState } from 'react';
import type { CalendarAppointmentTypeReplacement, CalendarLocationReplacement } from '../../../calendar/contracts';
import { useCalendarAppointmentTypes, useCalendarLocations, type CalendarReadResult } from '../../../frontend/client/calendar-hooks';
import { CalendarCommandDialog, type CalendarCommandOwner } from './calendar-command-dialog';
import { Button, Group, Stack, Switch, Text, TextInput } from './calendar-ui';
import { IconPlus } from './calendar-icons';

export type CalendarStaffOwner = Omit<CalendarCommandOwner, 'trigger' | 'onClose'> & { pending: boolean };
type CatalogPage = { truncated: boolean; nextAfter: string | null };
export function CalendarReadState({ read }: { read: CalendarReadResult<unknown> }) {
  return read.status === 'error'
    ? <Group><Text size="sm" role="alert">Data unavailable or access changed.</Text><Button variant="default" onClick={read.refresh}>Retry read</Button></Group>
    : <Text size="sm" role="status">Checking current access…</Text>;
}

export function useCalendarPages() {
  const [history, setHistory] = useState<string[]>([]);
  const after = history.at(-1);
  return {
    query: after ? { after } : {},
    controls(page: CatalogPage, disabled = false, reset?: () => void) {
      const next = page.nextAfter;
      return (history.length > 0 || page.truncated) && <Group gap="xs">
        <Button variant="subtle" disabled={disabled || !history.length} onClick={() => { reset?.(); setHistory(history.slice(0, -1)); }}>Previous page</Button>
        <Text size="xs" c="dimmed">Page {history.length + 1}</Text>
        <Button variant="subtle" disabled={disabled || !next} onClick={() => { if (next) { reset?.(); setHistory([...history, next]); } }}>Next page</Button>
      </Group>;
    },
  };
}

export function CalendarLocationsPanel({ owner }: { owner: CalendarStaffOwner }) {
  const pages = useCalendarPages(), read = useCalendarLocations(pages.query);
  const [session, open] = useState<{ id?: string; trigger: HTMLElement } | null>(null);
  const row = read.value?.items.find(item => item.id === session?.id);
  useEffect(() => { if (!read.value || session?.id && !row) open(null); }, [read.value, session, row]);
  if (!read.value) return <CalendarReadState read={read} />;
  return <Stack gap="sm">
    <Group justify="space-between">
      <Text size="sm">Locations and region codes</Text>
      <Button disabled={owner.pending} onClick={event => open({ trigger: event.currentTarget })}><IconPlus />New location</Button>
    </Group>
    {read.value.items.map(item => <Group key={item.id} justify="space-between">
      <Text size="sm">{item.label} · {item.region ?? 'No region'}{!item.active && ' · inactive'}</Text>
      <Button variant="default" disabled={owner.pending} onClick={event => open({ id: item.id, trigger: event.currentTarget })}>Edit location</Button>
    </Group>)}
    {!read.value.items.length && <Text size="sm">No locations on this page.</Text>}
    {pages.controls(read.value, owner.pending)}
    {session && (!session.id || row) && <CalendarCommandDialog<CalendarLocationReplacement> {...owner}
      trigger={session.trigger} onClose={() => open(null)} target={row} title={row ? 'Edit location' : 'New location'}
      action="Save location" operation={row ? 'location.updated' : 'location.created'}
      initial={{ label: row?.label ?? '', region: row?.region ?? null, active: row?.active ?? true }}
      fields={(draft, change) => <>
        <TextInput label="Location name" required maxLength={256} value={draft.label} onChange={event => change({ ...draft, label: event.currentTarget.value })} />
        <TextInput label="Region code (optional)" value={draft.region ?? ''} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9_.:\-]*"
          onChange={event => change({ ...draft, region: event.currentTarget.value || null })} />
        <Switch label="Active for new bookings" checked={draft.active} onChange={active => change({ ...draft, active })} />
      </>}
      dispatch={(draft, options) => row
        ? owner.client.calendar.locations.replace(row.id, draft, { ...options, expectedRevision: row.revision })
        : owner.client.calendar.locations.create(draft, options)} />}
  </Stack>;
}

export function CalendarTypesPanel({ owner }: { owner: CalendarStaffOwner }) {
  const pages = useCalendarPages(), read = useCalendarAppointmentTypes(pages.query);
  const [session, open] = useState<{ id?: string; trigger: HTMLElement } | null>(null);
  const row = read.value?.items.find(item => item.id === session?.id);
  useEffect(() => { if (!read.value || session?.id && !row) open(null); }, [read.value, session, row]);
  if (!read.value) return <CalendarReadState read={read} />;
  return <Stack gap="sm">
    <Group justify="space-between">
      <Text size="sm">Appointment types</Text>
      <Button disabled={owner.pending} onClick={event => open({ trigger: event.currentTarget })}><IconPlus />New type</Button>
    </Group>
    {read.value.items.map(item => <Group key={item.id} justify="space-between">
      <Text size="sm">{item.label} · {item.durationMinutes} min{!item.active && ' · inactive'}</Text>
      <Button variant="default" disabled={owner.pending} onClick={event => open({ id: item.id, trigger: event.currentTarget })}>Edit type</Button>
    </Group>)}
    {!read.value.items.length && <Text size="sm">No appointment types on this page.</Text>}
    {pages.controls(read.value, owner.pending)}
    {session && (!session.id || row) && <CalendarCommandDialog<CalendarAppointmentTypeReplacement> {...owner}
      trigger={session.trigger} onClose={() => open(null)} target={row} title={row ? 'Edit appointment type' : 'New appointment type'}
      action="Save type" operation={row ? 'type.updated' : 'type.created'}
      initial={{ label: row?.label ?? '', active: row?.active ?? true, durationMinutes: row?.durationMinutes ?? 30,
        bufferBeforeMinutes: row?.bufferBeforeMinutes ?? 0, bufferAfterMinutes: row?.bufferAfterMinutes ?? 0, colorKey: row?.colorKey ?? null }}
      fields={(draft, change) => <>
        <TextInput label="Type name" required maxLength={256} value={draft.label} onChange={event => change({ ...draft, label: event.currentTarget.value })} />
        <Group gap="xs">
          {([['durationMinutes', 'Duration'], ['bufferBeforeMinutes', 'Before'], ['bufferAfterMinutes', 'After']] as const).map(([field, label]) =>
            <TextInput key={field} label={label + ' (minutes)'} type="number" required min={field === 'durationMinutes' ? 1 : 0}
              max={field === 'durationMinutes' ? 44640 : 1440} value={Number.isFinite(draft[field]) ? draft[field] : ''}
              onChange={event => change({ ...draft, [field]: event.currentTarget.valueAsNumber })} />)}
        </Group>
        <TextInput label="Color key (optional)" value={draft.colorKey ?? ''} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9_.:\-]*"
          onChange={event => change({ ...draft, colorKey: event.currentTarget.value || null })} />
        <Switch label="Active for new bookings" checked={draft.active} onChange={active => change({ ...draft, active })} />
      </>}
      dispatch={(draft, options) => row
        ? owner.client.calendar.types.replace(row.id, draft, { ...options, expectedRevision: row.revision })
        : owner.client.calendar.types.create(draft, options)} />}
  </Stack>;
}
