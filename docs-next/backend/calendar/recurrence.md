---
id: zero.backend.calendar.recurrence
type: reference
audience: [developer, agent, operator]
owner: calendar
status: draft
visibility: internal
system: calendar
feature: recurrence
maturity: experimental
---

# Recurring appointments

[Calendar](./index.md) · [Setup](./configuration.md#managed-declaration) · [Workspace](../../frontend/calendar/connected-workspace.md) · [Operations](./integrations.md)

Use a recurring series for an appointment at a **local wall time**. Use a
[Job](../scheduler/durable-jobs.md) for a scheduled task. A recurring visit is
not a cron expression, a client loop or a precomputed list of UTC timestamps.

## Start a series

Enable `jobs: true`, `workflows: {}` and a Calendar timezone with
`recurrence: true`. In a Guardian session with Calendar management rights,
create a resource first. Use the same request-scoped `zero.calendar` or
signed-in `client.calendar` facade as for a one-off booking. Keep the request
key with the exact input **before** sending.

```ts
const intentKey = crypto.randomUUID();
const plan = await calendar.series.create({
  kind: 'timed-series-v1',
  recurrence: {
    kind: 'timed-local-v1', localStart: '2031-01-06T09:00:00.000',
    timeZone: 'America/New_York', fold: 'earlier', durationMilliseconds: 1_800_000,
    rule: { frequency: 'weekly', weekdays: [1], interval: 1, end: { kind: 'after', count: 12 } },
  },
  template: {
    title: 'Weekly check-in', resourceIds: [provider.id], participants: [],
    appointmentType: null, visit: null, bufferBeforeMinutes: 5, bufferAfterMinutes: 10,
  },
}, { idempotencyKey: intentKey });
const id = plan.acceptance.seriesId;
const current = await calendar.series.get(id);
```

The initial local start must match the rule. Choose `earlier` or `later` for
a repeated wall time. Nonexistent recurrences and impossible civil dates are
skipped, not shifted. Duration is elapsed time even across offset changes.
Sunday is 0. Other rules are daily, monthly (day or ordinal weekday) and yearly.
End with `never`, an inclusive `on` date or an `after` count. All-day intervals
are a separate [one-off contract](./all-day.md).

**Accepted is not booked.** Only a `published` window has selected children.
Use `series.receipt(intentKey)` after a lost response, and keep the original
key for the identical request. A missing receipt is not proof of rollback.
`preparing` is not usable capacity; `blocked`, `aborted`, `expired` and
`retired` are not successful publication. Never manufacture matching
appointments or assume that stopping a background run cancels a visit.

## Change one occurrence

Read the occurrence from `appointments.query` or `appointments.get`. Its
`series.nominalKey` is the original local identity even if the visit moved.
Use the current child revision and a fresh key for the new **intent**:

```ts
const cancel = { operation: 'cancel', appointmentId: row.id,
  expectedChildRevision: row.revision, reason: 'Schedule change' } as const;
const options = { idempotencyKey: crypto.randomUUID() };
await calendar.series.editOne(cancel, options);
// After uncertain delivery: await calendar.series.reconcile(cancel, options).
```

For `replace`, pass a complete new template (title, resources, typed visit or
null and participants) and explicit timed interval including both buffers.
Admission verifies the selected child, co-resources, current booking policies
and any additional participants. Do not use ordinary reschedule, cancel or
participant writes for a series child. Do not emulate a whole-series edit by
iterating over a page of children.

## Replace future visits without rewriting history

Use `reviewChange` and `change` as a pair. Review is read-only. Present the
affected count and exceptions to the manager **before** asking for confirmation.
For the suffix starting at the selected visit:

```ts
const selection = {
  seriesId: row.series.seriesId, scope: 'following',
  appointmentId: row.id, exceptions: 'reject',
} as const;
const review = await calendar.series.reviewChange(selection);
// Stop here to show the review. A new repeat count starts at the new localStart.
if (review.exceptions === 0 && confirmedByManager) {
  const replacement = await calendar.series.change(review, newSeries, {
    idempotencyKey: retainedChangeKey,
  });
  // Reconcile with series.receipt(retainedChangeKey) if the reply is lost.
}
```

- Use `scope: 'unstarted'` without `appointmentId` for all remaining visits.
  The cut follows **original nominal order**, not the start of a moved visit.
  Earlier visits stay put. A mixed suffix that would touch a started visit is
  refused. The review covers up to 512 selected occurrences; the future rule
  also changes beyond that published window. The count is not a lifetime total.
- If the review includes moved or cancelled visits, do not blindly continue.
  Only after the manager elects to replace them, request a **fresh** review
  with `exceptions: 'replace'` and confirm the new count. Cancelled slots can
  become bookings under the new rule. There is no implicit exception copy.
- Supply the entire successor template, including participants, type, buffers,
  resources and visit. The old series remains in effect until publication.
  Booking conflicts, a competing edit, a frontier advancing, or an occurrence
  starting can prevent the switch. An enrolled window must settle first.
  A stale review requires a new decision, not a loop of child mutations.
- The source and occurrence IDs change on the replaced side. Requery the
  authorized range; use `series.get(id).successor` or `.predecessor` on the
  resolved source to follow a committed cut. Each link has `seriesId` and
  `nominalKey`. Older receipts continue to describe the original acceptance.

## Extension and conflicts

`true` means `{ windowDays: 28, leadMs: 604800000, ttlMs: 3600000, retryMs: 30000 }`.
A window is 1–31 nominal days. The lead is 1 second–31 days, the bounded work
lifetime is 1 second–1 day, and the scheduler retry interval is 1–60,000 ms.
Prefer a lead shorter than the window. Calendar owns the publication, Jobs
owns durable handoff, and Torrent owns the attempt. A retry of one layer must
not be mistaken for acceptance by another.

No returned appointment in a date range does **not** prove that the time is
free. The writer checks live reservations, holds, blocks, current exceptions,
unfinished claims and future recurring obligations on the requested resources.
Outside a published window it qualifies the bounded time span with buffers and
time-zone offsets. Incomplete qualification blocks the operation. Coverage
does not extend [working hours](./working-hours.md) or override a hard rule.

## Review and recovery

A scoped manager can read `calendar.series.horizons?.get(id)` for current
progress or supply `{ runId }` to inspect a particular attempt. An exclusive
nominal frontier is not a UTC guarantee. Calendar, Jobs and Torrent evidence
are observed separately.

1. To stop an extension, review its exact run ID, enrollment revision and run
   revision (null if no run exists). Call `stop(id, runId, { expectedEnrollmentRevision,
   expectedRunRevision, idempotencyKey })`. Reconcile an interrupted response
   with `stopReceipt(key)`.
2. `status(id, runId)` reads durable progress. `reconcile(id, runId)` checks
   remaining work. Cancellation of a schedule alone is not a drained worker.
3. Retry only through `redrive` with the previous run ID, series ID, exact
   expected enrollment revision and the native settlement certificate digest.
   Reconcile with `redriveReceipt(key)`. An accepted dispatch is not a published
   replacement. With no certificate or an unknown outcome, retain the evidence
   for review; never synthesize proof or assign a new identity.
