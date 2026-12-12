---
id: zero.guides.stupify-auth-recovery
type: operations
audience: [developer, agent, operator]
owner: guardian
status: draft
visibility: internal
system: cross-system
feature: browser-native-recovery
maturity: supported
applies_to: ["2.12.0"]
modes: [single, multi, simple-RBAC, advanced-RBAC, single-topology, Fabric]
---

# Stupify: move native recovery onto main

[Guides](./index.md) · [Upgrades](./upgrade.md) · [Guardian](../backend/guardian/sessions.md) ·
[Native issuer](../backend/guardian/native-provider.md#recover-a-lost-native-rotation) ·
[Torrent](../backend/torrent/recovery.md)

This is a **framework upgrade**, not an identity repair. The original workflow
owner expired before the browser replays. The evidence does not identify the
sender of the stale tokens, establish compromise, or explain the earlier
multi-household interruption. Continue investigating event-loop delay, storage
latency, heartbeat gaps and playback/network recovery independently.

## Pin and rehearse

1. Keep the deployed image and pin. The incident build used
   `2.10.5-stupify.1` at `71ef85e4b6a458695205f7f461c5b994bbfb2165`,
   archive SHA-256 `3cb52f29213ea7e2239076af22bf0073ffad2c9303b32d9decb1890181da75dd`.
   Compare the actual app's `zero-release.json` first. Preserve backups of the
   matching databases, issuer configuration and private signing/receipt keys.
2. In the **application's isolated upgrade branch**, check the main commit
   and SHA against the release handoff. Use the saved package, not a live
   framework checkout. Do not point a rehearsal at production.

   ```sh
   zero-release --status
   zero-update . --dry-run
   zero-update .
   shasum -a 256 .zero/framework/zero-framework.tgz
   ```

3. Verify the archive and new pin. Build server and browser assets together.
   Normal update does not migrate the DB. Apply normal Zero startup/setup
   migrations once with the prior writers stopped. SYSTEM 052 adds native
   receipts and proof state (already present on the incident pin). SYSTEM 053
   adds browser lineage, replay decisions, encrypted receipts, nonce storage
   and expiry indexes. Neither rebuilds identities, re-pairs devices nor
   guesses historical links. Check ledger continuity and a second clean boot.
   Keep clocks synchronized. Allow time for index creation on populated state.
4. Keep the exact external `app.publicUrl`, native issuer, registered clients,
   callbacks, client IDs, vault namespaces and `auth.nativeApps.refreshRecovery`
   key/authorization callback. Explicitly set `auth.refreshReplayPolicy: 'family'`
   if pinning the default. Test the issuer before serving new browser assets.
   Do not route v2 clients to older nodes or retry an ambiguous POST in a proxy.

## What changes at runtime

- Browser credentials: the [SDK](../frontend/runtime/scope-transitions.md#bounded-recovery)
  persists one signed attempt before sending. After an uncertain response
  it may recover that same attempt, not rotate a second time. Retries are
  bounded by a two-minute receipt and live authority. Old browser clients may
  still use the one-shot endpoint, without automatic lost-reply recovery.
  Let the SDK manage storage and page cookies; remove any app-level loop
  resubmitting old refresh values.
- Guardian: monitor `session.revoked` for a contained family and
  `session.user-scope-revoked` for account scope, with reason
  `refresh-replay`. Count denials, active sessions and user-generation changes
  separately. Unprovable legacy lineage can require fresh sign-in across
  devices. A real prior revocation still requires sign-in or pairing once.
  Never repair it by editing a generation, token, session or device row.
- TV: preserve the existing proof signer and vault, including a pending attempt.
  Retain the app's installation and entitlement checks and its signed playback
  lease. The issuer can check `authorizeFamily` at rotation; Zero cannot
  invalidate an independent playback URL without app enforcement. An offline
  heartbeat is not by itself proof of logout. Never accept an expired token.
- Torrent: monitor `GET /api/ready` without caching. HTTP 200 `ready` means
  the owner is current or workflows are disabled. A 503 `recovering` means wait
  for safe drain and a fresh generation. For `restart-required`, alert the
  supervisor, check for a competing live owner and use a controlled restart
  with backoff. Do not restart every replica in a tight loop. HTTP uptime
  alone is insufficient. Reconcile uncertain external effects by durable
  business key before any redelivery; never force-run a provisioning job.

## Application acceptance before traffic

Run against both fresh and isolated populated state. Block real outbound
side effects. Use only synthetic identities and redact request bodies, URLs,
proofs, tokens, cookies and keys from diagnostics.

| Exercise | Required result |
| --- | --- |
| Admin web session and already paired playing TV on one account; second household renewing | All work through upgrade and process restart. Check heartbeat, signed media lease, Sync and active device state, not just HTTP 200. |
| Drop a committed rotation reply, open two tabs, reload and deliver responses out of order | One accepted successor. No stale cookie replacement. Explicit recovery after the automatic budget; no anonymous downgrade or blind replay. |
| Reuse an old browser proof from a different operation, then repeat it | Only the proven web lineage loses bearer, refresh, page and Sync access. TV renewal, other browser and unrelated household continue; generation does not advance on repeats. |
| Reset password, disable account, sign out globally, remove a device and revoke entitlement in separate runs | Each intended scope is denied, including app playback checks. No receipt revives a revoked grant. |
| Pause the owner beyond 30 seconds, once idle and once with a competing owner | Old generation cannot write. Observe readiness, new generation or supervised recovery; verify exactly one durable fulfillment and reconcile ambiguous external effects. |

**Rollback:** before migrating, retain the old deployment and a verified,
consistent pre-upgrade recovery point. An older registry rejects 053. Never
delete ledger entries or start the old binary on the new state. Prefer a
forward repair after accepting traffic. If restoration is unavoidable, stop
writers, reconcile post-backup work and security changes, restore the matching
state and secrets together, and invalidate affected sessions before reopening.
