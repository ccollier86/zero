---
id: zero.kv.durability
type: reference
audience: [developer, agent, operator]
owner: kv
status: draft
visibility: internal
system: kv
feature: journal-checkpoint-recovery
maturity: supported
applies_to: ["Source changes on top of 2.20.3, verify installed archive before use"]
modes: [managed-server, standalone-server]
reviewed_against:
  package: "@zero/framework"
  version: "2.20.3"
  commit: "0a75e381c7e980ece0d8135995faae6ca4bf6a55"
  snapshot: dirty
  date: "2026-12-31"
  evidence_level: source-observed
---

# KV Durability, Checkpoints And Recovery

[KV index](./index.md) · [Documentation index](../../index.md)

Writes append before applying to live memory. A successful promise satisfies
the selected durability condition; increasing durability does not replace the
atomic decision boundary documented in [concurrency](./concurrency.md).

| Mode | Successful-write condition |
| --- | --- |
| memory | Apply in memory. A service-created RAM journal retains only sequence state. There is no disk recovery. |
| everysec (default) | Append accepted, memory applied. Periodic fsync normally runs every 1000 ms. Crash may lose not-yet-synced writes. |
| always | Journal bytes and initial required directory namespace durability synced before write acceptance/apply. |

Graceful flush/stop improves final persistence; it does not retroactively make
everysec acknowledgment equal to always under sudden power failure.
Filesystem/runtime guarantees still govern physical durability.

## Grouped append in this source revision

The default service can write up to 64 ready records together, splitting
encoded groups at 256 KiB. A larger individual value travels alone. No
batching timer is added. A flush seals the open group. In `always` mode
each group shares the same file sync, and the initial directory sync must
also succeed before acceptance. Each record keeps its own sequence, result
and per-key admission. A group carries independent mutations and can leave
a recoverable prefix if the process exits mid-write.

This revision draws on the ordering in Redis 8.12.2's
[append sync](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/aof.c#L1503-L1646)
and [publication before cleanup](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/aof.c#L3760-L3788).
Zero retains its own JSONL records, recovery rules and strict error handling.
The built-in durable journal checks file identity and expected length at
write boundaries. Missing or replaced active history fences new writes.
Keep a single owner and do not rotate a live journal externally. These checks
cannot prove the integrity of every preceding byte.

## Checkpoint

Default files are journal.jsonl and checkpoint.json under baseDir.
Checkpoint covers ordered applied sequence and live entries, after journaled
expiry pruning. Serialization/round-trip validation occurs before replacing
the last known-good checkpoint via same-directory atomic rename/fsync.
A failed replacement does not delete the previous checkpoint.

A checkpoint is single-flight. Admitted mutation work waits at its barrier.
A full checkpoint still costs time and memory proportional to live state.
Once the compact JSON checkpoint and directory entry are durable, the built-in
service verifies the journal sequence and file length, truncates covered
records and syncs that file before resuming writes. An interrupted cleanup
can leave a covered prefix. Recovery skips records at or below the durable
sequence. A failed publication leaves the journal intact. A journal I/O
failure during retirement fences further writes.
Public memory-mode checkpoint is a no-op. Lower-level checkpoint/journal APIs
are trusted persistence tooling, not concurrent service mutation shortcuts.

## Recovery

Startup restores the checkpoint and streams retained JSONL frames from disk.
Memory for scanning depends on the input chunk and largest record. Live state
and the parsed checkpoint still require RAM. Only journal records beyond the
checkpoint boundary are replayed.
Current-format sequence gaps/out-of-order/corrupt records fail by default.
corruptRecordPolicy:skip explicitly trades complete recovery for continuing
past rejected records, with safe skipped-recovery telemetry.
A complete frame with invalid UTF-8 counts as corruption. A malformed
checkpoint fails recovery even when the journal policy is `skip`.
Only startup recovery can trim an unterminated final frame. It checks the
journal revision, device, inode, byte length and modification and change
times on the file descriptor under the append queue before truncation.
The built-in service verifies the journal again before publishing its
recovered sequence. If the file changes during replay, stop and investigate
the owner and recover a coherent checkpoint and journal pair.
Restarting the same service also rejects history behind its last known
sequence. A new process has no such in-memory reference. If both files are
missing, it cannot distinguish lost history from an empty directory.
Diagnostic `readRecords()` scans never repair bytes and require a quiet
owner for a coherent view.

Legacy format recovery preserves the old physical replay order, tracks its
maximum sequence and upgrades to the current format; legacy undefined-value
loss is explicitly accounted. This is recovery compatibility, not permission
to hand-edit journals or combine independent instances.

## Upgrade and rollback

These changes are in source after the 2.20.3 baseline. The file names,
format versions, durability defaults and sequence rules are unchanged.
Stop the one owner, back up the directory as a unit and test upgrades on an
isolated copy. A 2.20.3 reader can restore the current checkpoint with an
empty journal or a newer suffix. Preserve the pair on rollback. Restoring
only an older checkpoint could silently discard acknowledged mutations.

A service journal contains recovery data. Never depend on `readRecords()`
as an audit history. Use a standalone `KvFileJournal` when its explicit
caller-managed lifecycle is needed. Durable custom journals, checkpoints,
engines and explicit `corruptRecordPolicy: 'skip'` retain the previous
caller-managed history and maintenance behavior.

## Failure And Operations

An append/fsync failure is sticky on that journal and rejects later operations.
A rejected request may have written some journal bytes; do not equate failure
with guaranteed absence on disk. Inspect/recover the owned synthetic or
authorized operational data through normal startup, not an automatic destructive
reset. Apply failure similarly fences state until recovery.

Backups must capture a coherent owned journal/checkpoint boundary and preserve
the exact prior files/format. Never delete a real KV directory to resolve a
documentation/test failure.

- [Lifecycle](./lifecycle.md) owns stop/drain and maintenance.
- [Errors](./errors.md) owns safe diagnostics.
- [Configuration](./configuration.md) owns directory/durability/corruption options.
