---
id: zero.doctor.calendar
type: reference
audience: [developer, agent, operator]
owner: doctor
status: draft
visibility: internal
system: doctor
feature: calendar
maturity: experimental
---

# Calendar installation and retirement checks

[Doctor](./index.md) · [Existing SQLite databases](./infrastructure-inspection.md) · [Calendar](../../backend/calendar/index.md)

Calendar is opt-in. When disabled or omitted it contributes no findings or
Calendar file reads. A configuration-only report checks the scheduling timezone,
managed Jobs/Torrent dependencies and collisions with the reserved native Jobs.
It never calls application workflow registration callbacks, so workflow-name
collisions and executable graph readiness still require startup qualification.

## Inspecting existing owners

Use a **stopped installation** and pass the correct absolute project root:

```ts
const report = runPlatformDoctor(config, { projectRoot, usageAudit: false })
const calendar = report.findings.filter(f => f.code.startsWith('calendar.'))
```

This is a trusted host operation, not a tenant directory. An explicit project
root enables existing-file checks. A mismatched root suppresses them. Calendar
uses the existing SYSTEM inspection path. File-backed checks use immutable,
query-only reads after verifying the physical file, and refuse a nonempty WAL or
recovery journal. They recheck identity and modification stamps before returning.
Never delete a sidecar or discard a WAL to force inspection. Stop and checkpoint
through the owning service, then inspect again. Caller-supplied database handles
are not changed or closed.

The report examines at most 16 Calendar and 16 Jobs catalog entries, plus one
lookahead for each. It verifies binding, owner row, configured root, advertised
realm, migration ledger and declared schema; for a retained adoption journal it
also checks the original instance and file identity. It uses the native bounded
queries to inspect rule epochs, unresolved control and effect state, Jobs
registrations and source capacity. Persisted Torrent pins are checked separately.
Only aggregate evidence appears in findings. Partial coverage, unreadable files,
and missing proof require review; none imply an unused installation.

## Acting on findings

- `calendar.owners.preparation_required`: a genuine core 019 owner needs an
  explicit managed upgrade. Review the plan and backups before enabling
  `calendar.prepareExisting: true` **and** `migrate: true` for installation.
  Doctor never performs this operation.
- `calendar.adoption.interrupted`: resume setup with the same SYSTEM, physical
  files and authority. Do not rebind the owner or downgrade. A completed
  `calendar.adoption.applied` observation is evidence of that specific upgrade.
- `calendar.owners.unproved`, `calendar.adoption.invalid` or
  `calendar.owners.downgrade`: stop rollout and reconcile original identities,
  catalogs and files. Never edit a fingerprint to bypass a refusal.
- `calendar.activation.review`: reconcile missing, changed or removed active
  rules with their original operator receipts. Removing a rule from configuration
  does not retire it. Keep evidence-only ownership for retained generations.
- `calendar.retirement.outstanding`: review pending controls, dispatch,
  admissions and downstream work. Preserve request keys when the outcome is
  unknown. Do not start a second operation to stand in for a missing receipt.

Doctor does not acquire an authority fence or observe a transaction spanning the
files. It never certifies safe disable, physical drain, automatic intake,
notification delivery, or human attention. A matching schema, retired rule,
empty queue, or successful Doctor invocation cannot substitute for that proof.
