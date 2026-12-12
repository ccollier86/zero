---
id: zero.guides.calendar
type: how-to
audience: [developer, agent, operator]
owner: calendar
status: draft
visibility: internal
system: calendar
feature: adoption
maturity: experimental
---

# Add scheduling to a Zero application

[Guides](./index.md) · [Start here](../start-here.md) · [Server API](../backend/calendar/facade.md) · [Staff UI](../frontend/calendar/connected-workspace.md) · [Visitor UI](../frontend/calendar/booking.md)

Use **Calendar** for people, rooms, equipment and appointments. A meeting
belongs to a calendar, not to the cron scheduler. For a scheduled report or
data import, use [Jobs](../backend/scheduler/durable-jobs.md) instead.

## 1. Check the package and pick the profile before creating data

Run `zero-release --status` on the installer host and compare the saved commit
and SHA-256 with the application's installed provenance. The original component
preview alone cannot persist appointments. For an existing application start
with [the upgrade checklist](./upgrade.md), `zero-update <path> --dry-run`
and [Calendar Doctor](../cli/doctor/calendar.md). Work on an isolated copy.
The [qualification notes](../backend/calendar/qualification.md) distinguish
framework tests from an app's deployment checks.

- **Core:** set `calendar: { timezone: 'America/New_York', createOwn: false }`
  in the server configuration for staff-managed one-off visits. Grant access
  explicitly. No background scheduler is required for this profile.
- **Managed:** if you need recurring appointments, check-in, visitor booking
  or reminders, select it from the start. For example, merge these properties
  into the existing configuration, retaining its Guardian and data settings:

```ts
jobs: true,
workflows: {},
calendar: {
  timezone: 'America/New_York',
  createOwn: false,
  recurrence: true,
  clinical: true,
},
```

This example enables neither public booking nor reminders. It does not change
tenancy. Calendar uses a private Fabric file in the current application or tenant
scope. Keep Calendar, SYSTEM, Jobs, workflow state and enabled evidence roots
on durable storage. **Existing Calendar owners** need an
[explicit preparation step](../backend/calendar/integrations.md#upgrade-an-existing-installation)
before switching from core to managed. Never reset an owner to bypass a refusal.
The [configuration reference](../backend/calendar/configuration.md) lists
the independent switches, limits and deployment requirements.

## 2. Give staff a real schedule

Mount the following inside the existing signed-in shell and its providers:

```tsx
import { ConnectedCalendarWorkspace } from '@zero/framework/calendar';

export default function SchedulePage() {
  return <ConnectedCalendarWorkspace displayTimeZone="America/New_York" />;
}
```

1. Use **Manage** as a scope manager to create the first calendar. Use
   `initialPanel="management"` on a separate setup route if desired.
2. Set the scheduling zone and [working hours](../backend/calendar/working-hours.md).
   Configure [locations](../backend/calendar/location-policies.md), types,
   buffers and staff grants before inviting visitors. A directory filter
   narrows what a person already has permission to see.
3. Check with a second staff account. Test busy-only, details and book/manage
   rights separately, including an appointment reserving a room and provider.
   Day and list can span calendars. Week and month focus on one at a time.
4. Use the [scoped API](../backend/calendar/facade.md) for custom screens.
   Read `client.calendar.capabilities.get()` to decide what to render.
   Never accept an actor or file path from a caller. Retire stale views when
   access changes and do not treat the last displayed availability as a hold.

## 3. Enable only the workflows the app needs

| Need | Integration |
| --- | --- |
| Repeat or change a visit | [Timed recurrence](../backend/calendar/recurrence.md), including exceptions, future changes and settlement |
| Cancellation reasons, check-in or lobby | [Lifecycle](../backend/calendar/lifecycle.md); stage and room are recorded staff actions |
| Appointment visible to a participant | [Native participants](../backend/calendar/participants.md); attaching a user is not an access grant |
| A visitor chooses an appointment | [Intake and proof](../backend/calendar/self-booking.md) and [booking form](../frontend/calendar/booking.md); the app delivers invitations privately |
| Notify eligible participants | [Reminder rules and recovery](../backend/calendar/integrations.md); a booking receipt is not proof of delivery |

Save a unique key and the original payload for each write. A timed-out write
is not a rollback. Look up the original receipt, distinguishing plan acceptance
from publication, and don't generate another key to make the error disappear.
Use the application's own policies for patient eligibility, referral approval,
telehealth links and other domain decisions. An AI suggestion is not authority
to reserve, disclose, change or cancel a visit.

## 4. Rehearse before shipping

Verify an empty start, competing holds, release and cancellation, scope changes,
live updates in two browsers and a restart with the **installed** package.
Exercise a daylight-saving boundary in the scheduling zone. Test the same
bundled entry you will deploy, retaining package dependencies and the fixed
actor entry. Check [operational state](../backend/calendar/integrations.md#manage-rules)
before retiring integrations. Changing a config flag is not a rollback:
if an old binary cannot read a prepared owner, recover the coordinated backup
and reconcile external sends separately. Never replay delivery based on a
missing local acknowledgment alone.
