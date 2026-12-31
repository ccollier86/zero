---
id: zero.kv.concurrency
type: architecture
audience: [developer, agent, operator]
owner: kv
status: draft
visibility: internal
system: kv
feature: atomicity-and-ordering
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

# Single-Instance KV Atomicity

[KV index](./index.md) · [Documentation index](../../index.md)

KV decisions are serialized per key across all normal service mutations.
The boundary includes read/check/calculation, journal commit/apply and capture
of the specific operation result. A mutex around only the final append would
not make CAS or a limiter decision atomic.

## Shared Boundaries

Independent keys can admit independent work. The journal still has
one append order and apply waits for the corresponding sequence; this is
persistence ordering, not independent file writers racing unsafely.
Checkpoints join the mutation/commit boundary. The built-in journal can
share a [disk sync](./durability.md) among already-ready operations. Sequential
requests waiting for earlier replies still incur individual strict syncs.
The queue belongs to one KV service. Fabric database actors have separate
persistence and ordering.

When maxEntries/maxBytes is configured, global capacity/eviction decisions
share an additional boundary because evicting another key changes global
state. Do not promise unconstrained cross-key throughput in that configuration.

CAS, ordinary set/delete/expire/persist and counters use the same per-key queue.
Limiter decisions use an internal compound-update seam within that same
ordering. The symbol is not exported as a general app transaction API.
Captured replies do not reread a later write's value/version after yielding.

## Pressure and admission

The [per-service limits](./configuration.md) cover callers waiting for a key,
capacity, journal sync or checkpoint. Cache hits and maintenance do not
consume slots. Call `service.backlog()` for pending mutations, estimated
bytes, limits and cumulative rejections. No keys or values are exposed.

Admission counts a miss before dispatching a loader. It counts key bytes
and charges prepared values during the existing snapshot traversal. A failed
CAS comparison does not examine a replacement. Numeric counter results cost
the same eight bytes as a numeric set. Caller-owned objects awaiting a CAS
decision, a completed loader result awaiting its key decision, the loader's
working memory, live entries and checkpoints fall outside the byte estimate.
Limit individual loader results, request bodies and upstream concurrency as
well. Configure live capacity separately.

On `KV_OVERLOADED`, this individual mutation has no new journal record.
Reduce parallelism. Retry only when the operation and its surrounding effects
allow it. A loader may already have run, and earlier entries in a multi-key
call may have committed. `KV_LIMIT_INVALID` for one oversized value requires
changing the input or the explicit limit. Neither condition evicts an
acknowledged write or lets a rate limiter assume a permit was granted.

## Failure And Lifecycle

A failed queued operation releases normal queue progress. Persistence/apply
failure may deliberately fence subsequent writes until recovery, rather than
pretend state and journal still agree. Idle queue entries are retired.
Stop closes new mutation admission and drains admitted loader/mutation/commit
work before final durability. See [lifecycle](./lifecycle.md).

## Scope Of Guarantee

This is **one KvService instance**, not cross-process/cross-server atomicity.
Two services independently opening one directory are not a supported shared
lock/limiter arrangement. Direct engine/journal mutation bypasses service
coordination. Namespaces do not provide an authorization boundary.

Earlier 1.3 concurrency behavior has changed.
Source includes deterministic journal barriers/fault injection, CAS races,
mutation returns, limiter admission and recovery tests; exact installed-package
acceptance still requires running the relevant regressions for that artifact.

- [Operations](./operations.md) owns public CAS/return semantics.
- [Limiters](./limiters.md) owns bucket algorithms.
- [Durability](./durability.md) owns append/apply/checkpoint ordering.
