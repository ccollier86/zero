---
id: zero.work.fabric-incremental-io
type: inventory
status: draft
owner: fabric
audience: [developer, agent]
visibility: internal
---

# PT-ZERO-PERF-1231 · Incremental storage and pressure control

[Working evidence](./index.md)

Base 0a75e381. Source work only. No change to a consumer or its selected placement.
The target is less work per mutation under the same acknowledgement, recovery,
authority, receipt, isolation and cancellation guarantees.

## Original requirement still open

Incremental durability inside RAM-resident HOT mode remains outstanding.
The file placement option is an interim choice. The measured reduction
requires moving from HOT to file placement and was already possible on 2.20.3.
Qualify a future HOT solution with placement held at HOT on both sides,
including fresh receipts, interrupted acknowledgements, disk pressure,
multi-tenant recovery and rollback. Never count file-mode measurements
toward that acceptance test.

## Sequence and decision rules

1. Compare current RAM snapshots, native SQLite file WAL with FULL sync, and
   a fully warmed SQLite pager with a per-file page ceiling and native FULL WAL.
   SQLite owns atomic commit, replay and checkpointing. A private deserialized
   memory handle cannot enable WAL. Do not acknowledge a second unrelated log,
   replay application commands or scan an image for deltas on each commit.
   Examine steady reads and writes, cold start, receipt-only writes and recovery.
2. Verify registered read sessions on the already admitted handle under
   query-only enforcement, with lifetime, rollback and statement isolation tests.
3. Use congestion feedback to pace optional per-file work. Preserve SQLite's
   own automatic threshold and explicit close behavior. Do not defer a required
   sync. Test stall/backoff, drain, low free space, pinned readers and idle cost.
4. Optimize KV separately. Account for expiry, capacity and eviction order.
   Retain per-key decisions, ordered commits and mode-specific recovery.
5. Bound file storage work independently. Respect publication, quotas, integrity,
   cancellation, permissions and recovery. Never journal file bytes in SQL.
6. Exercise isolated populated databases and inject failures. Compare equivalent
   workloads with cheap diagnostics. Inspect compatibility on Bun 1.4.4 and
   1.5.0. Keep benchmark data synthetic and remove temporary artifacts.

## Upstream implementation references

Reviewed source, with independent Zero implementations and native SQLite reuse.

- [SQLite WAL](https://sqlite.org/wal.html) and [checkpoint loop](https://github.com/sqlite/sqlite/blob/version-3.54.1/src/wal.c#L2281-L2467)
  retain a single writer, ordered frames, a reader-safe checkpoint boundary and
  crash recovery. [DBSTAT](https://sqlite.org/dbstat.html) can visit active trees.
- Redis 8.12.2 [beforeSleep](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/server.c#L1930-L1955)
  and [flushAppendOnlyFile](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/aof.c#L1490-L1647)
  illustrate sharing a strict sync across already pending appends. Independent
  awaited SQL commands cannot safely be made into a single transaction by default.
- Dragonfly 2.2.1 [segment completion](https://github.com/dragonflydb/dragonfly/blob/1b5888b7ebf9bd95c5d8b720f131c688c33a1f62/src/server/journal/aof_segment_writer.cc#L190-L281)
  and [backpressure](https://github.com/dragonflydb/dragonfly/blob/1b5888b7ebf9bd95c5d8b720f131c688c33a1f62/src/server/journal/aof_streamer.cc#L71-L174)
  separate submitted work from completed work and bound pending bytes.
  Periodic sync cannot satisfy strict acknowledgement.

## Linux evidence · 2026-12-31

This is source evidence for the 2.21.0 candidate. No application was switched.
The original 2.20.3 file mode already supports native WAL with explicit FULL
sync. That placement change accounts for the drop in write volume. The new
preset makes it easier to select and adds adaptive PASSIVE work. Existing
HOT on-write still publishes complete images.

### Fabric

One shared Linux x86-64 host, i7-1165G7, 15 GiB RAM. Separate processes for
Bun 1.4.4 (SQLite 3.53.4) and 1.5.0 (SQLite 3.54.1). Synthetic 140,705,792-byte
starting file. Real writer actor without coordinator IPC. After one warm-up,
each sample executes a fresh keyed command or insert, then a registered
count. Replay of the last key is checked separately. The status command
returns a constant and changes no application rows. The only new durable
state comes from executing a fresh command with its own receipt.

| Work per pair | Original HOT on-write | File WAL with FULL sync | Branch preset with readers off |
| --- | ---: | ---: | ---: |
| Status receipt and count | 140,808,193 B | 16,481 B | 16,481 B |
| Tracked insert, receipt and count | 140,808,193 B | 32,961 B | 32,961 B |

Mean Linux /proc/self/io wchar deltas for eight pairs per run. The figures
matched on both Bun versions. The middle column uses the original file path
for receipts and the branch's ordinary file path for inserts, both with mmap
off. The preset allows 64 MiB mmap. This measures bytes passed to write
syscalls while handling those pairs. It excludes startup, final close and
later checkpoints. Filesystem and physical media writes may differ.

The separate registered HOT count comparison on inserts went from 84.466 to
0.447 ms median on 1.4.4 and 107.735 to 0.511 ms on 1.5.0. HOT write times
varied considerably and were slower in these branch samples. Do not infer
a HOT write speedup or latency percentiles for a production workload.

Use a private existing scratch directory on a local disk. Keep the same
script and dependencies on a disposable copy of 0a75e381 for the original
hot and wal comparison. The preset and warm modes require the new checkout.

```sh
export PROJECT_SCRATCH_DIR=/path/to/owned/scratch
for workload in create receipt; do
  for mode in hot wal preset warm; do
    bun --no-env-file scripts/benchmark-fabric-storage.ts "$mode" 134 8 "$workload"
  done
done
for mode in plain adaptive warm; do
  bun --no-env-file scripts/benchmark-wal-pager.ts "$mode"
done
```

### Pager and pressure

A separate 1.5.0 run used 16,384 synthetic rows, 32,768 indexed lookups before
and after 4,096 FULL commits and disabled mmap. Each transaction increments
one row. The final revision sum must match the commit count.

| Policy | Open ms | RSS at end MiB | Steady read median µs | Commit median / p99 ms |
| --- | ---: | ---: | ---: | ---: |
| Native threshold | 15.9 | 57.1 | 2.27 | 3.82 / 6.73 |
| Adaptive | 18.5 | 57.3 | 2.26 | 3.78 / 6.03 |
| Adaptive, warmed with 96 MiB cap | 57.4 | 112.8 | 1.80 | 3.82 / 5.91 |

The two adaptive runs observed busy storage and made zero additional
PASSIVE attempts during the measurement. SQLite's native threshold remained
active. This run demonstrates the cost of prewarming, with no evidence of a
general checkpoint latency win. Separate tests pin a reader, observe a
partial checkpoint and drain after release. Other tests exercise low space,
stale signals, delay bounds and older SQLite fallback.

### KV and files

Development comparisons on the same host are directional. KV used Bun 1.4.4,
alternating candidates with one warm-up and three timed runs. Median rates
for 4,096 memory overwrites at 8,000 live keys rose from 20,828 to 191,157
operations/s. With capacity set to 8,000 the rates were 14,653 and 214,306.
Strict persistence over twelve bursts of 32 distinct keys rose from 265 to
6,401 operations/s. Sequential strict writes still pay one sync each. The
live-state checkpoint still holds the mutation barrier during publication.
The original reader reopened a checkpoint with both an empty and a subsequent
nonempty journal after a populated upgrade.

A local provider fixture checked 24 MiB uploads, three 8 MiB parts, real digest
and full readback. After two warm-ups and 20 samples per mode, adding 50 ms
delay per part gave 310.45 ms serial and 195.80 ms at concurrency three
(medians). Without added delay the medians were 135.70 and 137.97 ms. Keep
serial as the default. No real provider was contacted.

### Verification and deployment limits

- Each runtime passed 1,355 tests across configuration and scaffold (28),
  persistence (46), migrations (168), databases (737), storage (252) and
  KV (124). The project
  and all three benchmark entry points passed TypeScript no-emit checks.
- Evidence includes a killed writer with an uncommitted successor, populated
  HOT to WAL to HOT handoff, receipt replay, actor isolation and reader
  visibility, KV recovery and failure barriers, and multipart abort and cleanup.
  A process kill cannot prove power-loss behavior on a particular volume.
- Bun 1.5.0 accepted the frozen lockfile unchanged. Linux image tags and
  digests were checked. Docker execution, Apple hosts, real cloud providers
  and live application latency remain unqualified in this pass.
- For adoption, follow [placement and rollback](../backend/fabric/placement.md).
  First keep existing reader routing. Then measure separate readers on eligible
  queries. Strong reads remain serialized with the writer. Review pressure,
  WAL growth, recovery and resource use under the app's own concurrency.

## Review follow-up

Individual I/O group sizes alone cannot bound callers waiting for a slow
checkpoint. Test delays at the journal, publication and loader boundaries.
Limit pending mutations and prepared value bytes at the service entry point.
Protect strict sync, flush, stop, replay and expiry work from admission limits.
Keep loser CAS decisions independent of invalid replacement values. Exercise
missing history, partial tails in custom journal wrappers, concurrent readers
and repeated actor restarts. Recheck source anchors and both supported Bun
versions before recording results.

### What came from the implementations

| Source reviewed | Decision in Zero | Proof or limit |
| --- | --- | --- |
| SQLite 3.54.1 [frame writing and commit](https://github.com/sqlite/sqlite/blob/version-3.54.1/src/wal.c#L4124-L4361), [reader marks and backfill](https://github.com/sqlite/sqlite/blob/version-3.54.1/src/wal.c#L2281-L2467) and [index recovery](https://github.com/sqlite/sqlite/blob/version-3.54.1/src/wal.c#L1422-L1589) | Use Bun's native SQLite pager, commit sync, reader locks and WAL recovery. No second journal or command replay in Fabric. | `wal-maintenance.test.ts` checks crash recovery, long readers and budget enforcement. [NOOP](https://www.sqlite.org/releaselog/3_51_0.html) is gated by SQLite version. The pressure bands and jitter are Zero policy. |
| Redis [beforeSleep](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/server.c#L1929-L1938) and [sync policy](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/aof.c#L1626-L1647) | `KvJournalGroups` collects ready appends in order. `KvFileJournal.persist` finishes a strict sync before releasing those callers. | A blocked write gates all success replies for its group. A flush seals the group. Zero has no forked rewrite or exception to strict sync during a rewrite. |
| Redis [checkpoint publication](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/aof.c#L537-L559) and [retirement ordering](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/aof.c#L3760-L3789), Dragonfly [committed checkpoint cleanup](https://github.com/dragonflydb/dragonfly/blob/1b5888b7ebf9bd95c5d8b720f131c688c33a1f62/src/server/server_family.cc#L1120-L1148) | Write and sync a replacement checkpoint, atomically publish and sync the directory, then retire the covered prefix under the same owner. | `kv-managed-maintenance.test.ts` kills the process at both sides of retirement. The current compatible format keeps one checkpoint and one journal. It pauses mutations during publication. |
| Redis [incomplete tail handling](https://github.com/redis/redis/blob/048c952b2e2625af56ed152431a18556804a322d/src/aof.c#L1921-L1953) and Dragonfly [contiguous completion](https://github.com/dragonflydb/dragonfly/blob/1b5888b7ebf9bd95c5d8b720f131c688c33a1f62/src/server/journal/aof_segment_writer.cc#L204-L281) | A single append lane cannot advance across failed persistence. Startup alone consumes a torn-tail proof. Check identity and length before acknowledging new history. | Eight of the initial nine file-boundary regressions failed on the first draft. All ten extended cases passed after repair, including missing history and failed repair under skip. Concurrent external file edits are unsupported. |
| Dragonfly [ThrottleIfNeeded](https://github.com/dragonflydb/dragonfly/blob/1b5888b7ebf9bd95c5d8b720f131c688c33a1f62/src/server/journal/aof_streamer.cc#L158-L174) | `KvAdmission` accounts for pending callers, keys and prepared values. Overload fails the individual operation before append so a nested loader cannot stall the service waiting for itself. Multipart requests wait for a bounded FIFO part reservation. | `kv-admission.test.ts` holds checkpoint publication and verifies 128 admitted calls, 203 rejected requests and a complete restart. The byte estimate excludes caller closures and unexamined CAS candidates. Dragonfly's shard fibers and segment rotation are absent. |

### Additional measurements and recovery

On both Bun versions the two-database IPC test ran 512 acknowledged writes,
128 competing snapshot reads and 128 strong reads. The tenants deliberately
reused row IDs and request keys. Two reopen cycles verified 768 receipt
retries and 768 row values. One test-owned writer died during a transaction
and returned an unknown outcome. The other tenant continued serving reads.
Run `bun test src/databases/database-coordinator-wal-pressure.integration.test.ts`.
This is a bounded stress and fault test, with no sustained production claim.

The separate strict KV comparison includes the later admission and file
identity checks. Run `bun --no-env-file scripts/benchmark-kv-pressure.ts`
with the same scratch setting on both revisions. Each fresh process warms up,
measures 96 sequential writes and 24 groups of 32 distinct keys, then checks a
checkpoint, a concurrent tail write and all restored values. The table reports
median operations/s across three runs with alternating execution order.

| Bun | Writes issued together | Original | Reviewed code |
| --- | ---: | ---: | ---: |
| 1.4.4 | 1 | 1,593 | 1,467 |
| 1.4.4 | 32 | 1,577 | 36,469 |
| 1.5.0 | 1 | 1,582 | 1,493 |
| 1.5.0 | 32 | 1,654 | 35,351 |

Sequential throughput was lower in these samples. Keep the file checks and
measure on the target volume. A separate scratch experiment retained the file
descriptor between writes. Under changing disk contention it showed no
consistent latency improvement across both runtimes, so the branch keeps
descriptor lifetime scoped to each group. The host ran other tests during
measurements. Compare within a run and repeat before setting capacity targets.

### Review of bef293a2

New regressions failed on the first commit and passed after the review fixes.

- KV recovery now pins the scanned journal across repair and admission. An
  equally sized replacement cannot inherit permission to truncate. A restart
  of the same service rejects a sequence older than its last known state.
  A brand-new process still requires a coherent backup to detect a missing
  directory or an externally restored older generation.
- Counter results count toward pending bytes. Invalid set options reject the
  promise and release the slot. Prepared value estimates exclude caller-owned
  candidates waiting for a decision, including completed loader results.
- Only the verified Fabric binding opts into fast HOT reads on behalf of the
  writer engine. An unbound engine preserves its strict parameter checks.
  Warming uses the virtual table through the fresh connection's temp schema
  even when the application has a table named dbstat.
- Overlapping local cleanup passes recheck the rotating cursor after pressure
  sampling and skip checksums already being retried.

The repeat 134 MiB fixture still averaged 16,481 write-call bytes for a receipt
and count on both runtimes. Repeating the strict KV test during other work on
the shared Linux volume produced much lower absolute throughput than the first
sample. For 32 independent writes, the median of three runs on Bun 1.5.0
went from 252 to 7,712 mutations/s. Bun 1.4.4 went from 205 to 7,744. For
sequential writes the medians went from 227 to 252 and from 256 to 232,
respectively. Grouping helped in both comparisons. No reliable improvement
was demonstrated for sequential writes.

After the review, each runtime passed 1,363 selected tests across KV (129),
persistence (47), storage (253), databases (738), configuration and scaffold
(28) and migrations (168). The project passed TypeScript no-emit. A separate
Linux check abandoned 256 journal scans immediately after the first record
on each runtime. The file descriptor count stayed at six in both processes.
The live deployment and physical durability limits above still apply.

## 2.21.0 release scope

The owner approved focused verification for this source and local updater
release on 2026-12-31. The separate private Chrome SDK fixture was unavailable.
The two complete repository sweeps and private preview checks are outside
this exception's verification evidence. The exception applies only to 2.21.0.

Check the committed package from a clean checkout. Include TypeScript, package
exports and installation, storage and migration suites, Fabric actor tests,
dependency regressions, the build and audit, plus a real disposable app update
from 2.20.3. Verify the installed digest and public WAL preset using a real
two-tenant gateway before handing off. A successful local check establishes
neither host-specific throughput nor production power-loss recovery.

### Candidate findings

The initial dependency audit reported six findings. Updated dependencies
cleared the audit. The first package run found a stale package-private mapping
for an auth component now imported by relative path. Regenerating the map
removed only that obsolete entry. Public component exports are unchanged.

The first focused run at fe258681 passed 197 of 198 storage and related
test files. The crash fixture expected a writer to outlive its supervisor,
but the test runner's inherited Bun parent-death option stopped it too.
The original case passed directly and failed with the flag on both Bun
1.4.4 and 1.5.0 on Linux. Passing a minimal environment to the synthetic
supervisor alone preserved the intended live transaction. Both launches
then passed on both runtimes with the same assertions and deadlines.
No production actor or parent-death policy changed for this test.

Four Fabric test files on Linux tried to create a Mac-only directory before
their assertions. The Doctor, presence and shared array-policy fixtures
now use the same managed scratch selection as the other package fixtures.
The managed Mac path is preserved. Linux uses the qualification scratch root.
