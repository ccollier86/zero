---
id: zero.persistence.wal
type: operations
audience: [developer, agent, operator]
owner: persistence
status: draft
visibility: internal
system: persistence
feature: wal
maturity: supported
applies_to: ["2.20.3 base and unreleased incremental storage changes"]
modes: [file, hot, ephemeral, Fabric-actor]
reviewed_against:
  package: "@zero/framework"
  version: "2.20.3"
  commit: "0a75e381c7e980ece0d8135995faae6ca4bf6a55"
  snapshot: dirty
  date: "2026-12-31"
  evidence_level: source-observed
---

# WAL And File Checkpoints

[Persistence index](./index.md) · [Documentation index](../../index.md)

File-mode SQLite uses WAL. Readers can retain snapshots while one
writer commits; writers on the same file still serialize. Multiple independent
Fabric files are independent writer domains.

Checkpointing moves WAL content toward the main database file. It is neither
a RAM snapshot nor an extra multiwriter implementation.

## Manager And Results

CheckpointManager defaults to a 60000 ms periodic interval and PASSIVE mode.
start/stop own its timer. checkpoint(mode?) accepts PASSIVE/FULL/RESTART/TRUNCATE
and returns SQLite counters busy/log/checkpointed.

A busy result is data from SQLite, not proof that every frame was checkpointed.
Choose blocking/truncating behavior with its lock/reader consequences in mind.
The composed file service requests TRUNCATE on close; ongoing app work should
already be drained before providers close.

The manager owns its temporary connection-cached query statement rather than
leaving a prepared read lock until garbage collection.

## Adaptive checkpoints

The new source option `adaptiveCheckpoint: true` adjusts optional PASSIVE
work on the existing writer. SQLite still controls commit synchronization
and automatic checkpoints. Use `synchronous: 'FULL'` for a synchronized WAL
commit. Scheduling never lowers that requirement.

On SQLite 3.51 and later, a timer samples `wal_checkpoint(NOOP)` counters.
Native Fabric commits coalesce wakeups around one second. Raw SQL gets the
ordinary periodic check. Empty backlogs skip the checkpoint. Under normal,
busy or critical load, optional work targets 25%, 50% or 75% of the automatic
threshold respectively. Age and low available space take precedence. Busy
readers get bounded exponential retry. A pinned reader can still delay WAL
reclamation. Older SQLite retains periodic PASSIVE work. Explicit operations
and the final TRUNCATE keep their contracts.

The controller uses local sync or checkpoint latency, available filesystem
space and, on Linux when readable, [kernel I/O stall time](https://docs.kernel.org/accounting/psi.html).
Missing samples expire. No write test or new daemon is needed. The signal is
advisory and shared kernel load can include unrelated work. Each owner
schedules locally with jitter. There is no global queue across processes.
The automatic checkpoint can still run in the committing thread.

### Optional working set

For a bounded standalone file with enough memory, try the following in a
disposable qualification first. Keep the real path under the existing owner's
control. [Fabric has its own topology helper](../fabric/placement.md#incremental-writes-with-a-warm-cache).

```ts
const db = {
  mode: 'file',
  path: './data/app.db',
  synchronous: 'FULL',
  adaptiveCheckpoint: true,
  walWorkingSetBytes: 128 * 1024 * 1024,
} as const;
```

The working set uses SQLite's pre-existing WAL and a private pager cache.
The optional size cap applies to the entire main file at whole-page granularity,
including free pages. The WAL, memory overhead, transient work and additional
reader processes are outside that cap. SQLite's DBSTAT module must be available.
Opening walks live b-trees, trading startup work for cached pages. OS residency
and hit rate are workload dependent. For growing files omit the cap. A
migration which raises the limit and grows past it fails before its success
receipt. Changing placement needs a stopped, verified handoff of the current
image and all live WAL state. A standalone HOT snapshot can have a different
path from its original source.

## Diagnostics

Calling `service.checkpoint?.diagnostics()` returns the last pending page count,
pressure band and optional checkpoint attempt count when adaptive scheduling
is active. It performs no synchronous sampling. The observation can be stale.

Successful/failed checkpoints use PERSISTENCE_SQL_CHECKPOINT_COMPLETED/FAILED
through app-local observability when supplied. Failure events omit SQL and
filesystem-bearing exception text. Periodic failures are observed without
crashing the timer owner; callers of an explicit checkpoint receive its failure.

Telemetry is best effort, not a checkpoint authority or a durable backup log.

## Verify

Use disposable file connections to test reader overlap, busy counters,
periodic stop and final checkpoint/close. Do not delete a live WAL to force
truncation; that is not a supported operational fix.

## Related Guides And Next Steps

- [Modes](./modes.md) separates WAL from hot persistence.
- [Connections](./connections.md) establishes file policy.
- [Lifecycle](./lifecycle.md) drains before final checkpoint.
