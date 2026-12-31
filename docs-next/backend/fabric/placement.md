---
id: zero.fabric.placement
type: how-to
audience: [developer, agent, operator]
owner: fabric
status: draft
visibility: internal
system: fabric
feature: placement
maturity: supported
applies_to: ["2.20.3 base, unreleased Fabric WAL preset"]
modes: [single, multiple, shared-row, tenant-database, file, hot]
reviewed_against:
  package: "@zero/framework"
  version: "2.20.3"
  commit: "0a75e381c7e980ece0d8135995faae6ca4bf6a55"
  snapshot: dirty
  date: "2026-12-31"
  evidence_level: source-observed
---

# File, Hot And Hybrid Placement

[Fabric index](./index.md) · [Documentation index](../../index.md)

Placement selects execution/storage behavior for an opaque database ref.
It does not change Guardian permissions, realm schema or tenant identity.

## File And Hot

`placement: 'file'` is the default: file-backed SQLite with managed WAL and
optional read actors.
`placement: 'hot'` is bounded shorthand for RAM-active execution with
on-write durability and a 64 MiB per-database image limit.

Hot/on-write saves a complete image for each real write boundary. It can cost
more than file/WAL as images or write rates grow; workers do not make that
image publication incremental. File placement is the default for a reason.
Choose hot for a measured bounded working set, not to enable concurrent writes
inside one SQLite database. [Concurrency](./concurrency.md) separates worker
scheduling from storage cost.

For an explicit policy, `default` is required and `hot.maxBytes` is a positive
safe integer whenever hot is possible. The selector is synchronous; async
selectors and invalid results fail closed.

## Incremental writes with a warm cache

**Unreleased source option.** Verify the installed `@zero/framework/server`
export before using this helper. Existing settings are unchanged. For a first
comparison on 2.20.3, use `placement: 'file'` and `sqlite: { synchronous: 'FULL' }`
with the existing reader setting.

On a matching server and actor build, put this fragment into a multiple
topology. Keep the application's existing realm, private root, actor launch
and tenant isolation.

```ts
import { createFabricWalConfig } from '@zero/framework/server';

const storage = createFabricWalConfig({ writerCacheMiB: 32, mmapMiB: 64 });
export const databaseTopology = {
  ...existingMultipleTopology,
  ...storage,
  sqlite: { ...existingMultipleTopology.sqlite, ...storage.sqlite },
};
```

Every managed file has its own SQLite WAL. A transaction commits its changed
pages, including any receipts and tracked changes, with FULL synchronization.
SQLite checkpoints those pages back into that file when readers allow. An
active snapshot can delay progress. Leave the native WAL and shared-memory
files under SQLite's control.

Use `createFabricWalConfig()` for normal growth. It requests a 16 MiB writer
page cache and a 64 MiB mapping per active file. These are configuration
targets, with separate memory for read actors. Pass `readers: false` to omit
the reader processes. Strong reads always run on the writer.

Use `createFabricWalConfig({ workingSetMiB: 256 })` only if every database fits
with room for schema changes, receipts, history and growth. This limits the
main database to whole pages within 256 MiB, disables writer mmap, and uses
SQLite DBSTAT at open to warm the writer's page cache. Startup cost grows with
the live trees. A missing DBSTAT module or an oversized database prevents open.
An insert that would exceed the ceiling can fail with SQLite capacity exhaustion.
Budget separately for WAL growth, reader caches, process overhead and migration
backups. No pages are locked into RAM.

### Upgrade and rollback

1. Rehearse on isolated, populated copies. Measure peak memory across the
   maximum active databases, write volume, slow commits, recovery and cold opens.
2. Drain writes and stop all owners cleanly. Keep a verified recoverable backup
   including any outstanding WAL state. Preserve the same managed tenant root
   and database identities. This procedure covers Fabric tenant files only.
3. Update the server, actor bundle and any downstream durability declarations
   together. An OAuth adapter that accepts `fabricDurability` should receive
   `{ mode: storage.placement, synchronous: storage.sqlite.synchronous }` from
   this same policy. Older declarations of hot/on-write would describe the
   wrong storage mode.
4. Verify tenant isolation, stable identities, replay of an acknowledged
   operation using its original key, and both snapshot and strong reads.
   To revert, drain and stop again, verify the latest database fits the old
   image budget and schema, then reopen that state with the previous placement.
   Restoring an older snapshot would discard intervening commits.

## Hybrid Example

```ts
import { createNamedDatabaseRef } from '@zero/framework/server';
import type { AppDatabasePlacementConfig } from '@zero/framework/server';

const fastRef = createNamedDatabaseRef('fast-working-set');
export const placement = {
  default: 'file',
  select: ({ databaseRef }) => databaseRef === fastRef ? 'hot' : 'file',
  hot: { maxBytes: 32 * 1024 * 1024, durability: 'on-write' },
} satisfies AppDatabasePlacementConfig;
```

This is trusted deployment configuration, not a per-request callback. Selection
is pinned to the coordinator entry across replacement. Supplying any selector
requires a valid hot policy even if the author believes it only returns file.

## Hot Durability

- `on-write` (default): publish the configured recovery image at the managed
  write durability boundary.
- `periodic`: acknowledged writes may precede publication; a bounded cadence
  and fatal watchdog supervise snapshots.
- `final`: final lifecycle publication is the durability strategy; crash loss
  before that publication is an explicit operational tradeoff.

Periodic cadence defaults to 30000ms. Timeout is derived from cadence and
validated against exported portable minimum/maximum bounds. Cadence/timeout
options are valid only for periodic durability.

`maxBytes` is not a cap on entire process RSS. Recovery images, queues,
receipt results, native caches and other actors still consume resources.
No setting turns a private RAM image into a multi-process shared memory DB.

See [configuration](./configuration.md), [recovery](./recovery.md) and
[hot persistence](../persistence/hot-snapshots.md).
