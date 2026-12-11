---
id: zero.frontend.calendar
type: reference
audience: [developer, agent]
owner: frontend-components
status: draft
visibility: internal
system: calendar
feature: frontend-components
maturity: experimental
applies_to: ["Managed Calendar (2.13.0 candidate; verify installed provenance)"]
modes: [browser]
---

# Calendar UI Components

[Frontend index](../index.md) · [Reusable components](../components/index.md)

## Choose a surface

- **Staff schedule:** use [ConnectedCalendarWorkspace](./connected-workspace.md)
  with the [managed service](../../backend/calendar/configuration.md). Day,
  week, month and the combined list share one authorized view.
- **Book an appointment:** use [self-booking](./booking.md) with a configured
  intake, not the local-state booking preview.
- **Custom presentation:** use individual editors, pickers and grid components
  below. They do not persist data unless wired to the scoped Calendar facade.

Earlier UI-only packages (including 2.11.0) do not include the scheduling service.
[Verify package support](../../backend/calendar/configuration.md#availability-in-normal-projects)
before enabling it.

## Connected workspace

The connected workspace accepts an explicit `displayTimeZone`, uses current
Guardian-scoped resources, and composes timed/all-day one-off create, atomic rich
update, lifecycle/cancellation, receipt reconciliation and authorized live pages.
The staff schedule includes geographic filtering, block management, working
hours, grants, location/type administration and conditional clinical progress
and timed series workflows. See [staff setup and exact limits](./connected-workspace.md)
and [self-booking and review](./booking.md).
Its default `CalendarAppointmentEditor` reuses the approved content through one
native async save/receipt owner. It preserves existing native
modal ownership, token anatomy and shared animations. It never loads demo users
or silently saves unavailable recurrence/clinical/invitee fields. The original
rich local `AppointmentEditor` stays synchronous; do not wire a Promise into it.
See the [facade and exact UI limits](../../backend/calendar/facade.md#browser-composition).
The [connected workspace guide](./connected-workspace.md) documents current type
selection, atomic participant edits, capability discovery, native modal ownership and
exact-request recovery.

### Discover enabled features

Mount the connected workspace under the application's existing ClientProvider,
ModalManager and TooltipProvider. Use `initialPanel="management"` to request a
setup route; omit it for the schedule. Both routes use the same current
`useCalendarCapabilities()` and resource grants. A prop cannot elevate access.

| Current discovery | Staff control |
| --- | --- |
| `createOwn`, `manage`, or a manageable calendar | **Manage** opens setup. Creation, per-calendar settings and scope administration have distinct checks. |
| Resource `allowed` rights | `details` selects a readable calendar; `book` admits booking controls. Managers can inspect direct grants through `useCalendarResourceGrants`, replace hours and create/move/cancel timed blocks using `useCalendarBlocks` for authorized reads. |
| `locationPolicies`, `overrideGrants` | Effective location assignments and independent overlap exception grants, respectively. Neither bypasses final booking policy. |
| `clinical` and the appointment's current clinical transitions | Review visit stage, appropriate lobby, attention and any required reason separately from confirmation/outcome. |
| `manage` and `recurrence` | Review a timed repeat, reconcile publication and change or cancel a single occurrence. The optional manager progress read reports an exclusive nominal through date, not guaranteed future availability. |
| `manage` and `selfBooking` | `CalendarBookingReviewPanel` in management. The separately composable `CalendarSelfBookingForm` is not the local `BookingPreview`. |
| `manage` and `reminders` | `CalendarOperationsPanel` inspects reminder rules and controls. It does not send a manual appointment reminder. |

Missing optional flags keep their controls unavailable. Watches share a scoped
commit signal in the connected workspace, not private query results. Membership,
per-resource access and current server admission remain authoritative.

### Booking, catalogs and visits

[All-day appointments](../../backend/calendar/all-day.md) use explicit authored
LocalDate intervals, `appointments.queryDates`/`watchDates` and
`useCalendarAppointmentDates`. The connected view renders separate all-day lanes,
month chips and agenda labels; it never converts them into viewer-midnight events.
The capability covers untyped appointments, not holds, blocks or recurring series.
The optional [appointment-overlap review](../../backend/calendar/overrides.md)
supports manual create/rich update only when independently enabled and granted on
every resulting resource. Review is readonly; explicit final confirmation/reason
and all hard booking policies still apply. Neither feature is updater-selected.

The new feature barrel exports browser-safe hooks/contracts/errors only; private
actors and Fabric ownership remain in the server implementation. The focused
calendar UI entry still owns `ConnectedCalendarWorkspace` and calendar CSS. The
optional site-wide theme candidate is not applied automatically.

Directory integration adds live `useCalendarResources` with location/region
facets, `useCalendarLocations`, `useCalendarLocation` and
`useCalendarResourceLocations`. The same current-scope watch/retirement machinery
backs catalogs and details; unchanged Guardian identity does not bypass domain
grant revocation. Filter replacement withdraws the old page before effect cleanup.
Use **Locations and regions** to filter calendars, and **Manage** for admitted
catalog or assignment changes. See [directory semantics](../../backend/calendar/facade.md#locations-regions-and-authorized-resource-filters).

The connected type catalog uses live `useCalendarAppointmentTypes`,
manager-only `useCalendarAppointmentType`, and `useCalendarResourceTypes` hooks.
Selected-resource type catalogs intersect current authorized policy, and old
pages retire on selection, client, scope or domain denial. Typed record DTOs
retain historical labels/defaults; untyped DTOs omit the optional binding. The
connected editor now selects native types and applies exact duration/buffer
defaults. The connected manager's type policies are independent of the rich demo's
local type picker; see [type semantics](../../backend/calendar/facade.md#appointment-types-and-booking-policy).

The visit-binding stage adds `useCalendarVisitLocations` plus the separately
composable `CalendarVisitFields`. The connected editor now persists explicit
Unspecified/In-person/Video/Phone choices through canonical appointment commands.
Location choices are the current all-resource booking intersection, not the entire
location catalog. Accepted historical location versions remain readable; an
unsubmitted choice no longer present on the authorized page is masked and cannot
be silently treated as accepted history. Dates/visit changes still require final
server admission. See [Visit modes and retained locations](../../backend/calendar/visits.md).
No attendee, lobby, presence or telehealth-provider state is implied.

Native participant selection uses `useCalendarParticipantDirectory`,
`useCalendarAppointmentParticipants`, `useCalendarHoldParticipants` and separately
composable `CalendarParticipantFields`. Native account references use explicit
Guardian eligibility, private manager-only projections and current names or
unavailable tombstones. The connected workspace uses native capability discovery
for creation and can atomically include changed participants in its rich update.
A separate participant-replacement dialog in details remains composable;
the rich demo's patient/contact/manual guests are not native account adapters.
See [native participant boundaries](../../backend/calendar/participants.md).

The private select wrapper now explicitly supplies its selected caption to the
native value slot, so the server-rendered field does not depend on portal item
effects just to display its selected text. This preserves native morphing and
does not establish a broader calendar SSR/loader contract.

Sources and the full composition guide are in
[`src/components/calendar/README.md`](../../../src/components/calendar/README.md).
The family has its own `components`, `models`, `hooks`, `recovered`, `styles`
and synthetic `test-support` subdirectories. Original recovered source and the
standalone interactive preview remain preserved separately.

## Imports and composition

In the 2.11.0 archive, `@zero/framework/calendar` and
`@zero/framework/components/calendar` resolve to the same focused entry. They
are not added to the broad frontend barrel. Older archives do not gain these
exports without an explicitly authorized application dependency update.

- `CalendarSchedule` composes multi-resource day, focused-provider week/month,
  and chronological multi-resource day-list views. Data and state are controlled.
- `CalendarToolbar`, `CalendarGrid`, `CalendarMonthGrid`, `CalendarAgenda`,
  `CalendarEventCard`, `MiniCalendar`, `CalendarSidebar`, `ScopePicker` and
  `ProviderSwitcher` are available independently.
- `AppointmentEditor`, `AppointmentDetails`, `CancelEventDialog`, invitee/type/
  repeat/time/date pickers and appearance/workflow/status parts retain the
  compact reviewed anatomy. Apps may compose those pieces into their own editors.
- `BookingSettingsPanel` and `BookingPreview` retain the reviewed self-scheduling
  UI and explicitly local example availability. They are not authoritative bookings.

The caller supplies admitted people, calendars, locations, scope state and
callbacks. Empty arrays never silently load demo identities. The preserved local
`AppointmentEditor` still uses the reviewed clinical type preset and a local
7 AM–7 PM display model. The connected editor above uses the native
managed catalog; it is a separate async/receipt contract.

## Shared modal, drawer and floating-surface behavior

Connected appointment details use
`appointments.watchTransitions`/`useCalendarAppointmentTransitions` to discover
currently permitted status changes. Selecting a change opens a native managed
review dialog; required reasons come from the current server policy. Every entry
point must use that same command boundary, not mutate the local preview's status.
See [Lifecycle and reasons](../../backend/calendar/lifecycle.md). A changed source
revision or policy requires review rather than silently rebasing the draft.
Unknown outcomes retain their original receipt identity, and an older acceptance
does not discard newer typing. For conditional visit progress and the current
Chromium test scope see [connected workspace](./connected-workspace.md).

Use the existing app-level [ModalManager](../modals/index.md) and TooltipProvider.
Do not mount another manager for the calendar. `CalendarModal` uses
`ControlledModal`; the filter drawer uses `ControlledDrawer` on the same owner.
Supply a real initiating element when available. Zero owns origin-aware default
entrance/exit, stacking, focus, backdrop, nested overlays and reduced motion.

Menus use native Zero DropdownMenu, selects use Morph Select, and popovers/date
pickers/tooltips use their corresponding native components. Their animation
timelines are not copied into this family. Calendar bodies keep their particular
layout and options. Close callbacks retire conditional owners after native exit,
not before it or after a hand-written delay.

`AppointmentWorkflowFields.onStatusChangeRequested` lets an app intercept a
transition before applying it, such as asking for a cancellation reason. The
reason dialog requires a reason by default and can be explicitly configured
otherwise. UI acceptance is not evidence that a server write or notification
completed. The current `AppointmentEditor.onSave` remains synchronous local UI
composition; it does not implement the separate `CalendarCoreEditor` async/receipt contract.

## Design tokens and future theme candidate

The family entry imports namespaced defaults. Component anatomy references
stored tokens for color, type, density, spacing, borders, radii, shadow and shared
motion roles. Density changes resize slots and event geometry together. Headers
and the time gutter stay pinned inside the bounded calendar viewport.

The optional `@zero/framework/calendar/theme.css` preserves the reviewed light
palette separately. `data-calendar-theme="studio"` opts a calendar scope in;
`data-zero-theme="calendar-studio"` explicitly applies its candidate mapping to
Zero app-wide semantic tokens. Importing the CSS alone does not switch an app.
**Do not change an existing public or authenticated app theme without approval.**

The candidate is light-only. Dark-theme candidate and site-wide adoption need
their own visual qualification. Available glyphs use Zero's icon pack; a small
attributed local fallback retains only shapes absent from its registry.

## Qualification and remaining work

The isolated Chromium preview of the released local-state family exercises native
manager opening/closing, nested Escape, draft preservation, invitees, exact typed
times, reason-before-cancel,
multi-provider list, empty selection, token-driven geometry, booking entry states,
and reduced-motion mobile drawer/dialog behavior. Focused model/contract tests
and TypeScript checks supplement—not replace—those browser checks. That historical
preview does not qualify the newer connected workspace or its backend flows.

For actual browser, actor, storage and deployment checks, read the [qualification notes](../../backend/calendar/qualification.md). External calendar synchronization, telehealth calls and a resource timeline/Gantt view are not provided by this workspace.
