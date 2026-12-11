---
id: zero.backend.calendar.configuration
type: reference
audience: [developer, agent, operator]
owner: calendar
status: draft
visibility: internal
system: calendar
feature: managed-core-configuration
maturity: experimental
---

# Calendar configuration and adoption

[Calendar index](./index.md) · [Facade](./facade.md)

## Availability in normal projects

Check the installed archive, not a checkout in another folder. A UI-only package
does not provide the managed server. Verify the pinned commit, the exports
`@zero/framework/calendar/server` and `@zero/framework/calendar/client`,
and the Calendar [Doctor plan](../../cli/doctor/calendar.md). Updating a package
does not opt an application into scheduling or automatically migrate a live owner.

| Requirement | Choose |
| --- | --- |
| Run a process-local cron handler | [Scheduler](../scheduler/index.md), not a recurring appointment |
| Admit durable tasks and wait/retry through restart | [Jobs](../scheduler/durable-jobs.md) and [Torrent](../torrent/index.md) |
| Reserve one or more people, rooms or equipment | Calendar core, Guardian and an explicit scheduling zone |
| Repeats, check-in, self-service or native reminders | Managed Calendar with Jobs and Torrent below |

## Basic declaration

```ts
// zero.config.ts — alongside the application's existing configuration
calendar: {
  timezone: 'America/New_York',
  // createOwn: 'user',
  // manage: 'admin',
}
```

Omission/false is entirely inert: no calendar routes, owner catalog, private files,
actors, timers or subscriptions. Retained state is never deleted on disablement.
The shorthand `calendar: true` requires explicit timezone setup before operations;
it does not guess the host or browser timezone. Explicit `auth: false` plus enabled
calendar is rejected. With auth omitted, managed composition uses its normal
Guardian default. One-off calendar does not require or override disabled Jobs,
Torrent, workers, email, messaging, Storage, AI or providers.

| Setting | Current default / boundary |
| --- | --- |
| `rootDirectory` | `data/zero.calendar`, private and relative to the captured project root |
| `timezone` | `null`: setup required; explicit runtime-supported IANA name required |
| `createOwn` | Authenticated `user`; `false` explicitly denies own creation |
| `manage` | Single tenant: `admin`; multi tenant: `tenant.members:manage` |
| `maxRangeDays` | 31; configurable 1–31 days per query |
| `maxPageSize` | 100; configurable 1–100, resource pages normally 25 |
| `maxResources` | 16 selected resources per query/booking; configurable 1–16 |
| `maxParticipants` | 100 references; configurable 1–100 for new bindings |
| `participants` | false; opt-in `{ userEligibility: AccessRequirement }` offline-provable native Guardian rule |
| `overrides` | false; opt-in `appointment-overlap-v1` with explicit independent `use` and `manageGrants` Guardian requirements plus per-resource grants |
| `maxActiveDatabases` | 4; configurable 1–64 active private domains |
| `maxDatabaseFiles` | 1,000; configurable up to 10,000 and not below active-domain limit |
| `clinical` | false; separate check-in, lobby and attention controls for eligible visits |
| `recurrence` | false; `true` or [bounded planning policy](./recurrence.md) |
| `selfBooking` | false; [explicit intake rules](./self-booking.md), no public calendar listing |
| `reminders` | false; [in-app rules or evidence-only](./integrations.md#enable-in-app-reminders) |
| `prepareExisting` | off; [explicit core-to-managed adoption only](./integrations.md#upgrade-an-existing-installation) |

Policies use the existing Guardian authorization language, not a new calendar
role registry. Management requires an actual role, configured permission or
trusted policy property; mere authentication is not enough. `createOwn: false`
is a calendar deny sentinel, not Guardian's public-access scalar. A resource's
separate current per-user grants control busy/detail/book/manage rights. A
resource owner has those rights; booking alone grants no private details or
cancellation authority. Calendar filtering and hidden controls confer no access.

The separately configured [appointment-overlap exception](./overrides.md) does
not inherit owner/admin/manage privileges. Grant additions use an independent
finalized current-scope Guardian account projection, not the attendee rule.
Disabled exceptions leave ordinary booking and original receipt reconciliation
unchanged; blocks, live holds and every other hard booking rule remain enforced.

Doctor reports incomplete timezone setup and declared core capabilities without
opening a calendar file or starting an actor. Its configuration finding is not
operational health, domain inspection or release qualification. Invalid policies,
placement overlap and unsupported enablement fail normal configuration admission.

## Managed declaration

```ts
// zero.config.ts — these three properties are siblings.
jobs: true,
workflows: {},
calendar: {
  timezone: 'America/New_York',
  manage: 'admin',              // replace with the intended scoped Guardian rule
  createOwn: false,             // optional: staff set up all calendars
  recurrence: true,
  clinical: true,               // omit for ordinary appointments
},
```

Any of `recurrence`, `clinical`, `selfBooking` or `reminders` selects the managed
profile. Supply a zone, enable Jobs and leave Torrent available. Enabling one
does **not** authorize another. Add [participants](./participants.md) before
recipient-based reminders or self-booking. Set up resources, types, hours and
grants through the [scoped facade](./facade.md), then bind the real IDs to an
[intake](./self-booking.md). Avoid a circular bootstrap: enable the managed
profile and create the catalog first, or explicitly prepare an existing core.
No AI, third-party provider, application scheduler plugin or additional server
is needed.

For an existing core, stop writes, take a recoverable backup, and run the
[offline inspection](../../cli/doctor/calendar.md). Follow the
[owner preparation procedure](./integrations.md#upgrade-an-existing-installation)
with explicit `migrate: true` and `calendar.prepareExisting: true` on the
setup run only. Remove the setup flag after verification. Dropping back to
a core-only configuration cannot reinterpret a managed file. Disabling Calendar
does not settle or erase outstanding Jobs or deliveries; inventory and retire
rules first and retain all evidence stores together.

## Placement and startup

SYSTEM holds the conditional `_calendar_owners` catalog, wake metadata and any adoption journal, not appointments.
Each application/tenant scope's resource, reservation, revision and receipt data
lives in its own file-backed Fabric domain. An opaque owner identity and root/
realm fingerprints prevent reinterpreting unrelated or missing retained files as
a fresh calendar. Established files are opened existing-only. First writes may
provision only through a currently permitted resource creator or a scope-manager
location/type creation; reads never
create a domain. Owner catalog installation requires the ordinary explicit
migration permission (or ephemeral test storage). Incompatible metadata is not
rewritten, dropped or relabeled.

The source branch also admits a separate `(established,id)` discovery index on
that catalog. A canonical older table without the index is not corrupt, but
read-only `migrate:false` startup does not create it implicitly: perform the
ordinary explicit metadata upgrade. A conflicting retained index is rejected,
never overwritten. Bounded integration discovery reads SYSTEM metadata only;
it does not authorize opening a domain or repair an old/missing physical owner.

Lexical and canonical preflight reject overlap with app/SYSTEM DBs, application
Fabric, Storage, app/assets/generated paths and configured or known default
logging/blog/messaging/Jobs roots. Historical custom placement of an absent
feature cannot be inferred: preserve and inventory that state during adoption.

The coordinator has bounded per-domain/global queues, active-owner ceilings,
file-backed readers and short authority-protected writes. It holds no SQL
transaction across an AI/provider call. The dedicated actor uses a fixed entry,
empty inherited environment and `--no-env-file`, never the main application entry.
Shutdown aborts admitted service work, drains it and the logging source, then
closes the coordinator. It never removes domain data.

The official JavaScript build preserves canonical migration source identity so
the bundled parent and retained installed-source actor agree. The matching
package source/dependencies must remain installed beside the JS bundle, as with
the existing Jobs deployment boundary. A compiled application executable is not
a Bun interpreter: default compiled launch fails closed. Compiled calendar
deployment and custom actor launch are not qualified public managed options.

## Existing-project checklist

1. Verify the exact Calendar-capable archive selected by normal `zero-update`.
2. Keep the existing application topology, IDs, Storage, workflows, audit custody
   and public/authenticated themes unchanged. Use a feature branch and synthetic
   rehearsal first; no reconversion or account recreation is part of enablement.
3. Inventory private placements and back up retained state using the app's
   existing approved procedure. Review exact package identity, not version alone.
4. Declare calendar/timezone/Guardian policy. Apply additive metadata using the
   normal migration path, not copied SQL or a private framework import.
5. Create real resources through the scoped facade and assign grants deliberately.
   Owners/grantees are opaque existing identity references; this core does not
   create accounts. Booking invitations are a separate scoped capability. The optional [native participant directory](./participants.md)
   uses a separate explicit trusted subject policy and scope-manager admission.
   Optional appointment types/policies use the same managed scope. Catalog/policy
   editing requires scope management; restrictive policy does not cancel existing
   appointments or let a provider owner bypass type requirements.
6. Add the connected workspace inside existing Client/AppProvider and native
   modal/tooltip providers. Test permissions, conflicts, hard refresh/reconnect,
   revocation and unknown outcomes on the actual installed archive.
7. Authorize application rollout separately. Framework tests never authorize it.
