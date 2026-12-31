---
id: zero.storage.blobs
type: how-to
audience: [developer, agent, operator]
owner: storage
status: draft
visibility: internal
system: storage
feature: blobs
maturity: supported
applies_to: ["2.1.1 source; new documentation under review"]
modes: [single, multi, application, organization, personal, shared-cas]
reviewed_against:
  package: "@zero/framework"
  version: "2.1.1"
  commit: "a3a5f726768dac890f241a3899c0a1acb66265d9"
  snapshot: clean
  date: "2026-10-05"
  evidence_level: source-observed
---

# Content-Addressed Publication And Cleanup

[Storage index](./index.md) · [Documentation index](../../index.md)

Byte publication and SQLite metadata commit are different operations.
Storage coordinates them with publication receipts, reference counts,
leases and bounded reconciliation rather than assuming a successful stream
automatically means an object record committed.

For [cloud drives](./cloud-drives.md) in 2.19.0, each write gets an opaque
generation. After digest and readback verification the object references
that exact version. Copies can share a reference. Cleanup waits for the last
reference and current reader leases before deleting that generation. Read
[provider recovery](./cloud-drives.md#provider-setup-and-recovery) when a
remote delete is pending. The local checksum lifecycle follows.

## Upload

The adapter validates streams/size and publishes bytes under their checksum.
The engine admits current quota/authority/lifecycle, commits logical metadata
and references, then settles the publication receipt.
A failure before metadata acceptance must not orphan an invisible successful
object or prematurely claim its upload succeeded.

Pending durable publications survive the supported local restart boundary and
are reconciled against actual references. Do not delete an existing shared blob
merely because a later upload of the same bytes failed.

## References And Deletion

Object copy/overwrite/delete adjusts references in the metadata transaction.
Zero-reference physical cleanup validates durable leases and current state under
SQLite's writer lock, invoking removeBlobSync without yielding between the
fence and deletion.

Asynchronous external deletion alone cannot provide that shared-CAS fence.
Use the [required adapter contract](./adapters.md), not an unsafe cleanup callback.

## Bounded Work

Cleanup/reconciliation uses bounded batches, cursors, retryable jobs and
maintenance wakeups. Operational success means actual metadata/publication
outcomes, not a fire-and-forget Promise.

The incremental I/O source branch paces automatic local retries for retained
zero-reference rows. Under load each pass shrinks from 32 attempts with four
slots to eight with two, or two with one when pressure is critical. The cursor
advances through each selected page. If cleanup passes overlap, they recheck
the cursor after sampling pressure and skip checksums already under retry in
that instance. Low free space keeps the normal reclaim
budget. Local staging and removal sync times inform this decision. Cloud
request time has no effect on the local disk signal. Explicit cleanup limits,
publication recovery, required syncs and lease checks stay in effect.

Equal bytes can remain because another logical object still references them.
Deletion of one drive is not permission to wipe the whole storage root.
Publication journals/refcounts are internal system state; clients do not edit
them directly.

See [objects](./objects.md), [Studio lifecycle](./studio-lifecycle.md),
[errors](./errors.md) and [composition](./composition.md).
