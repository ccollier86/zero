'use client';
import type { CalendarGrant, CalendarResourceView } from '../../../calendar/contracts';
import { useCalendarOverrideGrant, useCalendarResourceGrants } from '../../../frontend/client/calendar-hooks';
import { CalendarCommandDialog, type CalendarCommandOwner } from './calendar-command-dialog';
import { CalendarReadState } from './calendar-staff-catalogs';
import { Checkbox, Switch, Text } from './calendar-ui';

type GrantOwner = CalendarCommandOwner & { resource: CalendarResourceView; userId: string };
export function CalendarGrantDialog({ resource, userId, ...owner }: GrantOwner) {
  const read = useCalendarResourceGrants(resource.id, userId);
  if (!read.value || read.value.resourceId !== resource.id || read.value.userId !== userId) return <CalendarReadState read={read} />;
  const { resourceRevision: revision, grants } = read.value;
  return <CalendarCommandDialog<{ grants: CalendarGrant[]; confirmed: boolean }> {...owner}
    title="Replace calendar access" action="Replace access" operation="resource.grant-changed" target={{ id: resource.id, revision }}
    initial={{ grants: [...grants], confirmed: false }} validate={draft => draft.confirmed ? null : 'Confirm the complete replacement before saving.'}
    fields={(draft, change) => <>
      <Text size="sm">{resource.label} · account {userId}</Text>
      <Text size="xs">These are direct grants for this account. Saving replaces them as a set. Empty removes all direct grants. Owner and scope permissions are separate.</Text>
      {([['busy', 'Free / busy'], ['details', 'Appointment details'], ['book', 'Book appointments'], ['manage', 'Manage calendar and grants']] as const)
        .map(([key, label]) => <Checkbox key={key} label={label} checked={draft.grants.includes(key)}
          onChange={checked => change({ confirmed: false, grants: checked ? [...draft.grants, key] : draft.grants.filter(item => item !== key) })} />)}
      <Checkbox label="I confirm the complete replacement" checked={draft.confirmed} onChange={confirmed => change({ ...draft, confirmed })} />
    </>}
    dispatch={(draft, options) => owner.client.calendar.resources.setGrants(resource.id, userId, draft.grants, { ...options, expectedRevision: revision })} />;
}

export function CalendarOverrideDialog({ resource, userId, ...owner }: GrantOwner) {
  const read = useCalendarOverrideGrant(resource.id, userId);
  if (!read.value) return <CalendarReadState read={read} />;
  const revision = read.value.resourceRevision;
  return <CalendarCommandDialog {...owner} title="Overlap exceptions" action="Save exception access"
    operation="resource.override-grant-changed" target={{ id: resource.id, revision }}
    initial={read.value.categories.includes('appointment-overlap')}
    fields={(value, change) => <>
      <Text size="sm">{resource.label} · account {userId}</Text>
      <Switch label="May review and confirm appointment overlaps" checked={value} onChange={change} />
      <Text size="xs">This independent grant does not confer booking rights or override hard scheduling rules.</Text>
    </>}
    dispatch={(value, options) => owner.client.calendar.overrides.grants.replace(resource.id, userId,
      { categories: value ? ['appointment-overlap'] : [] }, { ...options, expectedRevision: revision })} />;
}
