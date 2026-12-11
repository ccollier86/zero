---
id: zero.backend.calendar
type: index
audience: [developer, agent, operator]
owner: calendar
status: draft
visibility: internal
system: calendar
feature: managed-core
maturity: experimental
applies_to: ["Managed Calendar source and matching installed packages"]
---

# Managed calendar core

[Backend index](../index.md) · [Frontend composition](../../frontend/calendar/index.md) ·
[Full integration plan](../../_work/calendar-integration-plan.md)

Calendar owns bookings. Guardian decides who can act; Fabric stores a private
file per application or tenant; Jobs and Torrent run opted-in background work.
A client never selects another tenant or supplies a server command. A page can
mount the [connected workspace](../../frontend/calendar/index.md) or compose
the same [facade](./facade.md) into its own UI.

## Start here

- [Add scheduling to an app](../../guides/calendar.md): profile choice, first setup,
  connected controls and an end-to-end adoption checklist.

- [Configuration and adoption](./configuration.md): installed-package
  availability, new/existing-project adoption, enable/disable, placement,
  permissions, actor lifecycle and the existing-project boundary.
- [Facade and booking semantics](./facade.md): resources, grants, appointments,
  authenticated holds, locations/resource facets, appointment types/policies,
  bounded queries, live projections and uncertain outcomes.
- [All-day appointments](./all-day.md): authored LocalDate intervals, explicit
  kind conversion, frozen history, date queries/live views and migration limits.
- [Lifecycle and required reasons](./lifecycle.md): optional richer outcomes,
  server-supplied transitions, private reasons and canonical cancellation.
- [Visit modes and retained locations](./visits.md): optional location/version
  bindings, current assignment compatibility, hold transfer and selector privacy.
- [Effective location policies](./location-policies.md): explicit all-time versus
  date-effective resource assignments, whole-occupancy checks and private live discovery.
- [Reviewed appointment overlaps](./overrides.md): independent all-resource grants,
  zero-write review, explicit reasons and exact atomic exception admission.
- [Native account participants](./participants.md): explicit Guardian eligibility,
  private bindings, exact hold transfer, live names/tombstones and reusable picker.
- [Weekly working hours](./working-hours.md): finite local-date coverage, explicit
  exceptions, frozen UTC policy snapshots and compatible legacy format handling.
- [Recurring visits](./recurrence.md): publication, exceptions, conflicts and recovery.
- [Self-booking](./self-booking.md): intake, invitation proof and capacity review.
- [Notifications and operations](./integrations.md): setup, upgrade, rule retirement and Jobs/Torrent.
- [Offline Doctor](../../cli/doctor/calendar.md): inspect without migrating.
- [Qualification and remaining gates](./qualification.md): current source review,
  private recurring stop/replacement evidence, completed checks and explicitly
  unexecuted physical/deployment scenarios.
- [Frontend composition](../../frontend/calendar/index.md): connected core versus
  the preserved, richer local editor and self-booking previews.

## Implemented, and deliberately not implied

The core supports person/room/equipment calendars, private scoped resources,
separate busy/detail/book/manage rights, one-off confirmed appointments, exact
UTC instants with explicit IANA scheduling zones, before/after appointment buffers,
versioned explicit availability windows, private one-off blocks, authenticated
short-lived holds, capacity-one conflicts, revision-controlled reschedule/cancel
and safe receipts. Appointment, block and hold reservations share the private
scope database and conflict decision; all selected resources commit or roll back
together. A browser cannot select
the actor, tenant, database or creation ID.

Single-tenant applications retain an application-scoped calendar domain;
multi-tenant applications get a private domain per currently admitted tenant.
Enabling calendar does not convert the app's data topology or change its theme.

Availability now supports an explicit UTC policy or a separate versioned weekly-local
source with finite coverage and date overrides. The latter freezes UTC windows at
policy write; it is not an automatic horizon or slot-offer API. The legacy facade
cannot silently overwrite weekly policy. See the working-hours guide above.
Policy changes preserve existing appointments. New bookings and UTC-occupancy
changes must fit the current policy, including appointment buffers. Blocks need
current manage rights on every resource and reject existing live occupancy;
creating a block never cancels another record. Busy reads combine appointments,
blocks and unexpired holds without exposing private titles, target IDs or kinds.

Authenticated holds reserve fixed resources and buffered UTC occupancy with a
trusted server expiry: requested TTL defaults to 300 seconds, is limited to
1–900 seconds and is clipped to a strictly future start. Fixed live quotas are
16 per principal and 1,000 per scope; retained holds have a separate 100,000-row
budget and share the 200,000 global receipt budget. Reads/releases require the
exact principal/user with current all-resource book rights, or all-resource
manage. Only the exact original subject can confirm, with the hold revision and
all captured resource revisions still current. Confirmation atomically creates
an ordinary appointment and consumes the hold, returning `appointment.created`
for the new appointment ID. Expiry is evaluated without an idle mutation or
cleanup timer; expired history consumes neither occupancy nor live quota.
Unknown outcomes retain the original key; replay after expiry is not renewal.

Versioned locations and resource assignments now support authorized directory
facets. Location/region filters narrow current resource grants; they cannot grant
access or serve as clinical credentials. The separate effective-location policy
can constrain scheduling across the entire buffered occupied interval. Global scope managers edit
the catalog; resource managers replace only their own managed assignments using
currently visible locations. Historical labels/assignments remain retained.
Directory and location-detail hooks update reactively and retire revoked data.
Effective policies are explicit; existing static assignments stay all-time until
replaced. Legacy replacement cannot silently flatten effective policy. See the
effective location guide above; directory facets alone never establish eligibility.
Use [staff management](../../frontend/calendar/connected-workspace.md) for
location assignments, filters, grants and working hours.

Appointments and holds can now explicitly bind an in-person location version or
a phone/video mode. New/relevant changed bookings check current all-resource
assignment compatibility; retained snapshots preserve historical labels/regions.
The connected one-off editor includes a native mode/location picker. This does not
create telehealth connections or check medical eligibility. Optional
[clinical progress](./lifecycle.md#visit-progress-and-waiting-rooms) records
staff-reported arrival, including office and virtual waiting rooms.

Versioned appointment types now supply exact duration/buffer defaults and per-resource
unrestricted/optional/required policies. Typed appointments/holds retain their
historical catalog generation. New/time-changed bookings and hold confirmation
freshly check policy; older accepted records are not relabelled or cancelled.
Catalog and policy editing requires scope management, not provider ownership.
The connected editor now selects these types and applies exact duration/buffer
defaults; catalog and assignment changes remain separate management actions.

The optional versioned lifecycle policy now supports unconfirmed, completed and
no-show outcomes in addition to normal confirmation/cancellation. Server-supplied
actions and required reasons are enforced through both new transitions and the
legacy cancel API. Completed/no-show are terminal and retain occupancy; only
cancellation releases reservations. The connected workspace uses native managed
review/reason dialogs and shows effective outcomes. Opt into [clinical progress](./lifecycle.md#visit-progress-and-waiting-rooms)
for check-in, lobby, triage, in-session and attention.

Untyped all-day appointments now have explicit authored LocalDate intervals,
atomic kind conversion, frozen accepted boundaries and indexed date queries/live
views; see the all-day guide. Holds and blocks remain timed-only.

Manual create/rich update can now explicitly review appointment overlaps when
independently enabled and granted on every resource. All hard policies still
apply; ordinary management is not exception authority. The connected editor uses
the existing one mutation owner and private reason confirmation. See the override
guide for replay, expiry, revocation and storage boundaries.

The basic profile needs no Jobs service. The optional [managed profile](./configuration.md#managed-declaration)
adds the configured capabilities. Calendar does not infer physical attendance,
supply a video room, automatically extend working-hours policy, or run AI.
Native/mobile bearer and API-key scheduling are not supported.

## Reactive and audit boundaries

The scoped facade supports authorized live appointment, block and hold ranges,
resource/location/type catalogs and details, plus resource availability and type
policies. They share the native commit-invalidation,
bounded quiet authority checks, private SSE/backpressure and SDK-retirement
machinery. The connected workspace still exposes only its documented appointment
controls; adding live backend APIs does not silently enable the richer demo's
unimplemented editor fields.

The Fabric owner emits payload-free invalidations after actual commits. The
service re-queries under current authority before publishing. Idle authority
checks do not emit synthetic row changes, writes or semantic audit entries.
Slow SSE readers retain only dirty flags; a later publication requires a fresh
authorized query. Terminal read denial retires private presentation. A quiet
lease-expiry read can publish a changed hold page with `invalidated:false`,
without writing an expiry row or claiming a source event.

When core Logging is enabled, accepted resource/location/grant/availability/appointment/block/hold
transitions append semantic evidence in the source transaction and drain through the existing
supervised logging worker. Rollback or outbox pressure rolls back the source
operation. No-op and receipt replay do not emit false changes. Evidence contains
opaque target identity and bounded sequence/revision/resource-count/location-count/active/status facts,
not appointment/block titles, hold scheduling/subject data, times, labels, grantee
values or clinical content. Hold acquired/released/confirmed are distinct facts;
idle expiry is not an audited transition.
Logging disabled remains disabled; calendar does not install another logger.

For configured notifications, separate booking, scheduling handoff,
notification effect and read state. See [delivery and retirement](./integrations.md).

### Existing storage and retired integration rules

Calendar now supplies Fabric's native cold-open admission contract. Established
current ownership metadata requires a read-only physical owner, migration-ledger
and declared-schema proof before writable actor preparation. Explicit setup can
prepare an older realm only after proving its existing owner; only a staged new
owner can admit a missing owner row. The parent and each replacement actor bind
the same detached contract and proof. The default behavior of other Fabric
consumers is unchanged unless they opt into this contract.

This checks declared schema and available native invariants, not arbitrary
migration-created trigger/view equivalence. The same-lease owner and current
authority checks remain required for each operation.

An explicitly retired integration rule no longer blocks unrelated appointments
or revives from stale configuration. Removing an active rule still requires
operator review before new capture; original accepted/unknown Jobs receipts,
retirement and cancellation evidence continue through their original identities.
An empty rule catalog can therefore support evidence-only recovery without
pretending removal is retirement. Fresh observation admission separately checks
the configured policy and native workflow pin; accepted facts keep an independent
settlement lifetime. The [manager view](./integrations.md#manage-rules)
reports current observations. A green read is not a safe-disable certificate.

## Qualification boundary

See the [evidence and remaining gates](./qualification.md) for tested profiles,
and verify the exact installed package before adoption. The design plan records
historical checkpoints, not the supported application API.
