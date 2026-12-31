---
id: zero.guides.upgrade
type: operations
audience: [developer, agent, operator]
owner: zero-documentation
status: verified
visibility: internal
system: cross-system
feature: upgrade
maturity: supported
applies_to: ["2.6.0", "2.7.0", "2.8.0", "2.9.0", "2.10.0", "2.10.1", "2.14.0", "2.14.1", "2.15.0", "2.15.1", "2.15.2", "2.16.0", "2.16.1", "2.17.0", "2.18.0", "2.19.0", "2.20.0", "2.20.1", "2.20.2", "2.20.3", "2.21.0"]
modes: [single, multi, simple-RBAC, advanced-RBAC, single-topology, Fabric]
reviewed_against:
  package: "@zero/framework"
  version: "2.10.1"
  commit: "18e68e49829552143614999e9423abb266e988a7"
  snapshot: dirty
  date: "2026-11-03"
  evidence_level: source-observed
---

# Upgrade Code, Data And Contracts Deliberately

[Guides index](./index.md) · [Documentation index](../index.md)

## Messaging source changes after 2.21.0

Verify the exact server and worker source together before opting in.
[Required direct receipts](../backend/messaging/configuration.md#direct-read-times)
leave existing preference values intact. [Cursor-based notification reads](../backend/messaging/notifications.md#acknowledge-covered-alerts)
default off and require native notifications and Torrent. Messaging realm
018 adds a private pending-work table and queue index on open, including
when the switch is off. Rehearse against a populated copy and keep a coherent
backup before rollout. Update all messaging owners and actors together.
For a policy rollback disable the optional settings on the current build.
Do not downgrade a migrated realm with an older worker or discard live files.
[Private native peer photos](../backend/messaging/configuration.md#native-app-peer-photos)
have a separate opt-in. Check for an updated server that recognizes
`messaging.nativePeerAvatars` before adding it. Enable private Guardian
avatars and keep existing audience restrictions. Remove that key before
switching back to any server that lacks it.
Independent native clients need their own SDK revision to decode inline
read times. Older clients can use the existing detail endpoint.

## 2.21.0 incremental storage and Bun tooling

This update requires no schema migration. The development
and new-app toolchain pin is Bun 1.5.0. Existing apps retain the Bun 1.4.4
minimum. Rebuild compiled executables to change the embedded runtime.

- Existing database placement stays in effect. For frequent writes, compare
  the [Fabric FULL WAL configuration](../backend/fabric/placement.md#incremental-writes-with-a-warm-cache)
  using the same workload, actor build and scope. Do not change a live root
  or remove SQLite companion files. For a standalone database, follow
  [the file-mode operations guide](../backend/persistence/wal.md).
- The standard [KV service](../backend/kv/durability.md) now retires journal
  entries covered by a durable checkpoint. Back up the checkpoint and journal
  as one unit under exclusive ownership. A lone journal is insufficient.
  Review [pending mutation limits](../backend/kv/concurrency.md#pressure-and-admission)
  for bursty producers. Under overload a mutation can now return
  `KV_OVERLOADED` before append. Configure the limits before increasing
  concurrency and check loader side effects before retrying.
- [Cloud multipart overlap](../backend/storage/cloud-drives.md) is optional.
  Keep serial transfers unless the provider and connection benefit. Private
  access, checksums and verification still apply.

## 2.20.3 sign-in with required Sync

Run `zero-update` and rebuild the browser bundle, including hosted sign-in pages.
There is no new migration or required configuration change. Keep Sync authentication
required. Apps that deliberately defer Sync can keep doing so. A workaround that
disabled auto-connect solely for [social sign-in](../backend/guardian/social-login.md)
can be removed after the update.

In a signed-out browser, cancel each enabled provider and check for one
`/auth/social/{provider}/finish` request and the cancellation message. Start a
fresh sign-in and verify that Sync connects with the resulting session. Start
over if an earlier client already consumed the return marker.

## 2.20.2 viewer time zones

No new migration, backfill or required app setting. The normal updater installs the package. Rebuild clients and review app-owned copies of native components. See [viewer time zones and compatibility](../frontend/runtime/time-zone.md).

An installed package update and an application migration are different
operations. The normal updater does not rewrite app source, move data, change
secrets or migrate tenants.

## Zero 2.20.1 browser session recovery

Update the framework archive and rebuild the browser bundle so returning tabs
receive the corrected refresh client. No database migration or device enrollment
is required for this patch. Test an offline-to-online transition in the same tab.
A proxy that keeps its own session handle also has its own expiry and restart
behavior. [Browser recovery](../frontend/runtime/scope-transitions.md#interrupted-browser-refresh-source-checkout).

## Animated icon refresh in 2.20.1

Existing icon imports, registry keys and Paperclip's `default-loop` still work.
No schema or configuration change is needed. After installing a build with the
[new icon catalog](../frontend/design-system/icons.md), rebuild browser assets.
For older app-owned copies, [review the shared icon files together](../cli/tooling/add.md#animated-icon-dependencies).

Some icons now use updated default motion. To keep the previous effect, pass
the variant explicitly, for example `<Copy animation="merge" animateOnHover />`.

| Icon | Previous motion |
| --- | --- |
| Copy | `merge` or `merge-loop` |
| Link | `join` or `join-loop` |
| Moon | `spin` |
| Paperclip, Signal | `draw` |
| Pin | `bounce` |
| RotateCw | `tilt` |
| Volume2, Wifi | `blink` |

## Zero 2.20.0 provider sign-in

1. Back up SYSTEM. Verify `zero-release --status`, preview `zero-update . --dry-run`
   and run `zero-update . --check`. Check the source commit and digest of the
   installed archive. If coming from before 2.19.0 also review the storage steps below.
2. Apply SYSTEM migration 056 before switching writers. It adds two private
   tables, an expiry index and deletion cleanup. Existing users and credentials
   receive no automatic links. Older registries reject this newer schema.
3. Keep `auth.social` unset for existing behavior. For opt-in use
   [Google and GitHub setup](../backend/guardian/social-login.md) and deploy
   matching browser assets. Compare any app-owned copies of the auth forms
   with `bunx --bun zero add components/auth --dry-run` before merging changes.
4. Test password login, provider linking, MFA and any native callbacks.
   Disable providers in configuration to roll back the feature. Retain the
   schema. A downgrade across migration versions requires a compatible restore.
5. A file-backed server using `migrate: false` checks the 055 schema when
   cloud storage is configured or existing cloud records are present.
   Local-only databases without cloud records keep their existing behavior.

## Zero 2.19.0 cloud storage

1. Save and test a consistent backup of SYSTEM and file bytes. Verify
   `zero-release --status` and run `zero-update . --dry-run` before
   `zero-update . --check`. Check the installed archive SHA-256 and source
   commit. Apply additive SYSTEM migration 055 with the updated server.
   Older migration registries reject 055. Keep the prior backup for recovery.
2. Leave `storage.cloud` unset for an unchanged local installation. No
   credentials or drive moves are needed. Check uploads, range downloads,
   permissions, quotas and deletes before adding any provider.
3. To opt in, follow [the drive guide](../backend/storage/cloud-drives.md).
   Stop older writers and use the same server settings for the entire
   deployment. Perform the first trial on an empty drive. Moving existing
   files requires explicit consent. Keep source credentials through cleanup.
4. Upgrade browser assets after the server. Configure [edge delivery](../backend/storage/cloud-delivery.md)
   separately. Restrict original buckets and test with synthetic files and
   two accounts. Withdraw public releases before removing delivery settings.
   Reverse a completed move using the same version's migration support.
   A package downgrade alone cannot recover remote objects.

## Zero 2.18.0 floating chat

1. Save and test the usual backup. Use `zero-update . --dry-run` and
   `zero-update . --check` in a clean app checkout. Verify the selected
   source commit and archive checksum. The private messaging schema stays
   at 017 for a 2.17.0 installation. Earlier installations still need the
   [retained chat data rollout](../backend/messaging/configuration.md#rollout-for-retained-chat-data).
2. Upgrade the server before the matching browser bundle and styles.
   Sign in and verify the [summary capability](../backend/messaging/configuration.md#floating-inbox)
   with a normal member and an account with restricted access. Older clients
   keep their existing query shape. Older servers omit counts and filters.
3. The existing workspace gets the settings fixes automatically. To add
   [floating chat](../frontend/messaging/workspace.md#floating-chat), mount
   one persistent host and replace any standalone workspace on the route
   with its outlet. Check dirty-form navigation, background alerts, keyboard
   fit, access loss, sign-out and a real reconnect before rollout.
4. To turn the feature off, revert to the existing page-only workspace.
   Give people a chance to finish pending sends and save drafts before
   removing the host. A client rollback to 2.17.0 needs no schema reversal.

## Zero 2.17.0 chat inbox

Use the [retained data rollout](../backend/messaging/configuration.md#rollout-for-retained-chat-data)
for apps using messaging. Private migrations 016 and 017 build indexes on
retained conversations and messages. Rehearse on a populated copy and allow
space for index construction. Stop old writers, back up the matching stores,
start the new server and actors with managed migrations, and verify each
scope before serving new client assets. Restore the matching backup and
build together if needed. No manual SQL or new app dependencies are required.

The [workspace](../frontend/messaging/workspace.md#browse-the-inbox) enables
scrolling and background recovery automatically. Keep streaming enabled
through proxies. Check one quiet renewal and one interrupted read. Confirm
an existing direct chat reopens and previews preserve unread counts. Keep
[alert preferences](./chat-alerts.md) enabled to expose personal mutes.

## Zero 2.16.1 mixed browser versions

The [mixed client checklist](./chat-alerts.md#mixed-client-versions)
covers 2.15.2 tabs and newer servers. Version 2.16.1 keeps the legacy
chat routing fields intact and reads both mention encodings. It uses
the same private messaging schema as 2.16.0.

## Zero 2.16.0 chat alerts and presence

Follow the [existing messenger checklist](./chat-alerts.md). Upgrade the
private messaging realm through [015](../backend/messaging/configuration.md#messaging-realm-upgrade-after-2141)
before enabling the new browser. No manual app or SYSTEM schema change is
needed. Connected chat uses selected mentions when the server advertises
them. Existing `notificationSounds={true}` also enables the mention cue
in a focused chat. Set `mentions: false` in the object form to opt out.
Sound settings, Do not disturb, quiet hours and mutes appear for enabled
apps. Existing Guardian presence supplies the status menu and elapsed Away
label. The [State Sync](../backend/sync/user-state.md) fix keeps Guardian
session validation and the initial scoped snapshot in one transaction.

## Zero 2.15.0 chat and mobile update

Before adopting the [new chat workspace](../frontend/messaging/workspace.md#upgrading-an-existing-chat-app),
verify the package commit and digest. Upgrade the messaging server and its
[private realm through 014](../backend/messaging/configuration.md#messaging-realm-upgrade-after-2141)
before the browser client. Check a populated test copy for exact group reuse,
voluntary leave and re-entry, and default-off direct read sharing.
Version 2.15.1 adds capability checks for the group shortcut and assistant
discovery. It keeps the same migrations. Review [access changes](../frontend/messaging/workspace.md#enabling-more-features)
before turning on portal or relationship policies.
Version 2.15.2 updates [chat theming](../frontend/messaging/workspace.md#theming-the-workspace)
and shared mobile styles. It uses the same schema. Rebuild with the matching
styles and check any app overrides for input sizes, card padding and buttons.

The managed SDK provides these methods. Applications that implement or
mock `MessagingClient` themselves must add `historyPeriods.list`,
`historyPeriods.messages` and the `conversations` methods `readSharing`,
`setReadSharing` and `readTime`. Respect the requested membership period
on attachment reads. Leave unsupported controls disabled.

With the new [AppShell sizing](../frontend/app-shell/configuration.md#workspace-height-and-document-flow),
review app-specific safe-area padding and sign-in font overrides on touch
devices. Verify the [composer and keyboard](../frontend/messaging/workspace.md#mobile-keyboard)
and the sidebar after authentication before removing local overrides.

## Earlier upgrade paths

Moving from 2.11.1 or the Stupify native-recovery build to 2.12?
Read [the Guardian and Torrent upgrade checklist](./stupify-auth-recovery.md)
before migrating SYSTEM or rolling out the new browser bundle.

For PracticeIQ's custom v1.3 pin, use the
[application-specific handoff](./practiceiq-upgrade/index.md): preserve single
tenancy and the main website while planning separate system/logging storage,
normal Zero attachment support, isolated conversion and tested restoration.

## Identify The Starting Point

Record branch/release version, source provenance and archive checksum when
using a saved local release. Inspect app ownership mode, database layout,
source-copied components, SDKs and dependency overrides.

Use [zero update](../cli/tooling/update.md) or the
[saved-archive updater](../cli/tooling/zero-update.md) appropriate to that source.
Dry-run first. Optional check scripts can execute arbitrary app code; inspect
them before enabling them.

## Changes That Need An App Plan

### Durable native renewal in 2.14.0

Use 2.14.1 or later for native clients. This patch handles a lost initial
approval acknowledgement and distinguishes a different key from a locked
signer. Upgrading from 2.14.0 requires no additional migration or change to
the issuer protocol. Keep existing vault revisions and installation keys.

1. Verify the selected archive, source commit and digest. Rehearse SYSTEM
   migration 054 with populated v1 credentials and browser lineage, then
   boot twice. Stop old writers first. Keep a consistent pre-upgrade restore
   point including issuer keys. The updater does not run migrations.
2. Upgrade the [issuer](../backend/guardian/native-provider.md#negotiated-installation-proof-in-2140)
   before hosts. Retain the recovery key, issuer, client IDs and exact
   installation authority. Existing clients keep v1 behavior. Opt into late
   replacement only after reviewing both callbacks and testing revocation.
3. Upgrade host storage and proxy filters before enabling
   [durableRefresh](../backend/native-auth/framework-client.md#durable-installation-credentials).
   Verify two installations, both restart paths, denied access, long
   disconnects and simultaneous sign-out. Package installation alone enables
   no new enrollments. Device approval duration is unchanged.
4. To pause new enrollment, retain the verifier, keys and callbacks with
   `clientIds: []`. Keep serving enrolled devices. Never run a pre-054 writer
   on migrated state or discard pending attempts. Prefer a compatible forward
   repair. Any restore must reconcile subsequent revocations and generations
   with writers stopped before reopening access.

### Scheduling foundation versus full Calendar

The shared worker/Scheduler/durable Jobs foundation shipped in 2.11.0 and is
retained in 2.11.1. Use the [Scheduler](../backend/scheduler/index.md),
[durable Jobs](../backend/scheduler/durable-jobs.md) and
[worker](../backend/workers/index.md) contracts for their separate deployment and
configuration prerequisites. An update does not enable an optional service or
change the app's tenancy, data layout, themes or routes.

The original foundation and component-only packages do not include managed
Calendar. To [add scheduling](./calendar.md), verify package exports, decide
between core and managed before creating the first resource, and follow the
[existing-project checklist](../backend/calendar/configuration.md#existing-project-checklist).
Preparing an existing Calendar file is explicit, separate from a package update.
Keep the application rollout and recovery rehearsal separate from framework qualification.

### Denied server-table reads in 2.10.1

Use the qualified 2.10.1 archive for the native DataTable/DataTableView server
source correction. Definitive foreground 401/403 and native required audit
admission rejection withdraw the accepted page/cache and row presentation
immediately, even if the SDK's global authority remains ready. Ordinary
same-scope 503 retention is preserved. Retry performs a new read, not a write
replay or a cached-page restoration. No source/adapter replacement, app reload,
custom grid or logging replacement is needed. Preserve typed `FetchError`
status in custom adapters; an untyped message cannot establish read denial.
Rebuild matching assets and verify both motion modes against the exact package.
No database migration or PracticeIQ state change is part of this repair. See
[the server-source contract](../frontend/data-controls/data-table/server-sources.md#definitive-read-rejection-in-2101).

### Password recovery UI 2.10.1 update

Use the qualified committed-main archive through the normal updater, retaining
its commit/checksum. Rebuild matching client/server assets. The Bun 1.4.4 floor
from 2.10.0 still applies; this patch needs no new database conversion, identity
reset, migration-ledger edit or logging-state reset.

`PasswordActionForm` no longer asks end users to paste an “Email token.” Pass
the current email link's query `token` to the native component. Missing,
consumed, expired and wrong-kind links explain the next step. Set
`forgotPasswordHref` if the app's recovery-request route differs from the
default `/forgot-password`, and keep `loginHref` aligned with the app. Initial
setup uses administrator-resend guidance rather than silently converting a
setup token into a password-reset token.

For nonstandard sign-in routes also configure `AppProvider.loginPath`. An
acknowledged signed-in reset which must replace an SSR document goes there
with a full session-cleanup navigation, not back to the spent email link.
No old private loader data or durable proof/success flag is carried forward.

Network/service link-check failures offer explicit read-only Retry. A lost
password-write response remains unknown rather than inviting automatic replay.
Native one-time proofs, the default five-minute resend window and all final
server checks are unchanged. **Do not lower the cooldown to compensate for a
confusing UI.** Verify a full native browser reset, reopening the used link,
the policy-driven resend countdown and disabled resend action,
repeated requests, blocked inspection/retry and a genuine fresh link. Existing
app-copied forms need an explicit component adoption; updating the package does
not rewrite application pages. See
[password recovery](../backend/guardian/password-recovery.md) and the
[form contract](../frontend/guardian/account-actions.md#passwordactionform).

### Audit backlog batching in 2.10.1

The omitted logging delivery batch size is now 64 instead of 256. Historical
delivery yields the private audit writer between these smaller commits so
foreground read-evidence preparation can acquire its normal FIFO turn. All
events and durable acknowledgments remain required; this is not evidence
sampling or a change to admission, execution deadlines or retention. Existing
explicit `logging.queue.batchSize` overrides remain effective. Review a larger
override under the installation's foreground workload before keeping it. See
[logging configuration](../backend/logging/configuration.md).

### Native runtime, avatar and own-account save 2.10.0 update

Zero 2.10.0 raised the minimum to **Bun 1.4.4** because older
Bun can crash when a client aborts an asynchronous HTTP response
([upstream repair](https://github.com/oven-sh/bun/pull/32120)). Qualification
also rejected 1.4.0 for an isolated child-response/file-writer stall; 1.4.4
completes both native probes. Select the exact qualified main archive through
`zero-update`; do not substitute an intermediate feature-branch package.

Before adopting that release:

1. Verify the actual `bun --version` on the app host, in CI and inside its
   Docker image. Upgrade each to a qualified stable version at least 1.4.4.
   Do not assume changing a package dependency upgrades the executing binary.
2. Stop the app and its supervised workers normally. Retain the working
   package/lockfile and verified backups, then run the ordinary updater
   dry-run/update. New managed startup/build/scaffold/update entrypoints fail
   early with `ZERO_BUN_RUNTIME_UNSUPPORTED` on an affected runtime. Runtime
   Doctor reports `runtime.bun.unsupported` before importing app config;
   source-only inspection remains available without executing that config.
3. Rebuild the client, server and any compiled executable using the upgraded
   Bun, with matching retained actor source/dependencies. A compiled executable
   embeds its runtime: replacing only host Bun leaves the old engine in place.
   The updater's Bun subprocesses use the validated executing binary, not an
   unrelated older `bun` elsewhere on PATH.
4. Exercise actual browser upload/replace/remove through native
   `UserProfileSettings`, the mounted AppShell footer and selected-account
   management header. Accepted changes on the same client update independent
   mounted consumers without an unrelated Save, reselect or document reload.
   The header uses current authorized private delivery and initials when no
   picture is available. This is not a new cross-device directory feed.
5. Verify blocked audit delivery/retry, hard refresh and revocation as well as
   healthy navigation. No auth/audit relaxation or database reset is part of
   this change. Leave existing migration ledgers, Storage identities, profile
   revisions and retained logging custody intact.
6. Exercise the native personal and professional forms independently under the
   configured logging preset. `UserPropertiesForm` now defaults to
   `disableSaveWhenUnchanged={true}`; unchanged Enter/programmatic submits issue
   no writes, and missing optional properties stay missing. Genuine metadata
   saves remain accepted without a fresh audit handshake. Verify partial
   acceptance, uncertain-response read reconciliation and newer in-flight edits
   with the [native form contract](../frontend/guardian/account-actions.md#userpropertiesform).
   Check `account.profile-updated` and `account.property-updated` through the
   authorized native audit view. Do not add duplicate app “saved” events or log
   biography/property values. Trusted property, session and scope changes must
   still retire previous authority.

This runtime prerequisite does not re-run legacy conversion or change tenancy,
website design tokens, existing blog/chat configuration or application records.

New apps also declare app-owned `@types/node` development types (qualified pin
`25.3.3`). Existing TypeScript apps using optional provider SDKs should retain a
modern compatible direct declaration as well. In particular, Square's legacy
dependency can otherwise hoist Node 14 declarations into the ambient Bun/Zero
graph. This is a declaration-resolution issue, not a reason to run Node or
change application data. The updater does not silently rewrite app-owned
development dependencies; review and add the qualified type dependency when
needed, then run the app's type check.

Older combined platform/app databases are not automatically split into the new
managed system plane. Plan canonical authority migration and minimal anchors
separately from application records. Multi-tenancy conversion additionally needs
real organization ownership, memberships, app rows/files and resource policy.

Torrent/database schema and definition-version changes have their own
[legacy compatibility](../backend/torrent/legacy-workflows.md) and
[migration-plane guidance](../backend/migrations/data-planes.md).
A newer package does not prove an old persisted definition can be replayed
with changed activity behavior.

Independently versioned native SDKs and app-copied UI must be checked explicitly.
A core framework version does not update a sibling repository or copied component.

## Member Portal 2.9.0 Update

The optional [member-to-team mode](../backend/messaging/portal.md) and named
authenticated inboxes start in qualified 2.9.0. Updating the package alone
does not enable them or change existing everyone/contact behavior.

1. Inspect `zero-release --status` and retain the current app's package/commit,
   archive checksum, configuration and normal verified data backups. Stop the
   app and use the ordinary updater dry-run/update workflow on its feature
   branch; do not regenerate a scaffold or clear private databases.
2. Rebuild and restart matching client/server/package source actors. Allow the
   native messaging realm to apply index-only migration `010` through its
   supported startup migration boundary; no application or SYSTEM schema
   conversion, identity recreation or manual migration-ledger edit is needed.
3. Leave `portal` false to retain ordinary behavior. To opt in, configure
   `messaging: { portal: true }` or the documented named inboxes. Declare and
   assign current Guardian operator requirements before routing members there.
   Any app-owned authorization-registry semantic changes still need their
   normal registry-version rollout; portal mode is not a role-assignment bypass.
4. Compose the existing `MessagingWorkspace` into the app's member/staff
   pages. Reuse AppProvider and the native facade. Navigation, domain-specific
   assignment rules and a shared notification entry URL remain app-owned.
5. Verify member restrictions, operator claims/replies, files, typing/live
   changes and retained state in the actual application. Ordinary members lose
   peer/internal-bot access when portal mode is enabled; staff retain admitted
   history but cannot send into retained peer threads containing restricted
   members. No history or accepted receipt is deleted.
6. Treat private inboxes and public website entries as different destinations.
   Reusing a name does not convert old threads or carry its operator grants
   across origins. Unchanged open retries survive a label rename; keep the
   original request ID and use receipt reconciliation after an unknown outcome.

This is a source/local channel update. Verify the exact selected main archive;
a moving feature branch, a health endpoint, or focused source tests are not a
release identity. Updating Zero does not migrate/deploy an existing app or
change its public website design tokens.

## Activity Auditing 2.8.0 Update

The 2.8.0 replacement is distinct from 2.7.0's people-first workspace polish.
Follow [activity-auditing adoption](../backend/logging/activity-auditing.md),
the [exact coverage matrix](../backend/logging/events-and-coverage.md) and
[retained-state operations](../backend/logging/operations.md#upgrade-procedure).
Only the qualified saved main archive is an update target; inspect its commit
and SHA with `zero-release --status` before the normal update.

1. Create an application feature branch and retain the working package/lockfile
   and consistent application/system/Storage/logging backups. Preview with
   `zero-update /absolute/app/path --dry-run`, then apply the normal update.
   An already converted single-tenant app stays single-tenant; do not repeat
   legacy-state conversion, recreate accounts/drives or reset migration history.
2. Update the client/server together and use the official build with matching
   retained actor source/dependencies. Custom logging actor entries still call
   the public bootstrap before ordinary application work, with an explicit
   child environment. Rehearse the additive private logging migrations and
   bounded history reconstruction against a restored disposable copy.
3. Keep the intended logging preset and Guardian permissions. Logging can be
   disabled with `logging: false`; a required compliance installation must not
   be silently changed to an optional preset. Native `LoggingWorkspace` now
   defaults to grouped activities; original supporting evidence remains
   available. Retained history is not replaced with today's record values.
4. Review custom SQL/joined sources and bespoke record views explicitly. After
   domain authorization, use the public `prepareResult()` facade and return
   `auditReceipt` alongside the stable server adapter's `rows` and `page`.
   Preserve native released row objects and use the documented display hooks
   for custom mounted views. Updating Zero alone cannot infer those semantics.
   Do not fabricate row-change events or remount a DataTable to refresh it.
5. Configure static table/page labels and only explicitly approved finite
   change values. Use typed application actions for business meaning where
   needed. Supply `resolveRecordLink` only through current domain authorization;
   audit-read permission is not permission to open a current patient/invoice.
   Clipboard and printing observations remain separate opt-ins, never content
   capture or proof that physical printing succeeded.
6. Exercise actual browser navigation, displayed/filter/paged/live results,
   record open/close and observed duration, approved edits, user/table/activity
   filters, rolling totals and idle behavior. Verify public artwork and private
   files separately, then blocked delivery/retry, refresh, scope replacement,
   revocation, retained evidence and supervised-worker restart. Framework
   qualification does not replace application acceptance or certify compliance.

The main website's custom public tokens, the app's domain records and existing
blog/chat configuration are not rewritten by this update.

## Combined 2.7.0 UI And Services Update

The combined source/local package contains publishing, native messaging,
optional notification sounds and the redesigned LoggingWorkspace. Confirm the
selected commit/archive with `zero-release --status`; only a qualified main
archive is the update target. Feature-branch source and older archives labeled
2.6.0 are not interchangeable with it.

1. Create an app feature branch, retain its working archive/lockfile and back up
   state consistently. Run `zero-update /absolute/app/path --dry-run`, inspect,
   then `zero-update /absolute/app/path`. The updater must not boot the app,
   migrate data, overwrite app/public tokens or deploy anything.
2. Update the app's client/server together and run the normal locked install,
   checks and official build. Review additive SYSTEM/private-service migrations
   against a restored disposable copy before production. Never reset migration
   ledgers, existing identities, Storage drives or logging custody.
3. Logging stays on its existing configuration and private Fabric/worker plane.
   The existing `LoggingWorkspace` now resolves authorized names/private photos,
   readable activities and real user/table/action filters. Existing audit
   admission and evidence remain authoritative. Optional `presentation` labels
   dress up events; they do not create or rewrite retained evidence. See the
   [workspace manual](../frontend/components/logging.md).
4. Blogging is opt-in. Follow [configuration](../backend/blog/configuration.md)
   and [existing-project rollout](../backend/blog/upgrade.md), then place
   `BlogWorkspace` from `@zero/framework/blog` inside the existing protected
   shell/provider. Managed public pages use Magazine and sidebar-TOC defaults;
   route collisions fail instead of replacing an app page. No existing private
   photo/byline is silently published. The [editor manual](../frontend/components/public-pages/blog/publishing-workspace.md)
   covers blocks, media, inline selection formatting, drafts and publication.
5. Messaging is also opt-in. Choose [directory/contact and tenancy policy](../backend/messaging/configuration.md),
   then compose the [native workspace](../frontend/messaging/workspace.md) under
   the existing provider. It reuses Guardian, presence, private Storage,
   ReactiveDB/Fabric and Torrent; do not add a second chat database/auth client
   by hand. Website support and named internal assistants are explicit optional
   configurations, not automatically enabled bots or external connectors.
6. Sounds are off by default and require browser permission/user interaction.
   Follow [notification feedback](../frontend/notifications/sounds.md);
   one event selects one cue, active visible conversations stay quiet, and
   reconnect history is not replayed. Do not wrap this with a second app sound
   listener that duplicates the native cue.

Finally exercise real sign-in/reload, protected client navigation, audit blocked
delivery/recovery, private photos/files and the app's permitted user/tenant
paths in a browser. A framework test pass or health HTTP 200 is not acceptance
of that app. Keep existing tenancy/public design and app-owned copied components
unless separately approved. Scheduled publishing, Gutenberg interchange,
group-bot participation, RAG/general bot tools, token streaming, Facebook/email
connectors and session recording/backups are not part of this release baseline.

## Validate Before Cutover

### Minimum App Migration Checklist

Use this checklist even if the destination keeps the app's current single-tenant
profile. A new package is not an automatic authority/data conversion tool.

1. **Pin and identify both versions.** Record the current working pin, release
   branch/source commit, archive checksum/provenance and any dependency patches.
   Record the intended destination identity before updating. Keep the previous
   artifact and lockfile/install evidence available; do not rely on a moving
   branch name as the recovery artifact.
2. **Back up the complete state and prove restoration.** Inventory system/app/
   Fabric files, retained storage bytes/metadata, KV state where used, and the
   private credentials/configuration needed to reopen them. Use the target's
   supported consistent snapshot/stopped lifecycle, not a copy of just a live
   SQLite main file that omits WAL state. Restore into an isolated representative
   copy and verify it actually opens before attempting conversion. See
   [backup/restore boundaries](../backend/migrations/backups.md).
3. **Separate canonical authority from app rows.** Identify existing canonical
   users, credential/session state, roles/permissions, organizations/memberships
   and platform-service tables. Plan their system-plane target separately from
   business records. Preserve user/membership identities needed by app foreign
   keys; provision the framework's minimal local anchors rather than recreating
   password/profile/role copies in app tables. See
   [migration planes](../backend/migrations/data-planes.md) and
   [Guardian references](../backend/schema/guardian-references.md).
4. **Map organization ownership and Fabric placement explicitly.** If converting
   to multi-tenancy, assign existing users, business rows, files and workflow
   history to real organizations, including the Administration Organization's
   own app workspace. Decide shared-row versus tenant-file isolation and declare
   the corresponding realms/schema/migrations/readiness. Retain discriminators
   where shared-row isolation still needs them. Moving to an independent file
   does not remove user ownership or row permissions. See
   [organization assembly](./organization-assembly.md) and
   [Fabric placement](../backend/fabric/placement.md).
5. **Reconcile resource boundaries and credentials.** Review declared Resources,
   generated query/CRUD/Sync permissions, field/owner rules, public paths and
   authentication redirects. Reissue or migrate credentials only through the
   appropriate supported lifecycle; test existing API keys' live role scope,
   signing requirements, expiry and revocation. Do not keep a legacy broad route
   or fabricated tenant selector as a workaround for the new boundary. Use
   [Resource policies](../backend/resources/policies.md) and
   [Guardian API keys](../backend/guardian/api-keys.md) for the current contracts.
6. **Keep Torrent's persisted code references replayable.** Inventory legacy
   definitions, handler names, immutable graph/activity versions, waiting/retrying/
   paused runs and retained private state. Register the exact required code before
   recovery, then prove interrupted runs recover in the isolated copy without
   deleting their history. Review payload-redacted progress and any old UI that
   expected raw inputs/results. Package updates do not rewrite old definitions
   or make external effects exactly once. See
   [legacy workflow compatibility](../backend/torrent/legacy-workflows.md),
   [definition versions](../backend/torrent/definitions.md) and
   [recovery](../backend/torrent/recovery.md).
7. **Check separately maintained and copied frontend code.** Review native SDK
   version/provenance, public client/callback registration and local credential
   storage; framework installation does not update a sibling preview SDK. Compare
   app-copied UI with the applicable component/API changes, including auth/scope
   readiness and acknowledged mutations. Apply app-specific changes deliberately
   rather than assuming an updater rewrites them. Check
   [native SDK boundaries](../backend/native-auth/index.md) and
   [source-copied UI](../cli/tooling/source-copy.md).
8. **Validate the converted copy and its rollback path before cutover.** Prove
   ordinary login/registration/account actions, role and API-key revocation,
   owner FKs, scoped reads/writes/realtime, storage and workflow restart behavior
   under the app's actual modes. In multi mode include two customer organizations
   and app-only/mixed-role Administration members. Then test restoring the
   pre-conversion backup with the retained old pin. Record the cutover/restore
   procedure and keep recovery artifacts until the result is accepted.

These are app-specific migration responsibilities, not steps a generic updater
silently performs. Database `down`/package rollback is not automatic restoration
of every converted app effect. Execute any real migration, restore or deployment
only against the explicitly authorized target and lifecycle.

Do not erase live data, run migrations, deploy or regenerate an app as part of a
routine documentation diagnostic. An update rollback protects managed install
state, not every arbitrary application effect.

## Opting Into Adaptive Profiles After Provisioning

Zero 2.6.0 extends Guardian with fixed additive SYSTEM substrates. These
instructions apply to that release; an older installed package does not gain
support for its configuration flags without a framework upgrade.

1. Preserve the existing package pin and a tested SYSTEM/application/tenant
   backup. Verify the actual installed version/commit rather than the docs page
   alone. Apply the package update to an isolated populated copy first.
2. Configure the desired [own-profile fields](../backend/guardian/user-profiles.md)
   and optional [contacts](../backend/guardian/contacts.md),
   [avatars](../backend/guardian/avatars.md) and
   [presence](../backend/guardian/presence.md). Existing member roles do not need
   administrative grants to edit their own enabled fields.
3. Apply the known SYSTEM migrations under the deployment's normal allowed
   migration procedure: 039 profiles/policy/revision, 040 presence, 041 contacts,
   042 avatars and 043 restricted completion. Missing/incompatible storage with
   migration disabled is blocked, not automatically repaired. A guessed manual
   table or removing validators is not a supported shortcut.
4. Ensure existing Storage is enabled for private avatars. Fabric presence needs
   the exact same public contribution in gateway and actual actor realms.
   Profiles/contact proofs/private avatar receipts remain SYSTEM identity data;
   optional field choices do not add arbitrary columns to every customer file.
5. Choose [required completion rollout](../backend/guardian/profile-completion.md)
   deliberately. New signup/invitation gates and `existingUsers: 'onSignIn'` are
   different choices; the default does not silently lock out all old accounts.
   Enable/qualify email and MFA delivery before enforcing those separate gates.
6. Use the [packaged profile UI](../frontend/guardian/profile-settings.md) and
   include configured proof/completion entrances in any explicit public-path
   override. Native writer scopes are explicit and must be registered/requested;
   existing default native scopes are not broadened automatically.
7. Run read-only [Doctor inspection](../cli/doctor/infrastructure-inspection.md),
   then prove ordinary login, signed-out recovery, profile CAS, disabled-feature
   omission, private image delivery, live revocation and presence across the
   app's real topology. Exercise retained state after restart. Keep the rollback
   package and backups until the isolated and deployed validation is accepted.

Changing configuration requires restart/recomposition. The generation-bound
profile policy retires older in-flight writers; replaying A after A→B→A does not
reactivate its old runtime authority. Policy clocks are not database-editable
role customization or a browser settings override.

See [migrations](../backend/migrations/index.md),
[data planes](../concepts/data-planes.md), [mode selection](./choose-modes.md),
[verification](./verification.md) and [release tooling](../cli/tooling/releases.md).
