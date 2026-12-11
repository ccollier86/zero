'use client';
import type { CalendarResourceLocationPolicyInput, CalendarResourceTypesInput } from '../../../calendar/contracts';
import { useCalendarAppointmentTypes, useCalendarLocations, useCalendarResourceLocationPolicy, useCalendarResourceTypes } from '../../../frontend/client/calendar-hooks';
import { calendarPolicyLocations, calendarSelectSite, calendarWindowsValid } from '../models/calendar-management-model';
import { CalendarCommandDialog, type CalendarCommandOwner } from './calendar-command-dialog';
import { CalendarUtcWindows } from './calendar-hours-fields';
import { CalendarReadState, useCalendarPages } from './calendar-staff-catalogs';
import { CalendarSelect } from './calendar-select';
import { Button, Checkbox, Stack, Text } from './calendar-ui';

type ResourceOwner = CalendarCommandOwner & { resourceId: string };
export function CalendarSiteAssignments({ resourceId, ...owner }: ResourceOwner) {
  const read = useCalendarResourceLocationPolicy(resourceId);
  const pages = useCalendarPages(), sites = useCalendarLocations(pages.query);
  if (!read.value) return <CalendarReadState read={read} />;
  const { resourceRevision: revision, policy } = read.value;
  const page = sites.value;
  return <CalendarCommandDialog<CalendarResourceLocationPolicyInput> {...owner} title="Assign locations" action="Save assignments"
    target={{ id: resourceId, revision }} initial={policy} operation="resource.location-policy-changed"
    blocked={!page ? 'Check the current location catalog before saving.' : undefined}
    validate={draft => draft.kind === 'effective-utc-v1' && draft.assignments.some(item => !calendarWindowsValid(item.windows)) ? 'Check the UTC intervals.' : null}
    fields={(draft, change) => {
      const selected = calendarPolicyLocations(draft);
      return <>
        <CalendarSelect label="Assignment coverage" value={draft.kind}
          data={[{ value: 'static-v1', label: 'Static' }, { value: 'effective-utc-v1', label: 'Effective UTC intervals' }]}
          onChange={kind => {
            if (kind === draft.kind) return;
            if (kind === 'static-v1') change({ kind, locationIds: selected });
            if (kind === 'effective-utc-v1') change({ kind, assignments: selected.map(locationId => ({ locationId, windows: [] })) });
          }} />
        <Text size="xs" c="dimmed">{draft.kind === 'effective-utc-v1'
          ? 'Empty intervals permit no in-person booking at that site. Cover the full visit and its buffers.'
          : 'Static assignments carry no date restrictions. Saving replaces any prior interval restrictions.'}</Text>
        <Text size="sm">{selected.length} assigned across all pages</Text>
        {!page ? <CalendarReadState read={sites} /> : <>
          {page.items.map(site => {
            const assignment = draft.kind === 'effective-utc-v1' ? draft.assignments.find(item => item.locationId === site.id) : undefined;
            return <Stack gap="xs" key={site.id}>
              <Checkbox checked={selected.includes(site.id)} label={site.label + (site.active ? '' : ' · inactive')}
                disabled={!selected.includes(site.id) && (!site.active || selected.length >= 16)}
                onChange={checked => change(calendarSelectSite(draft, site.id, checked))} />
              {draft.kind === 'effective-utc-v1' && assignment && <CalendarUtcWindows value={assignment.windows} limit={64}
                onChange={windows => change({ ...draft, assignments: draft.assignments.map(item => item === assignment ? { ...item, windows } : item) })} />}
            </Stack>;
          })}
          {!page.items.length && <Text size="sm">No sites on this page.</Text>}
          {pages.controls(page)}
        </>}
      </>;
    }}
    dispatch={(draft, options) => owner.client.calendar.locations.policy.replace(resourceId, draft, { ...options, expectedRevision: revision })} />;
}

export function CalendarTypeAssignments({ resourceId, ...owner }: ResourceOwner) {
  const read = useCalendarResourceTypes(resourceId);
  const pages = useCalendarPages(), types = useCalendarAppointmentTypes(pages.query);
  if (!read.value) return <CalendarReadState read={read} />;
  const { resourceRevision: revision, mode, typeIds } = read.value;
  const page = types.value;
  return <CalendarCommandDialog<CalendarResourceTypesInput> {...owner} title="Appointment type policy" action="Save booking policy"
    target={{ id: resourceId, revision }} initial={{ mode, typeIds }} operation="resource.types-changed"
    blocked={!page ? 'Check the current type catalog before saving.' : undefined}
    fields={(draft, change) => <>
      <CalendarSelect label="Booking policy" value={draft.mode}
        data={[{ value: 'unrestricted', label: 'All types or untyped' }, { value: 'optional', label: 'Selected types or untyped' }, { value: 'required', label: 'Selected types only' }]}
        onChange={next => {
          if (next === 'unrestricted') change({ mode: next, typeIds: [] });
          else if (next === 'optional' || next === 'required') change({ ...draft, mode: next });
        }} />
      {draft.mode !== 'unrestricted' && <>
        <Text size="xs">{draft.typeIds.length} selected across all pages{!draft.typeIds.length && draft.mode === 'required' && ' · no new bookings permitted'}</Text>
        {!page ? <CalendarReadState read={types} /> : <>
          {page.items.map(type => <Checkbox key={type.id} label={type.label + (type.active ? '' : ' · inactive')}
            checked={draft.typeIds.includes(type.id)} disabled={!draft.typeIds.includes(type.id) && (!type.active || draft.typeIds.length >= 16)}
            onChange={checked => change({ ...draft, typeIds: checked ? [...draft.typeIds, type.id] : draft.typeIds.filter(id => id !== type.id) })} />)}
          {pages.controls(page)}
          <Button variant="subtle" onClick={() => change({ ...draft, typeIds: [] })}>Clear all types</Button>
        </>}
      </>}
    </>}
    dispatch={(draft, options) => owner.client.calendar.resources.setAppointmentTypes(resourceId, draft, { ...options, expectedRevision: revision })} />;
}
