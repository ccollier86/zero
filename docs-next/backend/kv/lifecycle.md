---
id: zero.kv.lifecycle
type: operations
audience: [developer, agent, operator]
owner: kv
status: draft
visibility: internal
system: kv
feature: startup-maintenance-and-stop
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

# KV Startup, Maintenance And Shutdown

[KV index](./index.md) · [Documentation index](../../index.md)

Await start before mutations or reading during recovery. Managed plugin
requests wait on the same cached startup promise, so a listener cannot serve
partially recovered KV. Recovery failure clears partial memory and fails
startup safely.

start/stop transitions are serialized and shared; racing lifecycle calls
cannot create duplicate maintenance loops. A disposed managed plugin cannot
restart after its owning app begins shutdown.

## Background Work

Durable mode starts single-flight fsync and checkpoint loops. With the
built-in stack, clean intervals avoid filesystem work. A due TTL still
initiates cleanup. Pending syncs, explicit checkpoints and shutdown keep
their usual guarantees.

Only periodic checkpoints can be paced. With less than 4 MiB of pending
journal data, local I/O pressure can defer one busy turn or two critical
turns, up to 60 seconds of extra scheduled delay. A low-space indication,
due expiry or a larger journal bypasses the deferral. The threshold controls
pacing only. A burst can generate more bytes before the next timer tick.

A periodic flush failure retires its timer. Checkpoint publication errors
can retry on a later tick. Failures emit KV_FLUSH_FAILED or KV_CHECKPOINT_FAILED
and KV_BACKGROUND_PERSIST_FAILED. Treat a sticky journal failure as a reason
to investigate and recover the owned files before accepting more writes.

Manual flush and checkpoint remain explicit acceptance promises. Memory
mode has no persistence timers; status reports started/sequence/entries/
approximateBytes without claiming a physical disk/RSS measurement.

## Stop Barrier

Stop closes new mutation admission, clears timers and waits for admitted
loaders/key mutations/sequence apply/background maintenance. It then flushes
and performs the final checkpoint where applicable. The service marks itself
stopped even if final persistence fails; the failure propagates/observes,
not a successful stop event.

Managed app cleanup awaits this barrier because the Bun/Elysia adapter does
not await every async onStop hook by itself. Do not replace it with fire-and-
forget stop or delete a directory while admitted work still owns it.

## Verification And Related Guides

Test delayed loaders/journal writes, rejection releasing queues, stop during
startup, concurrent lifecycle transitions and final checkpoint restart.
Use only newly created disposable KV fixtures.

- [Runtime shutdown](../runtime/shutdown.md) owns ordered app drain.
- [Concurrency](./concurrency.md) owns admitted mutation boundaries.
- [Durability](./durability.md) owns final persistence/recovery.
