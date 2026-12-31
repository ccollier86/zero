---
id: zero.fabric.configuration
type: reference
audience: [developer, agent, operator]
owner: fabric
status: draft
visibility: internal
system: fabric
feature: configuration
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

# Fabric Configuration Reference

[Fabric index](./index.md) · [Documentation index](../../index.md)

Fabric is configured on the server through `createApp`/typed app configuration.
Declarations are admitted before actor work; this reference does not authorize
loading an untrusted config module.

## Minimal Multiple Topology

The [application-client extension](./application-client.md) also supports
single-tenant primary data without enabling multiple topology. Its optional
root `dataRealm` setting registers named reads/atomic commands on app-declared
tables; it is independent of an unrelated named-database realm. In tenant-file
mode both declarations must match. It does not install primary migrations or
automations. See that guide for defaults, availability and execution limits.

This fragment assumes `appRealm` is the shared admitted realm:

```ts
import type { AppDatabaseTopologyConfig } from '@zero/framework/server';

export const databaseTopology = {
  mode: 'multiple',
  rootDirectory: './data/realms',
  realm: appRealm,
  actors: { launch: { kind: 'source', entrypoint: new URL('./server.ts', import.meta.url) } },
  tenantIsolation: 'tenant-database',
  placement: 'file',
} satisfies AppDatabaseTopologyConfig;
```

Multi-tenant Guardian and schema-identical realm/app table declarations are
additional prerequisites. Source entrypoints resolve to absolute paths; the
private root must not overlap app/system/storage/output or fence artifacts.

## Mode And Placement

| Setting | Default/admission |
| --- | --- |
| `mode` | single when omitted; multiple requires rootDirectory, realm, actors |
| `tenantIsolation` | shared-row; tenant-database requires multi-tenant Guardian |
| `placement` | file; hot shorthand on-write + 64 MiB per database |
| explicit `placement.default` | required file/hot |
| `placement.select` | optional synchronous opaque-ref callback; requires hot config |
| `placement.hot.maxBytes` | required positive safe integer for explicit hot |
| `placement.hot.durability` | on-write; also periodic/final |
| periodic `snapshotIntervalMs` | 30000; portable positive timer |
| periodic `snapshotTimeoutMs` | derived from interval; admitted bounded watchdog |

Cadence/watchdog fields are valid only for periodic durability. Placement is
captured and pinned across replacement; config mutation is not a live switch.

## Actors And SQLite

`actors.launch` selects source, bundle or reviewed command-prefix.
`actors.env` defaults empty and is the entire credential allowlist.
Executor policy defaults: maxInFlight64; startupTimeoutMs5000;
operationTimeoutMs30000; shutdownAckTimeoutMs5000; shutdownExitTimeoutMs5000;
sigtermTimeoutMs2000; sigkillTimeoutMs2000. All intervals must be positive safe
integers within the portable timer ceiling.

`sqlite` selects actor-safe tuning, not raw handles or arbitrary PRAGMA strings.
Actor admission validates its own supported fields/bounds; standalone persistence
settings are not all interchangeable. In particular, an actor buffer pool size
is positive; the standalone zero-retained-buffer option is not automatically
valid actor configuration.

| sqlite field | Default when omitted | Actor admission |
| --- | --- | --- |
| cacheSize | -262144 | safe integer; SQLite positive pages/negative KiB semantics |
| mmapSize | 1073741824 | non-negative safe integer |
| walAutocheckpoint | 1000 | positive safe integer |
| adaptiveCheckpoint (unreleased) | false | boolean, schedules optional PASSIVE work on file writers |
| walWorkingSetBytes (unreleased) | omitted | positive safe integer up to 1 GiB, file only, no selector, FULL, mmapSize omitted or zero |
| pageSize | 4096 | positive safe integer; actual SQLite opening remains authoritative |
| synchronous | NORMAL | OFF/NORMAL/FULL/EXTRA |
| tempStore | MEMORY | DEFAULT/FILE/MEMORY |
| busyTimeout | 5000 | positive safe integer |
| statementCacheSize | 1000 | positive safe integer |
| bufferPool | enabled | false or maxPoolSize/preallocate object |
| bufferPool.maxPoolSize | 100 | positive safe integer |
| bufferPool.preallocate | true | boolean |
| ringBufferDepth | 1000 | positive safe integer |

Actor persistence telemetry is disabled locally; managed parent database
observability owns the operational boundary. These settings are not arbitrary
PRAGMA commands or a native connection escape hatch.

The [WAL configuration helper](./placement.md#incremental-writes-with-a-warm-cache)
returns a frozen `{ placement, sqlite, readers }` fragment. It selects file,
FULL, adaptive checkpointing and a separate reader by default. Whole MiB
options are `writerCacheMiB` (1–256) and `mmapMiB` (0–1024). Alternatively
`workingSetMiB` (1–1024) controls both the database page limit and writer
cache. Omit `writerCacheMiB` and omit or zero `mmapMiB` in that case.
The native positive `walAutocheckpoint` threshold remains in force with
adaptive checkpoints. Pressure changes the schedule of optional maintenance
only. Commit synchronization stays FULL.

### Native cold-open admission (unreleased branch extension)

Low-level trusted `DatabaseCoordinator` composition can supply a lazy synchronous
`openAdmission(id)` callback. This is not a root `databaseTopology` setting or a
browser-selected option. Existing consumers omit it and keep their current path.
The callback returns `undefined` or a detached contract with:

- `schema: 'current'`: require an existing matching physical binding, current
  migration ledger, declared schema and available native storage invariants
  before write-capable actor preparation. It does not repair an old source.
- `schema: 'prepare'`: explicit preparation, after matching binding and optional
  owner-row proof. `row.allowMissing: true` is valid only in this mode for staged
  creation; any present mismatched row still rejects.
- Optional `row: { table, id, equals }`: a realm-declared primary-key row and
  nonempty scalar equality map. There is no raw SQL, arbitrary path or callback
  in the actor payload. Boolean expectations use SQLite integer `1`/`0` semantics,
  not text coercion.

Admission is refreshed immediately before writer and reader bind dispatch,
including replacement generations. Row identity cannot be retargeted and current
admission cannot be downgraded. Actors acknowledge the exact detached contract;
missing/mismatched proof fails closed. Current/required-row acquisition never
creates a replacement for a missing source. Preparation and current operation
authorization remain separate: the contract does not replace final Guardian or
same-lease owner checks, nor prove arbitrary trigger/view equivalence.

The Calendar branch uses this contract. It is source/MEMORY checked, not physical
WAL/HOT/subprocess or packaged-deployment qualified; see its
[qualification boundary](../calendar/qualification.md). No selected release is
claimed by this extension.

### Native writer-admission policy (unreleased branch extension)

Trusted realm authors may define `writerAdmission` with an explicit semantic ID
and synchronous normalization, snapshot, validation and aggregate-projection
functions. Only those imported realm functions execute inside the actor.
Coordinator `writerPolicy` binding carries detached bounded JSON, never executable
callbacks or SQL. The normalized frozen policy fingerprint must match both the
actor acknowledgment and current parent binding. Omission preserves the old realm
fingerprint and does not add unused policy fields to ordinary binds.

The hook's snapshot and validation run inside the existing root transaction,
around the domain mutation and before generic receipt insertion and the final
authority guard. Exact receipt replay/expiry takes precedence over new-key
admission. Throwing rolls domain changes, policy-ledger changes and receipt/key
accounting back together. Hooks receive only revocable primary-key reads, bound
policy and aggregate receipt counts; they cannot await, open a connection, run
provider work or acquire an application permission through JSON.

The trusted writer's private `inspectAdmission()` uses the actor's same imported
aggregate projector under current lease/authority. It is not a public CRUD/SDK
escape and returns no raw receipt identities. Jobs uses it for its finite
history/control/transport policy; Fabric imports no Jobs implementation.
These branch-source contracts still require real actor/installed-package
qualification before release.

## Capacity And Restart

See the complete [capacity matrix](./capacity.md). Readers default true.
Idle sweep defaults to a derived cadence (ceil idle timeout/2, clamped
1000–30000ms); `false` disables automatic sweeps.

Restart defaults: `initialDelayMs: 10`, `maxDelayMs: 1000`,
`circuitFailureThreshold: 5`, `circuitCooldownMs: 5000`.
Threshold is at least2; initial≤max; cooldown≥max.
Invalid/unknown settings fail admission instead of being silently ignored.

## Read Time And Projection

Topology/realm/launch/env/limits are detached server setup policy. They are not
client secrets, per-request mutable selectors, or a replacement for the live
Guardian capability. Doctor can validate admitted configuration, but loading a
trusted config module executes its code.

See [topology](./topology.md), [actors](./actors.md),
[placement](./placement.md) and
[platform data modes](../configuration/data-modes.md).
