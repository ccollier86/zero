# Changelog

All notable Zero Platform changes are tracked here.

## 2.21.0 - 2026-12-31

- Add [createFabricWalConfig](docs-next/backend/fabric/placement.md#incremental-writes-with-a-warm-cache) for incremental file writes with FULL synchronization, optional snapshot readers and pressure-aware checkpoint scheduling. Existing HOT placement still saves the whole image on each on-write commit. Registered HOT reads avoid a full image copy.
- Bound [pending KV mutations](docs-next/backend/kv/concurrency.md#pressure-and-admission), share strict syncs across ready writes and retire journal records covered by a durable checkpoint. Handle `KV_OVERLOADED` and keep the checkpoint and journal together for backups and rollback.
- Pace local storage cleanup and allow [bounded multipart transfers](docs-next/backend/storage/cloud-drives.md#tune-multipart-uploads) on S3 and R2. Transfers remain serial by default.
- Update DOMPurify, parse5, Vite and the locked es-toolkit and semver versions to address six dependency audit findings.
- Pin Bun 1.5.0 for development and new apps. Existing apps still support Bun 1.4.4. No schema migration is required. [Upgrade and transition instructions](docs-next/guides/upgrade.md#2210-incremental-storage-and-bun-tooling) cover draining owners, rebuilding actors and verifying recovery.

## 2.20.3 - 2026-12-21

- Fix an intermittent [Google and GitHub sign-in](docs-next/backend/guardian/social-login.md) failure when required Sync rejects the initial signed-out connection. The browser finishes the provider return once and shows the specific cancellation message if the user cancelled. Rebuild browser assets after updating. No new migration.

## 2.20.2 - 2026-12-21

- Native viewer-facing times, civil day filters and quiet hours follow the authorized Guardian regional preference. Apps can override the display zone, offer a shorter list of profile choices and subscribe to acknowledged profile saves. [Viewer time zones](docs-next/frontend/runtime/time-zone.md)
- Correct date-only form and table round trips, local midnight grouping and DST handling in instant editors. Durable jobs, calendar recurrence and machine exports keep their existing contracts. No schema migration.

## 2.20.1 - 2026-12-19

- Preserve an unsent browser refresh while offline. The protected workspace
  resumes on reconnect. A tab waking after signing can rebuild an expired,
  unsent draft once. [Browser recovery](docs-next/frontend/runtime/scope-transitions.md#interrupted-browser-refresh-source-checkout)

- Expand [Zero's animated icons](docs-next/frontend/design-system/icons.md)
  from 65 to 773 with 327 more Lucide icons and 381 Hugeicons. Keep prior names,
  aliases and Paperclip's `default-loop` animation. Use the expanded pack for
  matching platform controls. Share the installed registry in `zero add`.

## 2.20.0 - 2026-12-18

- Enable [Google or GitHub sign-in](docs-next/backend/guardian/social-login.md)
  independently in Guardian. Existing users can connect or disconnect providers
  from Account security. Hosted desktop and mobile sign-in keeps Zero consent and PKCE.
- Add SYSTEM migration 056 for provider identities and expiring sign-in attempts.
  Follow [the upgrade steps](docs-next/guides/upgrade.md#zero-2200-provider-sign-in).
  Both providers default to off. Existing accounts are never linked by matching email alone.
- Run `zero plugins --list` and `zero plugins setup` for built-in providers.
  Repair browser imports for `zero add components/auth`.
- Retain [R2, S3 and CDN delivery](docs-next/backend/storage/cloud-drives.md) from
  2.19.0 and validate the existing cloud schema on managed file-backed servers
  when automatic migrations are off.

## 2.19.0 - 2026-12-18

- Choose [local disk, Cloudflare R2 or Amazon S3](docs-next/backend/storage/cloud-drives.md)
  per managed application or organization drive. Existing drives stay local
  until explicitly moved. Retain the Storage API, access checks and quotas.
- Add optional [CDN delivery](docs-next/backend/storage/cloud-delivery.md)
  with Cloudflare Worker authorization, signed CloudFront URLs and explicit
  public image release and withdrawal. Show placement and delivery actions in Studio.
- Follow [the upgrade guide](docs-next/guides/upgrade.md#zero-2190-cloud-storage)
  for SYSTEM migration 055 and resumable moves. Provider tests use local fixtures.

## 2.18.0 - 2026-12-18

- Add an opt-in [floating inbox](docs-next/frontend/messaging/workspace.md#floating-chat)
  with private unread counts, filters and up to eight minimized chats.
  Restore a chat without leaving a form. Share one workspace with an optional
  Messages page. A phone uses a full-screen Zero dialog.
- Keep draft text, staged files, pending sends, reviewed clips and reading
  positions in the current signed-in host. Minimize to stop capture. Keep
  read acknowledgment and alerts tied to the visible conversation.
- Align settings icons, labels, switches and the conversation name action.
  Use the [server-first upgrade](docs-next/guides/upgrade.md#zero-2180-floating-chat).
  There is no schema change from 2.17.0.

## 2.17.0 - 2026-12-18

- Scroll through [recent chats and People](docs-next/frontend/messaging/workspace.md#browse-the-inbox).
  Preview the latest message without marking it read, mute from either menu
  and reopen an existing direct chat with an eligible person.
- Browse private media, files, links and email addresses in conversation
  settings. Drop files into a draft. Improve reactions, tooltips, bubble
  corners, panel borders and composer focus across themes.
- Keep idle messaging streams alive and recover temporary read interruptions
  silently. No automatic resend. Follow the [server-first upgrade](docs-next/guides/upgrade.md#zero-2170-chat-inbox)
  for private messaging indexes 016 and 017.

## 2.16.1 - 2026-12-18

- Keep active-chat alerts quiet in older browser tabs during a [mixed
  version rollout](docs-next/guides/chat-alerts.md#mixed-client-versions).
  Read the original 2.16.0 mention format too. No new migration.

## 2.16.0 - 2026-12-18

- [Mention current participants](docs-next/frontend/messaging/workspace.md#mention-someone)
  in direct and group chats. Selected mentions can sound without interrupting
  an active chat with a toast. Private migration 015 preserves old messages.
- Add [three selectable sounds](docs-next/frontend/notifications/sounds.md),
  previews, volume, quiet hours, Do not disturb, status-based silence and
  personal mutes for conversations and people.
- Show Guardian status rings and a status submenu in the AppShell footer.
  Direct chat shows elapsed Away time from confirmed presence.
- Fix State Sync subscription with managed Guardian session checks. See
  [setup and upgrade](docs-next/guides/chat-alerts.md) before rollout.

## 2.15.2 - 2026-12-17

- Apply the [active Zero theme](docs-next/frontend/messaging/workspace.md#theming-the-workspace)
  to chat typography, message corners, control sizing, voice playback and
  motion. Carry the selected avatar shape into group and member pickers.
- Follow the theme's sign-in palette, card padding, shadow, verification
  fields and mobile navigation sizing. Preserve touch and zoom safeguards.
- No new migrations. Rebuild the matching browser code and styles. Apps
  on 2.14.1 still need the [server rollout](docs-next/backend/messaging/configuration.md#messaging-realm-upgrade-after-2141).

## 2.15.1 - 2026-12-17

- Show **Start a group** only when the server advertises exact group reuse.
  Keep ordinary messaging and search available without the shortcut.
  Hide the add-member picker at capacity and restore it when a place opens.
  Skip assistant discovery when the app has no assistants for this user.
- This patch keeps messaging realm 14. Apps coming from 2.14.1 still need
  the [2.15 chat rollout](docs-next/frontend/messaging/workspace.md#upgrading-an-existing-chat-app).

## 2.15.0 - 2026-12-17

For the local Zero updater, follow the [chat rollout checklist](docs-next/frontend/messaging/workspace.md#upgrading-an-existing-chat-app).
Messaging apps need the matching server and private migrations 012–014
before enabling the new client. Custom messaging adapters need the new
history and read-sharing methods. Updating a package leaves app data in place.

- Improve the [chat timeline](docs-next/frontend/messaging/workspace.md#conversation-timeline)
  with local day separators, grouped messages, exact sent times, optional
  avatar actions and a compact phone composer. Preserve the reading position
  when the transcript resizes. Add conversation search and an animated
  return to the latest message with an arrival count.
- Add a plus menu, camera capture hints, private image and video previews,
  voice recording with local review, and optional audio and video call
  controls driven by the application.
- Open a [separate group](docs-next/frontend/messaging/workspace.md#starting-a-separate-group)
  from a direct chat. The optional `reuseMatchingGroup` creation flag reopens
  a matching active membership. Messaging migration 012 indexes retained
  ordinary group rosters. Update the server before enabling the shortcut.
- Retain read-only [past groups](docs-next/frontend/messaging/workspace.md#past-groups)
  after a voluntary departure. Rejoining excludes messages from the absence.
  Add mutually enabled [read times](docs-next/frontend/messaging/workspace.md#sharing-read-times)
  for new direct messages. [Messaging migrations 013 and 014](docs-next/backend/messaging/configuration.md#messaging-realm-upgrade-after-2141)
  start with no prior departure grants or read consent.
- Improve phone and tablet [sign-in](docs-next/frontend/guardian/auth-primitives.md)
  and [AppShell](docs-next/frontend/app-shell/configuration.md#workspace-height-and-document-flow)
  sizing. Keep touch inputs at least 16 CSS pixels, preserve pinch zoom and
  keep the sidebar toggle reachable when the workspace scrolls.
- Keep search and past-group results current when the author edits or
  deletes a message. Clear an open read time on block, release hidden
  media previews and return keyboard focus after voice recording. Keep
  landscape navigation clear of cutouts and close the mobile menu when
  a route change succeeds.
- Keep the [message field and Send button](docs-next/frontend/messaging/workspace.md#mobile-keyboard)
  in view as the keyboard opens, the browser pans or the app resizes.
  Preserve focus during a send and let long drafts scroll in short panes.

## 2.14.1 - 2026-12-16

- Preserve a [durable native approval](docs-next/backend/native-auth/framework-client.md#durable-installation-credentials)
  when its storage acknowledgement is lost. Withhold access until the SDK
  reloads the matching grant and validates a fresh renewal.
- Report a changed installation key as `key_lost`. Keep temporary signer
  lockout retryable and preserve saved credentials for repair. No new
  migration or issuer protocol change is required from 2.14.0.

## 2.14.0 - 2026-12-16

- Add opt-in [durable native renewal](docs-next/backend/native-auth/framework-client.md#durable-installation-credentials).
  Guardian can bind the installation at approval and challenge signed requests
  with issuer time. The TypeScript client supports transactional host storage,
  bounded recovery, proactive renewal and typed retry decisions.
- SYSTEM migration 054 tracks one pending rotation per participating family.
  Optional late replacement requires fresh proof and two live application
  checks. Keep the same family lifetime and rotation limits.
- Browser recovery preserves pending proof across unrecognized gateway denials.
  Guardian audits user generation changes even when zero browser sessions close.
  Follow the [server-first upgrade plan](docs-next/guides/upgrade.md#durable-native-renewal-in-2140).

## 2.13.0 - 2026-12-11

- Add [Calendar](docs-next/backend/calendar/index.md), opt-in scheduling on a
  private Fabric file per current scope, with Guardian grants, bounded live
  queries, native reservation enforcement and scoped audit evidence.
- Mount the [staff workspace](docs-next/frontend/calendar/connected-workspace.md)
  for day/week/month/list, calendar management, optional visit progress and
  recurring appointments. Configure [self-booking](docs-next/backend/calendar/self-booking.md)
  separately. The local demo is not a data source.
- Jobs and Torrent drive recurrence extension and enabled reminders. Keep
  worker entries and dependencies installed alongside the server bundle.
  [Inspect existing owners first](docs-next/cli/doctor/calendar.md); package
  installation neither enables the service nor converts a Calendar file.

## 2.12.0 - 2026-12-11

- Guardian contains browser refresh replay to a proven family by default.
  Use `auth.refreshReplayPolicy: 'account'` for account-level containment.
  Inconclusive legacy lineage still escalates. A delayed rejection no longer
  deletes the page cookie belonging to a newer login.
- The browser SDK coordinates signed, bounded lost-reply recovery. Native
  clients can opt into installation-bound recovery and proactive renewal.
- Torrent fences a lost owner and recovers in place under a new generation
  after safe drain. Monitor `GET /api/ready` separately from uptime.
- SYSTEM migrations 052 and 053 are additive. Review the
  [upgrade and rollback checklist](docs-next/guides/stupify-auth-recovery.md)
  before shipping. Do not downgrade over a newer migration ledger.

## 2.11.1 - 2026-11-20

### Private native messaging photos

- Add synchronous application-owned messaging relationships for current direct
  recipients and managed house/team groups, with admission epochs that fence
  prior-conversation history, files, typing and notification audiences after
  transfer or readmission. Ordinary everyone/contact defaults stay unchanged.
- Add optional runtime-only `auth.userAvatarReadPolicy` with explicit identity
  and version. Current application relationships/Guardian permission checks
  narrow private peer metadata and byte delivery; they cannot bypass session,
  account, selected organization, native consent or current-photo fences.
- Project revisioned private photos into already-admitted native chat directory,
  participants, contacts and previews. The workspace uses authenticated delivery
  and per-mount temporary URLs rather than requiring public publication.
- Refresh peer presentation independently of conversation revisions; retire
  removed, denied and replaced photos, abort late reads and release temporary
  URLs on current-account/scope replacement. Keep anonymous support and custom
  sources compatible with their prior optional presentation behavior.
- Preserve legacy peer-read behavior when no policy is configured. Applications
  with restricted audiences must supply their canonical relationship policy;
  the framework does not invent house, department or staff-roster rules.

This patch is independent of Calendar. It adds no database migration or
dependency and does not change existing photo identities. Use the exact
committed-main source/local archive and SHA-256 recorded in the external
release qualification receipt and selected by `zero-release`. The version
heading alone does not identify qualified archive bytes, imply npm publication
or authorize an application deployment.

## 2.11.0 - 2026-11-16

Integrated local workers and optional durable schedules, with Guardian/Fabric/
Torrent admission, native operator controls and explicit recovery boundaries.

- Add fair bounded asynchronous work pools, fixed typed worker-task catalogs,
  reusable isolated Bun processes and scoped `zero.workers.run()` admission.
  CPU work stays off the request event loop; children receive only their explicit
  environment. Cancellation does not release physical capacity before actual
  settlement, and uncertain dispatched tasks are never automatically replayed.
- Add opt-in `jobs` configuration and the `zero.jobs` facade, native HTTP/SDK/
  live hooks, private per-scope Fabric files and a guarded `JobsWorkspace`.
  One-off and explicit-timezone cron schedules retain exact definition/workflow
  pins, permanent receipts, fenced claims, bounded misfire/overlap behavior and
  restart reconciliation. Torrent remains the workflow/retry executor.
- Use indexed due discovery and completion-driven scope refill instead of a
  whole-batch barrier or opening all idle databases on every tick. SQL/authority
  leases are not held while waiting on providers or pool capacity. Defaults are
  finite, fair limits rather than unbounded concurrency.
- Preserve each pooled callback's submitting async context across refill,
  cancellation and thenable assimilation. Do not borrow another request's
  retired audit/authority frame. Reject failed final-edge audit context capture
  before actor dispatch as not-started, releasing its shared authority lease
  instead of retaining a healthy actor indefinitely as an unknown write.
- Append semantic job transitions atomically through the existing private source
  outbox. Background ticks do not inherit an HTTP request's audit lifetime;
  polls, claims, replay and unchanged live authority checks stay quiet.
- Preserve canonical jobs realm migration identity in official source/bundled
  builds, and keep retained source actors fixed to the installed package. Add
  source-only Doctor guidance for short automation handoffs rather than long
  awaited provider work on a sequential database lane.
- Retain the existing local scheduler and its root `JobDefinition` type. The
  new root durable type is `DurableJobDefinition`; dedicated jobs exports retain
  `JobDefinition`. Existing cron, messaging and workflow APIs remain compatible.

Workers and durable jobs are additive and disabled unless explicitly configured.
Enabling jobs against retained SYSTEM state requires normal explicit migration
preparation for its ownership catalog; do not edit database ledgers manually.
This is the source/local release lane, not a public npm or multi-host deployment
claim. Calendar backend integration and the proposed backup service are not
included. See the workers, durable jobs and JobsWorkspace guides for supported
composition, configuration and recovery limitations.

## 2.10.5 - 2026-11-14

Native vector-query optional-parameter compatibility.

- Omit undefined optional native parameters for HNSW, IVF and DiskANN instead
  of passing present-but-undefined properties to `@zvec/zvec`. This fixes ordinary
  HNSW searches failing with `VECTOR_OPERATION_FAILED` when no radius was set.
- Preserve explicit `linear: false`, `radius: 0`, configured tuning, per-query
  overrides and the selected family's candidate/probe option. Do not invent
  application defaults or weaken the existing sanitized native-error boundary.
- Apply the same correction to the dense leg of native hybrid retrieval;
  structured filters, scope checks and output projection remain unchanged.
- Add real installed-engine HNSW regressions with 1,024-dimensional synthetic
  vectors, filtered/hybrid searches, explicit false/zero, invalid input and reopen,
  plus exact parameter-shape checks for all three families.

No database migration, vector reindex, new dependency or application source
change is required. Existing all-supplied query tuning remains valid. Qualification
for this patch uses the explicitly approved focused release path, not a new
complete framework sweep; see the exact archive's qualification receipt for
platform coverage and the retained earlier diagnostic failures.

## 2.10.4 - 2026-11-13

Browser-compatible native consent callbacks without relaxing redirect admission.

- Give native consent HTML a request-specific `form-action` source for its
  already registered callback. Permit only that private scheme or exact network
  origin alongside `'self'`, not every configured callback or a wildcard.
- Keep error pages self-only, disable scripts/frames as before and retain
  same-origin form Origin checks plus no-referrer/no-store callback redirects.
  Redirect registration, PKCE, state/nonce, account ownership, single-use codes
  and live authorization remain unchanged.
- Exclude callback paths and query values from policy serialization so URL
  delimiters cannot become policy directives. Protocol validation still owns
  exact registered callback matching.
- Add actual Chromium approval/cancellation, custom-scheme and cross-origin
  HTTPS callback observations, successful code exchanges and a synthetic
  self-only negative control. Do not log code-bearing URLs or browser errors.

No database migration, session reset, SDK configuration change or new dependency
is introduced. Rebuild the server and start a fresh authorization attempt after
updating; a request already consumed by the old browser failure stays single-use.

## 2.10.3 - 2026-11-10

Explicit first-time permission bindings for existing single/simple accounts.

- Add `auth.authorization.initialRoleAdoption` for an intentional upgrade from
  the installed empty version-1 single/simple registry to an exact newer
  registry version. List only the existing role keys receiving their first
  explicit, bounded permission templates.
- Keep the default retained-role reactivation guard, reused/older-version
  rejection, live permission checks and all other authorization profiles intact.
  This is not a general retired-role revival or ownership-adoption switch.
- Commit the manifest and per-role adoption audit evidence atomically, without
  rewriting account IDs, password hashes, roles or web/native credential families.
  Exact restarts are idempotent; remove the acknowledgement before a later
  semantic registry upgrade.
- Qualify the populated transition, member denial, rollback and retained web/native
  refresh state through managed file-backed restarts with synthetic identities.

No database migration, application deployment or provider change is introduced.
Bun 1.4.4 remains required. See the Guardian RBAC upgrade instructions.

## 2.10.2 - 2026-11-04

Native chart-axis layout and consistent analytical inspection. This patch
includes the previously released auth, avatar, logging, DataTable, blog and
messaging foundations; it does not require a database migration or deploy an
application.

- Give Cartesian numeric-unit and independent-axis captions separate reserved
  lanes instead of colliding with the highest tick. Handle left, right and dual
  axes in vertical and horizontal layouts, including a single right-hand axis.
- Measure displayed tick formats with the actual chart typography and remeasure
  after token, webfont and container changes or initially empty data receiving
  observations. Add optional pure presentation inputs to the headless layout;
  existing three-argument calls remain supported.
  Reuse Zero's shared presentation subscription for marker-only theme, mode,
  density, surface/page and native-preference changes without a data update.
  Reserve font-relative bottom-tick descenders after those density changes.
- Bound dense/long statistical, matrix, Realtime and Arc Line/Bar labels to
  their available cells. Preserve full labels, units and exact values in native
  titles and accessible companions without rewriting measurement domains.
- Hide analytical inspector portals offscreen or in a hidden document without
  treating tooltip scroll dismissal as a new chart selection. Keep existing
  explicit selection clearing, keyboard/touch behavior, motion and palette.
- Include the end-to-end native messaging administration workspace design and
  acceptance plan in the documentation. `MessagingManagement` remains planned,
  not an implemented export; the existing messaging backend/workspace is
  unchanged by these design documents.
- Add actual Chromium text-box, responsive typography and offscreen-inspector
  regressions alongside source-copy, public-entry and reactive-facade checks.

Bun 1.4.4 remains required. No dependency, authentication policy, migration,
application data, legacy theme or underlying chart-engine change is introduced.

## 2.10.1 - 2026-11-03

Human-readable native password recovery and fail-closed denied table views.
Use the exact qualified committed-main source/local archive; this is not an
application deployment or npm publication.

- Replace the password form's manual “Email token” fallback with distinct
  missing, invalid, expired, already-used and wrong-action recovery states.
  Add `forgotPasswordHref` for app-specific recovery routing. Setup retains
  administrator-resend guidance and its separate server action.
- Offer inspection-only Retry after transient or malformed link responses.
  Bound native form inspection at 15 seconds and cancel retired reads through
  optional `inspectActionToken(token, signal?)`; never consume a proof or send
  another email merely to display/retry a page.
- Preserve the configured request cooldown, five-minute default, rate limiting,
  generic non-enumerating responses, expiry, consume-once and current-account
  checks. Show a live policy-driven waiting-period message and disable resend
  until it expires; never resend automatically. Public config exposes only the
  installation-wide duration, not recipient-specific suppression state.
- Prevent rapid duplicate submissions, stale callbacks and old-link drafts.
  Require an explicit matching-account password-updated response for success;
  keep ambiguous writes unconfirmed without automatic replay. A host success
  notification failure cannot turn an accepted reset into a failed operation.
- Preserve that exact acknowledged result across AppProvider's required
  signed-in-session retirement. A memory-only client/link/action binding keeps
  the remounted form from misreporting a successful reset as a used-link error;
  it cannot grant authority or transfer success to another link/account/client.
  If retiring an SSR document requires a full navigation, replace the spent
  password-link URL with the configured fresh sign-in page. Keep the old
  session/data purge and require the core's current cleanup acknowledgment;
  never infer success from URL flags or persist password/link receipts.
- Add named account/new-password autocomplete fields, POST form semantics,
  no-store/referrer-free action requests and secret-free form diagnostics.
  Password-manager markup does not guarantee any specific extension's vault
  behavior. No passwords or raw links are added to audit metadata.
- Exercise native email/request/reset/login/used-link/default-cooldown behavior
  in real Chromium against managed compliance logging, plus transient read
  interruption and response loss after an actual committed reset.
- Withdraw retained server-source rows immediately on a definitive foreground
  SDK 401/403 or required-audit-admission denial, even while global auth is
  still ready. Retire cached/speculative pages, live arrival evidence, selection,
  editor presentation and old view provenance without an exit animation.
  Apply the same hard fence to native MasterDetail's outgoing detail crossfade.
  Retry must read again; a subsequent 503 cannot restore the rejected page.
- Preserve same-scope transient-error retention, current query/page controls,
  independent global authorization and the existing accepted-write boundary.
  An accepted write followed by a denied refetch is not replayed as a write.
  Apps using native DataTable/DataTableView need no reload or copied-table fix.
- Reduce the default logging delivery batch from 256 to 64 events so a large
  historical backlog yields the private audit writer more often to foreground
  read-evidence receipts. Preserve every event, atomic receipt preparation,
  bounded admission, original deadlines and explicit finite batch overrides.

No database migration, account recreation, mail-provider change or minimum-Bun
change is introduced. Bun 1.4.4 remains required; rebuild matching assets.

## 2.10.0 - 2026-11-02

Private avatar consumer updates and a deliberate native runtime prerequisite.
This is a source/local release candidate until its exact committed archive is
qualified and selected from main; it is not an application deployment or npm
publication.

- Correct native own-account metadata saves under compliance admission. Managed
  HTTP, Sync and acknowledgment fences use declared trusted policy properties,
  without weakening account/session/role/tenant/revocation checks or the
  conservative legacy fingerprint contract.
- Preserve already-open built-in-policy Sync readers across ordinary metadata
  saves, preventing an unnecessary permission reset from retiring profile or
  avatar editors. Keep full-property fencing for custom read-policy branches,
  legacy stores and resource mutation commits.
- Add default-on `UserPropertiesForm.disableSaveWhenUnchanged`, changed-only
  sequential writes, absent/default preservation, independent drafts, immediate
  duplicate-submit locking, newer-typing protection, retired lifecycle callbacks
  and honest partial/uncertain reconciliation. No automatic mutation replay.
- Append durable value-free own-property and personal-profile change audit
  events at the canonical transaction boundary. Preserve the affected account
  and explicit safe field descriptors through the existing private Fabric audit
  path. Retain existing evidence; do not backfill invented successes.
- Bound worker batches by Fabric's structural node budget as well as bytes and
  count, preventing dense audit bursts from repeatedly failing a valid source
  queue. Preserve validation, original event identities and commit-bound receipts.
- Include the cross-process file fence in bounded auth commit admission, using
  the existing total deadline before any SYSTEM/application transaction starts.
  Run the mutation once; preserve final authority checks, synchronous identity
  projection, cancellation, file-identity fences and not-committed/unknown
  outcomes. This closes a refresh conflict exposed by the isolated hot-load
  regression, not by relaxing validation or adding frontend request retries.
- Keep read-only automation status polling off the shared commit lease, with
  live authority rechecked before and after the actor response. Mutations and
  unknown-write settlement retain their existing commit-bound protection.
- Separate matched actors' SQL-phase proof from hot durability acknowledgment.
  Protocol-v4 messages are scoped to the exact live write request and release
  commit authority after its SQL ends, without releasing the writer FIFO or
  returning success before durability. Preserve conservative unknown-generation
  fencing without proof; reject duplicate, foreign, read and stale phase signals.
  Rebuild application/actor bundles together from the updated package.

- Show saved authorized private profile photos in the selected-account header
  of managed user controls, retaining the existing initials fallback, layout,
  role/status badges and current account/scope authorization.
- Publish accepted same-client avatar commands through the native facade so
  persistent sidebar, profile, audit and admin-header consumers update after
  upload, replacement or removal without another Save or full page reload.
  Fence late old responses and retire temporary object URLs. No raw private
  avatar table or public image URL is introduced. This does not add a new
  cross-device directory subscription.
- Require Bun 1.4.4 or newer for the repaired native asynchronous HTTP abort
  lifecycle. Bun 1.3.14 can crash outside Zero when a client cancels a response.
  An initial 1.4.0 candidate also stalled a separate child-response/file-writer
  probe; 1.4.4 completes both. Fail managed startup, build, scaffold/update and
  runtime Doctor early on an
  unsafe engine; preserve source-only diagnostics. Add a bounded native abort
  regression independent of Zero/auth/persistence, and pin qualification Docker
  recipes to the fixed minimum. No JavaScript cancellation workaround or
  reduced audit/auth validation substitutes for the runtime repair.
- Keep update/new/check subprocesses on the executing validated Bun binary.
  Generated apps declare the matching engine requirement. Update host, CI and
  Docker Bun and rebuild compiled executables, whose runtime is embedded.
- Admit only Bun's bounded, regular root `.bun-tag` installation marker as
  package-manager metadata. Exact archive file/content verification remains;
  archived reserved metadata, extra code, altered/missing files, marker links,
  directories and oversize markers are rejected with tested prior-state rollback.
- Align the test-only one-button sign-in fixture with native LoginForm's
  loading/authorization boundary. Its existing audit-failure/recovery and
  avatar assertions remain unchanged; production account guards are not relaxed.
- Declare modern app-owned Node types in generated projects and the installed
  payments consumer. Document existing-app setup: Square's transitive legacy
  Node 14 declarations must not become Zero's ambient TypeScript contract.

Updating this dependency does not upgrade the host runtime, convert databases,
alter migration checksums, recreate identities or clear Storage/logging state.
See the native-runtime/avatar checklist in the upgrade guide. Retain the exact
selected commit and archive checksum before adopting the update.

## 2.9.0 - 2026-10-31

Optional member-to-team messaging and named authenticated inboxes, using the
existing Guardian, private Fabric realm, Storage, Sync, Torrent and native
workspace. Existing everyone/contact messaging remains unchanged by default.
This is a source/local release, not npm publication or an application deployment.
Use the qualified committed-main archive and SHA-256 selected by `zero-release`.

- Add `messaging.portal: true` for applications whose ordinary members may
  message authorized operators but cannot discover/add peers, create groups or
  open internal assistants. Current server-side policy covers HTTP/SDK reads
  and writes, live projections, files, typing, jobs and notification admission.
- Add named `support.inboxes`, optional `defaultInbox`, destination-specific
  customer/operator Guardian requirements and optional existing assistant
  selection. Expose safe inbox descriptors and filtered reactive staff queues
  through the same `zero.messaging`/client facade. The native workspace adapts
  to a destination-only member panel and an operator inbox filter.
- Keep operator claims, current-owner reply fencing, private notes, human
  escalation, exact-intent recovery, presence and optional quiet-active-chat
  notification sounds on their existing services. This does not add an email
  bridge, external messenger connector or proactive staff-created member thread.
- Separate private-inbox and public-entry operator grants by canonical retained
  origin. Reusing a name cannot expose another destination's old queue,
  transcript, private files, typing or notification audience. Restoring the
  original destination restores current admitted access without relabeling rows.
- Preserve admitted staff peer history after portal enablement, but reject new
  sends to now-restricted member recipients, including membership-change races.
  Hide unusable retained contact requests without discarding forward cursors.
- Keep unchanged message and conversation-opening retries stable across
  unrelated configuration/display-label changes. Preserve exact old named-inbox
  receipts without rewriting them; changed caller intent still conflicts.
  Native receipt recovery retains `support.open` and never sends a second open
  merely because the first response was lost.
- Respect current destination bot selection for dispatch, handback and review
  retry. A bot left in the global registry cannot reactivate disabled support
  automation. Recover inbox-load failures and withdrawn queue filters through
  explicit native UI retries while retaining drafts and current authorization.
- Append private messaging migration `010` for bounded named-inbox queue
  indexes. Existing `001`–`009`, identities, messages, files and receipts remain
  intact; no application/SYSTEM schema conversion or account recreation is
  required. Back up retained state and restart matching package/source actors;
  ordinary private-realm migration admission must remain enabled for the upgrade.
- Refresh the optional payments package's frozen `follow-redirects` resolution
  to 1.16.2 for GHSA-mrwp-f3q8-3g9p. Provider versions and the payment facade
  are unchanged. Existing plugin consumers retain their own dependency locks;
  a framework update alone does not rewrite those transitive resolutions.

Updating the dependency does not enable portal mode, change tenancy, rewrite
application configuration/public tokens, run application migrations or deploy
an app. See the member-portal guide and 2.9.0 upgrade checklist.

## 2.8.0 - 2026-10-30

Activity auditing replaces the default raw-stage investigation view with
readable, correlated activities and inspectable historical results. This is
the source/local update after 2.7.0; use its qualified main commit and archive
checksum. Logging remains optional, and the update neither enables it nor
migrates or deploys an application automatically.

- Capture native committed navigation, displayed DataTable results and mounted
  MasterDetail lifetimes. Server-owned read receipts bind actual displayed
  positions, order and revisions to the current actor/session/scope/policy.
  Prefetch, optimistic data and hidden panes are not treated as viewed records.
- Retain bounded historical list versions, exact empty results, observed view
  duration and explicitly approved finite field differences. Current business
  records are never substituted for historical evidence, and browser activity
  is not represented as proof of human attention.
- Add typed application actions, custom authorized-result preparation and
  public display hooks through the existing logging facade. Custom SQL/joined
  results and bespoke views still need the documented app-owned integration.
  No application business text, clipboard contents or credentials are captured
  by these defaults.
- Present activities through the native live DataTable, user names/private
  photos, server-backed filters, standard 20-row pagination, exact rolling
  totals, retained row identities, managed historical dialogs and expandable
  original evidence. Current-record links require app domain authorization.
- Stop retaining routine successful HTTP transport and healthy delivery-renewal
  stages as audit activities. Failures, interruptions and required recovery
  evidence remain visible. Optional successful transport diagnostics stay
  separate from grouped activities; idle investigation does not generate a
  repeating self-audit trail.
- Correct public-asset audit admission without admitting private assets or
  public descendants of protected parents. Healthy initial acknowledgment uses
  a neutral pending state; blocked delivery, expiry and revocation stay gated.
- Strengthen collector sequencing, partial-acceptance recovery, retired-scope
  cancellation and delivery-worker liveness. Dedicated Fabric writers/readers
  and supervised delivery workers remain outside the application writer lane.
- Add private derived-activity/history migrations and restartable reconstruction
  while preserving original envelopes, signing identities, custody, holds,
  replay proofs, released migration checksums and business data. Rehearse a
  retained-state upgrade and rebuild matching source actors with the server.
- Keep declared build-asset reads on their admitted no-follow FileHandle;
  containment, source-snapshot and content-hash checks remain enforced.

Blogging, messaging and existing public APIs remain available. This release
does not add session recording, a backup/archive-import service, legal
certification or automatic semantic capture of arbitrary custom application
code. See the activity-auditing adoption guide and coverage matrix.

## 2.7.0 - 2026-10-28

Combined source/local release: native blogging and messaging, optional
notification sounds, and the people-first LoggingWorkspace. Features remain
opt-in. The saved release identity and SHA-256, not a moving branch or this
heading alone, identify the qualified archive. No existing application is
migrated, reconfigured or deployed by updating its package.

- Restore visible-end chat read admission after a delayed browser focus getter
  or missed focus event. A transition-bound animation frame or trusted input
  rechecks actual focus; blur cancels it. Full visibility/viewport/dwell and
  current-conversation checks remain required, and synthetic input cannot
  reopen the blur fence.

- Correct a rich-text round-trip that treated JSON key order as a new edit after
  an accepted save. Link/format combinations now remain clean; actual text,
  mark/value and array-order changes still require saving. Normalize editor mark
  order before merging adjacent runs; unsafe link schemes remain rejected.

- Polish growing-blog layouts and recovery: unique featured/page slots, balanced
  sparse grids, native loading skeletons, distinct empty/filter/failure states,
  real retry/reset controls and query-generation fences for public search.
  Publishing read interruptions retain but mask unsaved drafts; save/autosave and
  publication remain blocked until authorized reads recover. Ordinary directory
  refresh preserves managed author dialogs. Media/history have explicit read
  retry and first-run states. Existing persistence and publication rules remain.

- Blog recommendations omit the current article and duplicate identities, and
  correctly fall back to recent articles after removing unusable suggestions.
  Standalone RelatedPosts accepts an optional excludePostId; no publication,
  Storage or persistence behavior changes.

- LoggingWorkspace now presents current authorized people/photos and readable
  activity/table labels, with server-backed user/activity/table filters and
  app-authored `presentation` mappings. Exact retained IDs/codes move to a
  collapsed technical section; evidence, scope, admission and live DataTable
  semantics remain unchanged. Adds scoped `logging.people()` / `tables()`
  presentation APIs without a schema migration or public avatar publication.

- Completed the opt-in native messaging backend and managed workspace: private
  per-scope Fabric state, Guardian-fenced contacts/directory and groups,
  configured team membership, messages/reactions/read positions, private Storage
  files, existing presence rings and bounded transient typing. Accepted keyed
  rows remain visible during live updates and historical paging.
- Added named internal assistants and website/customer-portal support with
  concurrent Torrent jobs (bounded default/max 100), actual run activity,
  ownership epochs, human-first/AI-first handling, explicit handoff, assigned
  human resolve/reopen and retained operator review. Unknown dispatched calls
  are never automatically repeated. Public entries use expiring same-origin
  cookie capabilities, CSRF/session fences and entry-specific staff admission,
  not fake Guardian users or general Sync access. No email/Facebook connector
  is installed. Existing private migrations remain unchanged; queue/visitor
  changes are additive. Update client/server together and enable deliberately.
- Native peer-notification failures are discoverable through sender-only live
  review/counts and explicit dismissal. Group ownership does not expose another
  sender's work; current membership/history still applies, no provider draft is
  released, and dismissal never resends or fabricates delivery.
- Add opt-in, independently configurable chat/general notification sounds over
  one scoped feedback owner. The active, visible/focused native conversation is
  quiet; other conversations may alert. A chat notice selects only its own cue.
  Initial snapshots, reconnect history and muted/blocked media are never replayed.
  Toast suppression does not fabricate read/seen receipts. Existing native
  notification-effect receipts reconcile without rewriting or resending them.
- Add focused logging/messaging actor bootstrap exports so dedicated source
  entries need not import the app factory and unrelated services. Keep the
  existing exports compatible. Startup errors now retain only an allowlisted
  lifecycle phase for safe diagnosis; actor deadlines/admission are unchanged.
- Limit the modal recession height bridge to nonempty content surfaces. Empty
  controlled-dialog hosts no longer consume a flex slot and collapse neighboring
  workspace grids; existing modal skin and motion remain unchanged.

- Bind each Fabric writer-lane task to its submitting async context. A queued
  request or background delivery must not inherit a previous user's audit
  attribution or retired request lifetime. The deterministic regression fails
  before the repair; queue ordering, capacity and final authority checks remain.
- Preserve custom ContextMenu inline paint throughout its original 120ms native
  entrance using a transient Web Animation, avoiding the final-render restoration
  race. Browser qualification still covers native events, refs and keyboard/touch.
  Reviewed full-framework archive consumers now share complete install admission;
  explicit cold-I/O/performance gates run in owned windows without raised
  deadlines, skipped cases or automatic retries.

- Reworked the native logging investigation UI without replacing its live
  DataTable or relaxing audit admission: magnetic stream tabs, explicit
  connection state, exact server filters with removable criteria, readable
  outcome/evidence cells, origin-aware managed inspection and grouped evidence
  provenance. Narrow screens retain aligned columns inside ScrollArea. Retained
  rows survive batched arrivals and protected evidence masks during recovery.

- Preserve accepted first-use profile completion when publishing the real
  session unmounts its anonymous form. Cancellation/replacement before acceptance
  remains enforced, and genuine committed synchronization failures keep their
  explicit recovery contract. Added controller and actual-browser regressions.

- Preserve the retained Select math helper facade, cache repeated source-only
  Doctor resolution edges without raising inspection limits, and qualify old/new
  public paths from real consumer resolution. Browser/package fixtures now emit
  CSS separately instead of colliding with fixed JavaScript output names.
  Historical UI snapshots explicitly identify approved additive changes while
  protecting original theme bytes and app-owned copied files.

- Updated Zod to 4.6.6 and the source qualification graph to patched Undici
  7.30.1/Vite 7.3.7 after the release audit reported upstream security advisories.
  No AI features, application schemas or historic migrations were changed.
  Consuming apps still own their complete dependency audit and deployment gates.

- Added the working opt-in publishing implementation on the blog feature branch:
  one application-owned private Fabric database, Guardian-fenced draft/public
  snapshots, immutable history, CAS/idempotent writes, taxonomy and indexed search,
  private Storage media, optional bounded aggregate observations and managed SEO/
  sitemap-backed Magazine/sidebar-TOC public pages. The native workspace reuses
  Zero's DataTable, save/recovery guards, owned dialogs and selection-formatting
  controls. Historical author/UI-only preview notes below describe earlier slices,
  not a claim that the current publishing candidate is already selected for updates.

- Resumed the blog/author preview on current main without replacing the selected
  stable update. Preserved released migration 045, appended public avatars and
  author metadata as 046/047, retained all canonical migration/CSS build adapters,
  and added upgrade/preview-ledger preservation checks. The original preview
  remains available; conflicting preview receipts are never silently relabeled.
  Reconciled exact blog/palette/anchor frontend export additions without changing
  the original frozen public contract.

- Corrected the blog native-session scope split: an authorized manager with
  `profile` can read scoped authors without a write grant. All author mutations
  still require `profile:write`, current Guardian authority and accepted CAS.
  Added actual native-family tests in single/multi simple/advanced modes,
  including cross-scope denial, no accepted data/audit from rejected writes,
  and revocation.

- Added an opt-in managed blog author foundation with additive SYSTEM metadata,
  scoped author enrollment that preserves existing roles, separate draft/public
  profiles, Guardian-fenced server/browser facades, authorized live projections
  and transactional audit capture. Expanded own-profile fields can be enabled
  independently in existing projects. Added explicit optional public avatar
  publication without changing private Storage visibility or publishing existing
  images. Doctor and upgrade guides explain migration/privacy readiness. This
  remains a feature-branch preview; post storage/editor/automatic SEO are not
  enabled. Also corrected native Storage-reader cleanup so an exhausted upload
  is not rejected solely by a lock-release failure.

- Completed the recovered blog UI parity inventory: configurable inline search,
  rich author/category previews, floating TOC, real reading indicators, spotlight,
  retained gallery zoom/lens/thumbnails, composable native audio/video controls,
  managed newsletter openings and a scoped general command-palette controller.
  Restored the reference's title-over-image contained hero as the article default;
  the prior above-image treatment is an explicit editorial option. All use scoped
  Zero semantic tokens and existing overlay/scroll/focus owners. No blog backend,
  user schema, editor, telemetry or automatic publication is enabled.

- Added the UI-only blog family under `@zero/framework/blog`, with Magazine
  listing and contained-hero/right-TOC article defaults, scoped design tokens,
  cards, author/category parts, typed content blocks and managed media previews.
  Added a reusable rich CommandPalette built on the existing modal/command/
  magnetic/scroll owners, awaited selection and explicit shortcut opt-in.
  Editorial pagination is an additive shared variant; prior defaults and public
  branding remain intact. Publishing, user-backed authors, a block editor and
  automatic SEO integration are planned separately; no database migration,
  independent theme switcher, tracking or blog backend is installed.

- Keep CSS Tree's existing email CSS grammar validation intact in relocated
  server/compiled builds by bundling its public static-data entry instead of
  leaving runtime-relative JSON reads.

- Added the opt-in SEO foundation: typed site/layout/page metadata, canonical
  URLs, Open Graph/Twitter cards, bounded safe JSON-LD, language alternates,
  robots directives and robots.txt. File and native-plugin HTML share one
  serializer; preview noindex policy also covers docs and sitemap discovery.
  Published docs automatically contribute to the app-local sitemap. Manual
  entries no longer bypass known file-route auth/noindex requirements, and ISR
  retains SEO headers. No database migration, theme change or router rewrite.
- Fixed false core migration checksum changes between source setup and the
  official bundled server. The build retains trusted canonical source function
  identities for all core migrations, as it already did for logging migrations.
  Checks remain strict, existing definitions/ledgers are unchanged, and genuine
  migration edits still fail. Linux deployment qualification now seeds source
  state before compiled startup instead of testing only an empty bundle-first DB.

- Fixed required-audit UI masking retiring the session recovery controller
  before its final hydrated-document reload. Persistent recovery/collector
  ownership is separate from protected display gates; bounded attempts,
  current-scope checks and real-unmount retirement remain intact. Generated
  file-router browser regressions cover native sign-in/retry, protected SSR,
  new tabs, real audit SSE/table interactions and revocation. No database
  migration, weaker audit preset or application navigation workaround is needed.

- Corrected managed AI/email terminal audit provenance: provider-confirmed
  success now uses a trusted provider-origin envelope while retaining the
  caller's actor, scope, correlation and invocation identity. Admission and
  uncertain/rejected stages retain their original provenance; validation and
  authorization remain strict. Added real compliance createApp/SDK/Fabric
  regression coverage plus SMTP/Resend shared-path outcome and no-resend tests.
  No database migration or application workaround is required.

- Added an offline-only legacy-state boundary under `@zero/framework/migrations`
  for the admitted Zero 1.3 combined schema: approved plans, fresh private
  generations, original identity/credential/token/Storage/workflow preservation,
  typed row verification, ID-only app anchors and correct system/app ledger
  partitioning. Unknown schemas/checksums fail closed; normal app startup does
  not migrate live state. Pending imported workflows retain their state under
  recovery holds rather than acquiring guessed authority or silently failing.
  Their resumption still requires a separately reviewed authority contract;
  isolated app/UI work can continue with workflows disabled. Updated the
  PracticeIQ handoff and added installed-archive qualification.

- Restored public `EmailAttachment`, explicit provider attachment capabilities
  and `isEmailAttachmentDeliveryReady()` for both Resend and SMTP. Shared
  admission preserves exact owned bytes/MIME/inline IDs, rejects unsafe inputs
  and unsupported providers, and bounds aggregate raw files to 25 MiB while
  retaining v2's 100-file and zero-byte-file support. Console/noop can no longer
  silently discard attached documents; memory capture is not real delivery
  readiness. No database migration or application-local framework patch is needed.
- Added opt-in core logging through `createApp({ logging })`, with separate
  Fabric audit/operational databases, a supervised delivery subprocess,
  same-commit origin queues, scoped server/client APIs, authenticated SSE,
  optional browser observations and LoggingWorkspace. Worker restart/replay,
  bounded ingestion/reads, queue pressure and joined shutdown preserve source
  evidence. Existing Guardian audit remains intact and logging stays off by
  default. Managed compliance now enforces durable source admission, expiring
  delivery grants across UI/HTTP/Sync, signed checkpoint custody and private
  durable exports. App/system sources require file mode with FULL/EXTRA.
  The logging view uses DataTable's native live INSERT/motion/pagination paths,
  batches visual arrivals for 250 ms, and retains server-side user/activity
  filters without a separate reveal button or recursive refresh auditing.
  Additive core migration 045 registers private export metadata; existing
  migration definitions and the legacy-state boundary are preserved.
  This is not a compliance certification or automatic clinical instrumentation.
- Independent AI calls/jobs remain concurrent; new workflow fan-outs default to
  the supported bound of 100 and embedding batches to 32 parallel calls.
  Explicit ordering, pinned graphs, quotas and capacity limits remain honored.
- Added commit-acknowledged Torrent enqueue handoffs so short durable database
  handlers can schedule long AI/provider work without awaiting its activities.
  Existing eager start/event behavior, live authority and idempotent receipts
  remain unchanged. Upgrading does not rewrite app handlers or run migrations.

- Hardened optional payments plugin 0.2.1: Square checkout/plan changes honor
  sales pause, concurrent ownership lookups use independent recursion guards,
  checkout retries retain original return URLs, and idempotency conflicts keep
  an unresolved outcome. Canonical reads verify exact resource IDs; Stripe
  custom checkout/refund totals and captured refund balances are validated.
  Square minimum quantities and background lookup deadlines are corrected.
  Existing ledgers remain compatible; no database migration or reset is added.

- Added Square through the existing `zero.payments` / `client.payments` facade in
  optional `@zero/plugin-payments` 0.2.0, with explicit provider capabilities,
  Guardian scope, merchant/location verification, hosted checkout, scheduled
  subscription changes, invoice/payment/refund history, verified raw-body
  webhooks and reactive paid-entitlement projections. Checkout/order lineage
  preserves Zero ownership when Square selects a different buyer customer.
- Added trusted `getPayments(zero).charges` for custom-amount hosted checkout and
  tokenized direct charges on both Stripe and Square without a catalog product,
  customer or Zero user. Includes partial/full refunds, safe reads, operation
  receipts and durable merchant callbacks; no arbitrary-amount browser endpoint.
  Exact parameters survive lost responses, Square's non-idempotent mutations
  are attempt-journaled and resource-fenced, and unsupported provider semantics
  fail explicitly. Additive private plugin tables preserve existing Stripe
  receipts; there is no new core or application database migration.

- Added scope-bound Torrent definition authoring through
  `zero.workflows.definitions`: unpublished first drafts, revision-checked edits,
  immutable publication, active-head guards and bounded metadata paging. Native
  workflow HTTP routes can be disabled with `workflows.http: false` while keeping
  the managed runtime and app-owned HTTP/MCP admission. App endpoints preserve
  structured workflow error codes without exposing internal server errors.
- Added actor-preserving `zero.workflows.startOnce` and `getStartReceipt` with
  atomic, sealed start receipts, exact command replay and restart recovery.
  Additive SYSTEM migration 044 installs the permanent actor ledger and bounded
  usage accounting; application/Fabric schemas and existing migrations are
  unchanged. Added recursive `expr.object`/`expr.array` field mapping and inert,
  fingerprinted graph metadata. Upgrade cooperating runtimes together before
  publishing these new expression variants; downstream effects still require
  provider idempotency and uncertain-send reconciliation.
- Added `@zero/framework/drawers` and root/React exports for managed edge panels,
  contained nonmodal workspace inspectors and narrow-screen modal sheets. They
  share ModalManager ownership, guarded outcomes, nested popovers, theme, focus
  and Arc scroll treatment; responsive admission preserves an open editor's
  draft during resize. Drawer styles are additive; the original modal shell and
  legacy theme remain unchanged. Existing Sheet/Sidebar primitives remain available.
  Gesture detents, elastic dragging and snap-point APIs remain planned.
- Added the experimental messaging presentation/room-typing family under
  `@zero/framework/messaging` and `@zero/framework/components/messaging`, also
  exported by the root/React facade. Includes compact responsive conversation
  parts, magnetic highlights, shared ScrollArea, escaped messages, explicit
  delivery states, attachment/composer presentation and IME guards. Typing uses
  authenticated room membership, independent tab sessions, transient no-queue
  publication, bounded expiry, server-relative freshness and scope-safe retries.
  Hooks have an SSR fallback without creating clients. Durable chat persistence,
  Storage binding, AI takeover and external channel delivery remain planned;
  there is no new messaging database migration or `client.messaging` facade.
- Fixed normal and compiled application build output naming so JavaScript and
  component CSS entries cannot collide. The executable's configured filename
  remains unchanged. Added production-build and fresh installed-archive checks
  for the messaging family and updated the UI upgrade handoff to use main's
  pinned commit rather than the former UI feature branch.

- Added optional first-class SMTP delivery and IMAP receiving behind Zero's
  email facade, with shared environment configuration, Guardian/outbox
  integration, strict TLS/STARTTLS, MIME attachments and reply threading.
  App-owned mailboxes provide bounded UID paging, safe flags/moves, drafts,
  sent copies and live IDLE deltas with reconnect/resync/backpressure. Managed
  shutdown closes owned sockets; Doctor and generated config understand both
  modules. No new database migration or automatic private-mail ingestion.

- Fixed DataTable live/background refreshes hiding every existing row and
  replaying the initial loading reveal. Same-query requests now preserve the
  visible native rows, selection and editor drafts; accepted changes animate
  only row insertion/removal/reordering. Real first loads and changed-query/page
  loading remain distinct, including directional pagination and reduced motion.
- Extended fair authority admission to managed account registration, password
  changes/recovery, administrative user/MFA/property/role/tenant changes,
  API-key management, membership/onboarding mutations and native session
  exchange/rotation/revocation. Waiting remains outside SQL, password hashing
  and provider I/O; live authority and final commit fences still apply. No
  request replay, database migration or app placement change is required.
- Removed redundant hot-image I/O for duplicate presence/identity projections
  and clean periodic timers, including conservative detection of private SQL,
  DDL and snapshot-header changes. Synchronous periodic fences/automation
  claims no longer start a duplicate async image first. Real claims retain
  their mandatory crash-durable publication.
- Added bounded empty-source automation backoff with managed post-commit
  wakeups, normal cadence for pending retries/live leases, and periodic
  recovery when hints are lost. Cold recovery still discovers every source;
  independent database writers and same-database FIFO behavior are preserved.
- Fixed hot-mode login/refresh contention by giving asynchronous web-session
  persistence a bounded, fair exclusive authority turn before entering SQLite.
  Later actor work cannot starve queued auth; final eligibility, revocation,
  generation, tenant and cross-process commit fences remain intact. Refresh
  expiry is rechecked at the post-wait commit time. Genuine unresolved conflicts
  retain the safe `AUTH_COMMIT_CONFLICT` fallback, without replaying requests.
  Idle outbox polls skip unchanged hot durability images; real claims and private
  writes keep their existing durability guarantees. Added populated hot-mode
  managed HTTP login/refresh/read/outbox regressions. No database migration,
  credential reset, placement change or new app setting is required.
- Fixed native consent HTML's referrer policy so real Chromium approval/denial
  forms send the issuer Origin instead of `null`. HTML alone uses `same-origin`;
  code-bearing and other native redirects retain `no-referrer`. Exact Origin
  validation and all other response hardening remain intact. Added real managed
  browser form-click, callback/referrer, code-exchange and negative-Origin
  regressions. No database migration, app configuration or native SDK change.
- Fixed managed native OAuth form ownership on authorization, token, revoke,
  tenant-list and tenant-switch POST routes. Route-local parser overrides keep
  Elysia body inference from consuming forms before Zero's strict OAuth reader,
  without changing ordinary application body parsing or protocol validation.
  Added real managed HTTP/Sync regression coverage and native-provider upgrade
  guidance. No database migration or native SDK API change is required.
- Added Laya-only local input admission before inference HTTP: configurable
  per-question complete-prompt limits (including a 2048-token deployment profile),
  checkpoint question/options and per-option clipping guards, an offline
  tokenizer helper, conservative no-tokenizer fallback, immutable startup
  ceilings and secret-safe 413 errors. Oversized input is never silently trimmed
  or retried. Jev's provider-managed input behavior is unchanged.
- Added native typed System One decisions under `zero.ai.decisions`, independent
  of AI SDK support: direct TypeSafe Jev and configurable self-hosted Laya
  transports, inferred Choice/Score/yes-no answers, explicit decision aliases,
  preserved probability/abstention/truncation signals and provider provenance.
  Shared configuration/status and secret-safe telemetry remain app-local.
  Local-only requests cannot fall back to hosted providers; one bounded deadline
  spans transport, response reading and opt-in retries. Managed cleanup cancels
  pending decision requests. No public inference endpoint, model installation,
  automatic business action, contract registry or billing service is implied.
- Made the DataTable new-record indicator sort-aware: it offers a page-one/top
  reveal only when a genuine matching arrival leads the active sorted results.
  Elsewhere arrivals use a passive animated count without an arrow or click
  target. Complete sources use their actual row model; server sources use a
  fenced accepted-first-page or bounded authorized first-row proof. Added the
  optional custom-adapter `getLeadingRowId` contract; lookups are count-free,
  demand-driven and retired on query/authority changes or reveal.
- Built-in offset DataTables now request exact authorized filtered totals through
  `/api/data?includeTotal=true`, with an explicit `source.includeTotal: false`
  opt-out. Rows and total share one ReactiveDB transaction or Fabric actor read.
  Existing Sync invalidation updates totals, page counts and the animated footer
  progress fraction live, including page-boundary growth and shrinkage; held new
  records remain a separate counter. Legacy lazy queries retain lookahead-only
  responses and membership probes do not request aggregates.
- Added bound Fabric `findPage()` reads with the existing structured predicates,
  projection, pagination, consistency and authority fences. Writer and follower
  actors return `{ rows, total }` under one sequence while `find()` retains its
  original bounded array contract. No new schema or migration is required.
- Removed DataTable's nested native scroll owner and contained row/page/skeleton
  motion so animation cannot manufacture a temporary horizontal scroll range.
  Horizontal scrollbar chrome is hidden by default with a
  `showHorizontalScrollbar` opt-in; real wide-table scrolling remains available.
  Footer navigation progress now has tokenized track and fill colors and height.
- Corrected initial DataTable receipt sequencing so ready first-load rows do not
  wait behind the refetch loader's minimum interval or a blank height-allocation
  animation. Initial data reveals retain the tuned top-down row/skeleton crossfade.
- Upgraded Zero tooltips with exact Grow/Spring/Blur/Swing motion, default arrows,
  inherited theme tokens, rich descriptions/shared keyboard hints and overflow-only
  activation. Explicit groups reuse one sliding surface with interrupted
  position/size/text/arrow morphs. Live reduced motion, scoped portals and
  child-first modal dismissal are qualified independently.
- Added the tooltip provider/group API, source-copy target and expanded guides.
  Corrected source-copy routing for existing authorization readiness helpers
  discovered while qualifying copied table components.

## 2.6.0 - 2026-10-07

Adaptive Guardian account settings, private avatars, scoped presence and bounded
session recovery. Existing application call sites remain supported. Optional
features require their declared configuration and ready SYSTEM/Storage/Fabric
services; an updater does not modify application settings or migrate live data.

- Added reusable full/compact/read-only own-profile settings, individually
  configured core/extended fields, global regional preferences, scoped role
  labels and compact existing password/MFA ceremonies. Disabled MFA is omitted.
- Added E.164 PhoneInput with searchable countries/flags, configurable US default,
  read-only controls and `field.phone`/generated-form integration.
- Added separate current-email/candidate-email and phone-possession ceremonies.
  Verified badges distinguish proof from administrative attestation. Candidate
  email leaves the old login address active until accepted proof; phone delivery
  requires an explicit trusted adapter, not an invented SMS provider or SMS MFA.
- Added private staged avatar upload/cropping/removal through existing Storage.
  Actual raster decoding/normalization, live authority, single-use receipts,
  shared profile CAS and durable unreferenced-media cleanup guard attachment.
  Avatar groups support optional add/count actions, square shapes and fresh rings.
- Normal server and compiled builds preserve the host-native avatar decoder in
  a private `zero-native/` deployment payload. Deploy the complete output
  directory; disabled avatars do not eagerly load it. Relocated JavaScript and
  executable builds are qualified on the current macOS ARM64 baseline, not as
  a cross-platform or cross-compilation guarantee.
- macOS compiled builds now ad-hoc sign and strictly verify their newly built
  executable before reporting success, retaining existing signing metadata and
  JIT entitlements. This is not Developer ID signing or notarization.
- Added required first-use configured-profile completion before general app-session
  issue, retaining email/MFA/native/invitation/tenant gates. Existing-account
  enforcement is an explicit rollout option, off by default.
- Added SDK-owned activity/presence with manual intent, real idle/away detection,
  multi-tab aggregation, readonly Reactive DB projection, owner epochs/freshness
  and an explicit Fabric realm contribution. Initial topology is one active
  presence owner per SYSTEM database, not distributed multi-owner fan-in.
- Added acknowledged form baselines, field check/cancel controls, floating Save/
  Discard bars and Save/Discard/Stay navigation/modal guards. Security scope
  retirement is never vetoed by a dirty draft. Reusable settings matrices and
  integration lists remain app-controlled presentation, not new OAuth endpoints.
- Closing review hardened wrong-account response rejection, policy/data retry
  sequencing, correctable username conflicts, asynchronous avatar notifications
  and immediate profile/contact admission retirement during runtime shutdown.
- Hardened ordinary refresh, browser-family replacement and SSR recovery with
  bounded credential/body operations. Valid persisted sessions survive restart;
  definite rejection reaches sign-in, while temporary failures retain Retry.
  App-owned page-cookie names prevent cross-app host collisions and migrate
  only locally verified legacy proof; stale loader data remains hidden.
- Added shared compact REUI-derived Kbd/KbdGroup hints, fully tokenized through
  Zero, and retained existing record-action/docs-reader shortcut contracts.
- Updated the separate optional docs preview to `0.1.1`, requiring framework
  `>=2.6.0 <3` for its shared keyboard hints. Install that plugin archive
  separately when updating it; the normal framework updater does not replace
  an independently installed plugin.
- Pinned Shiki and its transformer family together so a fresh installed consumer
  cannot acquire incompatible public transformer types. Added public avatar-editor
  subpath exports and strict fresh-archive type/build/SSR qualification.
- Updated the locked transitive `source-map-js` dependency to patched `1.2.2`
  for the [indexed-source-map denial-of-service advisory](https://github.com/advisories/GHSA-68fv-2mgg-jv7q).
- Table page-size changes retain the logical result position for local and
  offset/page sources. Opaque cursor sources reset deliberately instead of
  fabricating a cursor; query/authorization resets remain independent.
- Added tokenized live DataTable motion, stable-identity row transitions,
  held new-row disclosure, animated result/page counters and loading/page
  presentation without intermediate empty frames. Reduced motion and scoped
  server-query cancellation retain their existing safety contracts.
- Corrected false SSR/browser session disagreement during live authorization
  rechecks. Startup rotation and identity hydration share one credential owner;
  definitively rejected authority clears its page session with an acknowledged
  cleanup receipt rather than relying on a page guard to infer cleanup.
- Page credentials now bind to the durable web-session parent and mandatory
  generations/expiry, so ordinary refresh-child rotation does not invalidate
  safe page navigation. Consumed legacy children remain rejected. Read-only
  rejected documents cannot erase a newer valid cookie with a delayed response.
- Browser SDK cookie-producing authentication exchanges own HTTP, body parsing
  and credential publication under the existing cross-tab lock. Stale queued
  account intents dispatch no request; explicit newer same-client sign-in
  retires uncommitted anonymous work. Password refresh retry avoids nested
  locks, and one-time credential outcomes are never automatically replayed.
- Data Studio inline cells retire queued focus/navigation when a newer edit
  begins, so an earlier acknowledged save cannot move focus out of the new draft.
- Modernized shared Calendar/DatePicker/TimePicker with working month/year
  drill-down, correctly anchored header navigation, keyboard-operated time
  choices, explicit dismissal and theme-resolved subtle motion. DayPicker policy,
  controlled date buffers and canonical `HH:mm` values remain intact.
- JSON cells now compose the validated structured/text JsonEditor in a compact
  anchored draft panel. Invalid text remains editable, dirty dismissal is
  deliberate, and Apply awaits the existing revision-aware cell writer. Compact
  record dialogs reuse the same shared date/time controls; table/storage actions
  retain and verify the existing icon-first hover/focus disclosure default.
- Added exact SYSTEM migrations039–043, generation-bound feature policy,
  read-only Doctor readiness diagnostics, source-validated guides, indexes,
  backlinks, actual public examples and post-bootstrap upgrade instructions.
- Doctor audits the consuming application's declared project root rather than
  accidentally inspecting the framework checkout. Conflicting explicit roots
  fail with an actionable diagnostic before source or database inspection.
- Added focused browser-safe query and authorization helper subpaths for copied
  components; copied DataTable and form/inline-save consumers build against the
  packaged framework without widening the general React facade.
- Local-archive updater rollback restores the original dependency graph and
  payload through a targeted frozen Bun update, including a subsequent ordinary
  frozen install. Original app, manifest, lock and archive bytes are preserved.
  This does not claim to repair Bun's general shared local-archive cache behavior.

Native write scopes `profile:write` and `contacts:write` must be registered and
requested explicitly; default identity scopes do not acquire writer powers.
Use the [upgrade guide](./docs-next/guides/upgrade.md#opting-into-adaptive-profiles-after-provisioning)
and [profile guide](./docs-next/frontend/guardian/profile-settings.md).
Tenant-custom role definitions, direct individual grants, distributed presence,
and global theme/modal redesign remain separate
future work. This is the source/local channel, not public npm publication.

## 2.5.0 - 2026-10-06

Optional Markdown documentation sites, the shared CodeBlock replacement and
native build contributions. This release retains all 2.4.1–2.4.3 fixes. Existing
apps do not need to install the docs plugin or migrate databases for these additions.

- Added `@zero/plugin-docs` 0.1.0: point a discovered plugin at a Markdown folder
  for a public, server-rendered, fully tokenized reader with nested navigation,
  section TOC, breadcrumbs, previous/next pages, callouts and safe code examples.
  Publication admission, ignore rules and bounded parsing keep private content
  out of pages, search, attachments and built output; authored HTML/MDX never executes.
- Search covers titles, descriptions, headings and full body text. Results are
  grouped by page with nearest-section targets, safe Unicode match ranges,
  highlighted excerpts and canonical native links. Selecting a result focuses
  and highlights its passage using short-lived, revision-bound per-tab context;
  queries are not appended to document URLs.
- Hardened palette geometry, named keyboard controls, obsolete-request fencing,
  nested mobile modal focus/closure and reduced motion. Search is local to the
  admitted manifest, bounded to 20 results and three distinct sections per page.
- Replaced the previous CodeBlock implementation behind its existing facade with
  composable file tabs, copy controls, package-manager commands, inline/block
  modes, prepared Shiki output and supported line/notation metadata. Custom
  transformer output is bound to exact captured hooks; optional versioned
  `transformerIdentity` supports portable server-prepared output.
- Added plugin browser/CSS/private build contributions and the normal `zero build`
  pipeline for copied or compiled deployments. Declared browser entries enforce
  canonical source-root and content-hash admission before bundling the admitted bytes.
- Nonce-bearing HTML is private/no-store with fresh security metadata; public
  projections use representation-specific conditional validators. Compiled
  search metadata is bounded and checked against its admitted AST.
- Updated public and source-audited documentation, examples, component inventories,
  agent entry points and package/deployment regression coverage.

See the [docs plugin guide](./docs/plugins/markdown-docs.md),
[search guide](./docs-next/plugins/docs/search.md),
[CodeBlock guide](./docs/frontend/code-block.md) and [build guide](./docs/app-build.md).

## 2.4.3 - 2026-10-06

Compatible collapsed-sidebar interaction fix. No application configuration
changes or database migrations are needed.

- Sidebar menu hints now attach Zero's public tooltip directly to the actual
  button/link, independently of hover-highlight animations.
- Collapsed desktop labels appear on mouse hover only. Clicking or pressing
  Escape dismisses the hint; click/focus restoration cannot leave it stuck open.
  Expanded sidebars and mobile navigation do not show collapsed hints.
- Default AppShell navigation, brand, workspace and account controls retain
  accessible names and get appropriate collapsed labels. Explicit tooltip
  labels and accessible-name overrides remain supported.
- Tooltip collision handling and wrapped viewport-constrained text keep long
  labels usable at screen edges. Existing semantic colors and motion remain.
- Public tooltip content keeps native-element animation inside its portal,
  avoiding an asChild crash with separate Radix Slot copies and cleaning up
  closed accessible descriptions after exit.
- Updated Sidebar, AppShell and Tooltip guides in both documentation trees;
  added real-browser regressions for hover, dismissal, focus, animation modes,
  dropdown composition and constrained viewports.

## 2.4.2 - 2026-10-06

Includes the complete 2.4.1 exact array-policy update and hardens the production
ReactiveDB automation boundary. No application row conversion or existing
trigger declaration rewrite is needed. Managed system migration
`038_workflow_system_start_receipts` adds Torrent's private permanent start ledger.

- Unrelated origin transactions no longer consume automation change budgets.
  Matching origin writes and all handler-generated tracked writes remain
  bounded; failures roll back origin, cascade and outbox state. Fabric's public
  256-item batch envelope remains unchanged.
- Added source-bound `zero.torrent.start` and trusted `startAsSystemOnce` with
  atomic run/steps/authority/memory/receipt creation, permanent scope/principal
  namespacing, command-conflict checks, live final fences, sealed replay
  integrity and recovery after interrupted first advancement.
- Existing non-idempotent start APIs remain intact. Async retry-safe starts
  reject enclosing transactions before creation; request/activity facades do
  not expose the privileged system-start method.
- Documented and exercised ordinary app-function invocation independent of
  Torrent, including exact parameter/version mapping, accepted-effect retries,
  Guardian/Fabric isolation and source suspension/shutdown fences.
- Updated new feature guides, reciprocal indexes, actual Markdown example
  checks, compatibility references and upgrade/migration instructions.

## 2.4.1 - 2026-10-06

This compatible authorization update adds exact string-array overlap across
Resources, bound Fabric queries and realtime Sync. It does not include the
unfinished documentation website/CodeBlock feature, UI redesign or changes to
Pantheon data. No framework database migration is required. Applications still
own their group-label/projection migration and trusted grant derivation.

### Added And Fixed

- Public `ResourceArrayOverlapConstraint` and `DatabaseFindArrayOverlapFilter`
  with `operator: 'arrayOverlaps'` and bounded string-array values. Resource
  SQL/find translation preserves this operator, ANDs it with tenant/client
  constraints, and applies it before ordered paging. Filtered Fabric cursor
  lists add optional `filters` without changing existing call sites.
- Shared SQL/in-memory exact matching rejects malformed, mixed-type, oversized
  and non-array retained data; empty allowed lists deny access. Case-sensitive
  element matching has no substring, affinity or scalar-coercion behavior.
  Guarded JSON traversal and bounded payload validation preserve actor and
  reader/executor admission.
- Validated returned resource constraints guard loaded get/update/delete rows
  and receipt replay as well as list queries. Full/lazy Sync, catch-up, live
  membership-label changes and live authority invalidation retain the predicate.
- Periodic Sync revalidation now checks durable authority before and after
  asynchronous bearer verification. Revoked memberships purge cached rows
  instead of being misclassified as an ordinary expired-token refresh; the
  existing same-authority refresh behavior is preserved.
- Updated resource/Fabric/Sync documentation, a complete
  [array-policy guide](./docs-next/backend/resources/array-overlap.md),
  and primary documentation routing from README, agent knowledge files,
  the compatibility Start Here page and generated app READMEs to `docs-next`.

## 2.4.0 - 2026-10-06

This additive component release includes Button Group and Context Menu with
their public exports, theme-aware presentation and focused interaction/package
checks. Existing Button, DropdownMenu and app call sites remain supported;
there is no database migration. The discussed global typography/density/motion
redesign is not part of this release. See the
[2.4 upgrade notes](./docs/upgrading-2.2.md#24-button-group-and-context-menu).

### Added

- Public token-themed Button Group primitives for joined/separated horizontal
  or vertical actions, text/count addons, separators, nested groups, split
  dropdowns and mixed inputs/selects. Separate single/multiple selection
  controls reuse Zero Button and Radix's keyboard/value semantics.
- A complete conventional Context Menu family: native pointer-anchored
  right-click and touch long-press, keyboard opening, leading icons, trailing
  metadata/shortcuts, labels and separators, destructive/disabled actions,
  checkbox/radio choices with optional right-side indicators, nested submenus,
  portals, collision-aware bounded surfaces and reduced-motion-aware entrance.
  Existing dropdown and radial menus remain unchanged. Public root/React and
  focused component paths, detailed guides and isolated regression checks
  accompany the additions.

## 2.3.0 - 2026-10-06

This additive release includes the new Cascader and SignaturePad component
families, plus focused Data Studio and Storage correctness/presentation fixes.
Existing public component call sites remain supported. Updating from 2.2.1
requires no database migration or application data conversion. See the
[2.x upgrade guide](./docs/upgrading-2.2.md#23-component-and-storage-update).

### Added

- A composable, token-themed Cascader for nested attributes and permission
  choices: drill-down navigation, checkbox multi-selection with a cap, global
  path-aware search, loading before navigation, and a pinned action footer with
  a responsive import menu. Optional external selection chips and the
  `useCascaderSelection` hook preserve full paths when labels repeat.
- Scoped, cancellable async child/search adapters, retry and current-intent
  fences, guarded footer actions, native hidden form values, and content-free
  frontend observability. The component does not grant Guardian authority or
  persist selections; applications retain those responsibilities. See the
  [Cascader guide](./docs/frontend/cascader.md).
- Browser, model, request-lifecycle, documentation-example and fresh packed
  consumer regressions for the new public component family. Export smoke builds
  now use isolated Bun CLI processes so filtered tests do not depend on the
  test runner's resolver being warmed by an earlier server build.
- A reusable SVG SignaturePad family with muted signing surfaces, pinned
  controls, undo/redo and keyboard shortcuts, native required/reset form
  integration, server-acknowledged agreement cards, and compact clause-initial
  compositions. Controls use Zero's design tokens and public root/React/focused
  exports; application code still owns signature persistence and agreement
  policy. See the [SignaturePad guide](./docs/frontend/signature-pad.md).

### Improved

- Reworked the Add Record dialog around the existing Zero field, dialog,
  calendar and time controls, with a bounded body, anchored heading/actions,
  stable typed drafts and acknowledged mutations. Data Studio defaults,
  filters and inline date/time editors now reuse those same temporal controls
  instead of native browser date/time inputs.
- Compact Storage access-grant forms adapt to the inspector width. Grant lists
  remain bounded and keyboard reachable; long IDs no longer widen the pane.
  Public-visibility controls explain disabled publication policy, while an
  already-public resource retains its make-private remediation action.
- Updated component/API documentation in both the existing guides and the
  isolated source-audited documentation tree. Filters integration remains a
  design plan, not a shipped Filters component.

### Fixed

- Corrected Storage HTTP wildcard paths so uploaded filenames containing
  spaces, Unicode or special characters work for deletion, downloads,
  information reads and metadata updates. URL segments are decoded exactly
  once before canonical validation and authorization; literal percent-escape
  names remain distinct. Invalid encodings/separators fail with the standard
  safe input error. The packaged hold-to-confirm flow now completes against
  these paths without the spurious `STORAGE_NOT_FOUND` response.
- Fenced stale/duplicate record and permission-panel operations, preserved
  explicit false/zero/null/default drafts, and kept accepted persistence from
  becoming retryable when a later notification callback fails.
- Preserved datetime seconds/fractions and supported timezone-bearing public
  inputs, rejected invalid calendar/DST values, prevented cell-popover clicks
  from dispatching surrounding-row actions, and corrected empty-grid spans.

## 2.2.1 - 2026-10-05

This patch fixes two package-mode release blockers reported after 2.2.0.
No database migration, schema conversion or application API change is required.
See the [2.2 upgrade guide](./docs/upgrading-2.2.md).

### Fixed

- Fabric now admits, validates and preserves the framework-owned declared Sync
  loading metadata emitted by both public schema builders. Explicit `full`,
  `lazy` and `auto` modes work in direct and composed realms, configuration
  normalization and real gateway/actor startup. Guardian references and mutation
  validators remain enforced; unknown symbols, malformed modes and accessors
  are rejected without invoking getters. Loading metadata does not become a SQL
  column or change schema checksums, realm fingerprints or durable namespaces.
- The normal saved-archive updater now stages a matching root framework override
  together with the root dependency. Workspace peer declarations remain
  untouched. Lockfile canonicalization checks the exact managed declarations and
  installed package, and successful updates restore the original manifest bytes
  even when Bun reformats them during installation. Conflicting overrides and
  unrelated semantic edits fail closed; rollback retains the original manifest,
  lockfile and archive. The reported override/peer workaround is no longer needed.
- Added public packed-consumer gateway/actor restart coverage and real Bun
  workspace update/failure-recovery tests to the package release gate.

## 2.2.0 - 2026-10-05

This release adds the redesigned Data Studio and shared workspace layout, plus
the focused correctness fixes found while rebuilding documentation against the
source. It continues the Zero 2.x Guardian/Fabric/Torrent architecture. Updating
from 2.1.1 adds no system migration or logical-table data conversion. See the
[2.2 upgrade guide](./docs/upgrading-2.2.md) for configuration and layout checks.
The maintained 1.3 line is not changed by this release.

### Added And Improved

- Data Studio now uses a schema-first spreadsheet workspace with visible
  empty-table headers, type/required indicators, sticky headings, local horizontal
  scrolling, TanStack column sizing and virtual rows, contextual column editing,
  accessible menu actions, and sleek revision-aware typed inline edits.
- Connected Data Studio defaults to bounded progressive reads rather than page
  buttons. Continuations share a same-read Fabric sequence fence, and reactive
  changes reconstruct the loaded prefix atomically. Changed sequences require a
  coherent refresh instead of silently joining shifted offsets. The standalone
  `useDataStudio` hook retains its paged default for existing custom screens.
- The optional inspector shows full record values or compact table metadata,
  starts hidden on desktop, and supports resizing. Mobile cell editing remains
  in the grid; explicit inspection opens details with a clear return action.
- The substantial Visual/JSON schema dialog shares one draft, preserves stable
  column IDs and unfinished JSON, captures its opening revision, handles
  save/discard/stay and schema-impact review, and keeps headings/actions visible.
- Added the token-themed reusable `JsonEditor` over `json-edit-react`, exported
  from the React/root and focused component entrypoints. It validates local
  drafts; domain controllers still own authorization and accepted persistence.
  A general-purpose code editor remains future work.
- Shared master/detail panes scroll independently with an anchored action bar.
  Additive `detailVisible`, `resizable`, navigation status/visibility and AppShell
  `contentMode` options provide a bounded workspace or an explicit document page.
  Resizing delegates to `react-resizable-panels`, not a custom pointer engine.
- Added the isolated, source-audited documentation tree in `docs-next`, with
  system inventories, detailed feature/configuration guides, indexes/backlinks,
  task examples and agent onboarding. It remains separate from the packaged
  documentation until an explicit publication cutover.

### Fixed

- Fenced stale, duplicate and unmounted UI work across forms, CRUD, tables,
  master/detail, storage, OTP, confirmations and navigation. Accepted writes
  remain accepted when a later notification callback fails.
- Preserved server-query membership/order separately from the shared row cache,
  corrected table selection/filter/control state, and hardened CSV escaping,
  formula-like text export, numeric inline clears and schema default inference.
- Corrected Scheduler error propagation for `catchErrors: false`, protected
  overlapping execution and cleaned partial setup failures with standard errors.
- Hardened synchronous SQL transaction and migration callback admission,
  rollback/depth recovery, quoted/default field validation and declared loading
  intent. Async migration callbacks now fail closed instead of reporting an
  unconfirmed commit.
- Corrected Guardian API-key role eligibility in the Administration Organization
  without granting customer organizations platform roles. Reserved MFA
  `rememberDevice` and `recoveryCodes` flags now reject `true` explicitly rather
  than projecting nonexistent features as enabled.
- Hardened AI session FIFO/history snapshots and stale-result fences, forwarded
  declared workflow AI controls, preserved typed agent context and rejected
  malformed/empty or excess generated video results.
- Corrected notification/room JSON and capacity admission, token expiry/lifetime
  arithmetic, observability body/retention bounds, PDF and vector app-local
  ownership, vector scope replacement/backpressure, and Fabric actor dotenv
  isolation. Events continue through Zero's standardized observability boundary.
- Corrected theme/tooltip/icon/sidebar/progress presentation and keyboard access,
  bounded animated tabs when changing layout modes, and excluded UI test/fixture
  modules from public wildcard resolution.

## 2.1.1 - 2026-10-04

This fix-forward release contains the complete 2.1.0 feature set below. The
2.1.0 checkpoint was retained locally rather than retagged and was not
published to npm.

### Fixed

- Fixed local and saved-package updates retaining the previous framework
  archive's transitive dependency graph after installing new framework source.
  The updater now resolves the replacement through one private, unique staged
  archive reference, restores the app's `package.json` byte-for-byte,
  canonicalizes only the managed framework lock reference and integrity, and
  removes staging. It verifies the canonical install leaves the resolved lock
  byte-identical and that archive-owned installed files exactly match, so a
  later frozen install cannot reuse the previous payload. This refreshes
  Zero-owned dependency metadata without deleting the app lockfile, broadly
  resolving unrelated packages, or requiring manual cache or `node_modules`
  cleanup. Update failures restore the prior manifest, lock, archive, and
  installed framework through the existing rollback boundary.

## 2.1.0 - 2026-10-04

This is an additive minor release on the Zero 2.x Guardian/Fabric/Torrent
architecture. The AI SDK 7 and DataTable surfaces do not require a database
migration or rewrite existing UI call sites; `onCellCommit` is an optional
custom-writer override. This release is not a migration of legacy 1.3 database
layouts and is not backported to the maintained `release/1.3` line.

### Fixed

- Administration Organization members can now hold ordinary tenant-scoped app
  roles, platform/application roles, or both. Ordinary app roles authorize only
  that organization's own app data; platform operations still require explicit
  live application authority, customer organizations still reject platform
  roles, and Guardian API keys issued there remain tenant-scoped. Invitation,
  role-management, MFA, packaged-control, and live-revocation paths now share
  the same boundary.
- Fixed ReactiveDB Sync WebSocket lifecycle tracking to use Bun's stable raw
  socket identity across Elysia callbacks. Disconnect and plugin disposal now
  permanently fence pending identity/access resolution, clear active tracking
  and handshake/revalidation timers, and prevent late authorization from
  reactivating a closed connection. Authorization state is committed to a
  socket only after every asynchronous check succeeds while that socket is
  still live.
- Exported `createAuthorityScopedServerServices` and its option/result types
  from `@zero/framework/server` for verified app-owned machine principals.
  The boundary requires both asynchronous and synchronous live Guardian
  authority fences and does not turn a caller-selected tenant into authority.

- Fixed direct and composed Fabric realm admission so tables are installed in
  deterministic foreign-key dependency order instead of lexical order.
  In-realm dependencies, including cross-contribution and quoted references,
  now create their parent tables first; Guardian's framework-owned identity
  anchors and migration-created support tables remain valid external parents.
  Unsupported in-realm cross-table dependency cycles fail startup with a
  stable database configuration error, while external references remain under
  runtime schema verification rather than composition-time rejection.
- Fixed a Guardian browser deadlock where an anonymous Sync reset advanced the
  authorization data revision and permanently hid public login or first-admin
  bootstrap UI behind “Restoring your secure session…”. A settled signed-out
  scope now remains readable after its cache is purged, while authenticated
  replacement data, stored-session restoration, logout, revocation, and scope
  transitions retain their fail-closed boundary.

### Improved

- Added the public, table-independent `DataTableControls` shell and reused it
  across DataTable, Data Studio, Storage Studio/file browsing, global-user,
  tenant-member, and platform-workspace toolbars. Search remains first before
  selectors and filters, uses the standard 112 px collapsed / 216 px expanded
  behavior, and optional controls/actions/supplemental content keeps one
  responsive layout. Existing table-aware slots, filtering, debounce, focus,
  and specialized component props remain unchanged; application call sites
  require no rewrite.

### Added

- Expanded `DataTableView` with an additive isolated server source for
  authenticated offset queries and custom cursor adapters; optional totals;
  partial controlled state; stable min/max/flex/wrap/truncate sizing; and
  authorization-fenced stale-request handling. Inline, row, and page-bulk
  actions now support awaited acceptance, pending/error state, confirmation,
  and lifecycle abort signals. Existing arrays, collections, lazy sources,
  synchronous actions, and collection `onCellEdit` notifications remain
  compatible; `onCellCommit` is the explicit custom-writer override. Server
  selection and CSV export remain loaded-page operations unless an app supplies
  an explicit all-matching backend target or export endpoint.
- Added exact-receipt optimistic mutation APIs for Sync and typed collections:
  `insertAsync`, `updateAsync`, and `deleteAsync`/`removeAsync`. Existing void
  mutations remain backward compatible. Async writes resolve only after their
  exact server acknowledgement and reject through secret-safe
  `SyncMutationError` codes on server rejection, transport timeout, snapshot
  replacement, reset, authorization-scope replacement, or disconnect. Caller
  abort and bounded wait timeout stop only the promise wait and never pretend
  to cancel a write that may still commit.

- Expanded Zero AI into a broad first-class official provider catalog across
  language, embedding, image, transcription, and speech adapters, including
  Vercel AI Gateway, Azure OpenAI, Amazon Bedrock, Google Vertex AI, Mistral,
  Together AI, DeepInfra, Cerebras, Fireworks, fal, ElevenLabs, and additional
  official AI SDK providers. Provider construction now uses focused cloud,
  language, media, and extended factories; config supports custom fetch,
  headers, and typed provider settings. Cloud readiness handles Bedrock's
  region/credential alternatives, Azure endpoint/key-or-token auth, Vertex
  express/ADC modes, and explicit Gateway OIDC without treating partial ambient
  config as active. Gateway OIDC uses `apiKey: null` so an ambient Gateway key
  cannot silently change the selected mode. Provider key/base-URL config now
  documents its omitted/string/`null` inheritance contract, including Bedrock
  `AWS_ENDPOINT_URL`. Provider IDs, absolute HTTP(S) endpoints, supported
  adapter settings, and capability ceilings now fail invalid config closed
  instead of accepting ambiguous or ignored values. Native DeepSeek,
  Perplexity, and Voyage adapters retain
  compatibility with their established explicit OpenAI-compatible configs.
  Initialization failures now use stable Zero AI errors and secret-safe
  observability, and provider docs/env/Doctor guidance cover the full catalog.
  Audited request contracts also cover Anthropic bearer auth, cloud credential
  precedence, current Gateway/direct model aliases, multimodal capability
  admission, fixed-origin audio proxying, streaming enforcement, and
  secret-safe provider status origins. Bedrock text-only turns now retain
  completed tool history through a bounded, non-executable text projection
  when native tool blocks would be invalid; unsafe projections fail closed.
  The discontinued direct Meta-hosted
  Llama transport was removed; its released imports and provider type now
  produce a no-network `AI_PROVIDER_RETIRED` migration error, while Llama
  remains available through supported hosts such as Bedrock, Groq, Together
  AI, Fireworks, Hugging Face, and OpenAI-compatible endpoints.
  `AI_CONFIGURED` plus provider/request events document the bounded metadata
  and caller-metadata redaction contract.
- Upgraded Zero's AI surface to AI SDK 7 while preserving the established
  `AIService` request contract. Additive APIs include `AIOutput` structured
  generation, provider-neutral reasoning and bounded timeout controls,
  `embedMany()`, reranking, provider-hosted reusable files, preview video
  operations, typed tools and ephemeral agents, and Torrent-backed durable
  resumable agents with signed approvals. Managed generation and agent paths
  now share capability admission, app-local lifecycle/request telemetry,
  immutable bounded JSON contexts and tool results, and Bun-native DNS-pinned
  prompt downloads that reject private destinations and enforce redirect,
  cancellation, timeout, and aggregate byte limits.
- Added declarative ReactiveDB database functions and AFTER triggers through
  `@zero/framework/database-automations`. Synchronous transaction functions can
  enforce same-commit invariants and rollups, while durable functions use a
  source-local transactional outbox, fenced leases, bounded retry/dead-letter
  handling, crash recovery, authority-scoped Zero services, Fabric-wide source
  discovery, and exact idempotent Torrent event delivery. Configuration,
  actor-protocol admission, Doctor diagnostics, observability, package exports,
  and deployment documentation are included. System migrations `036` and `037`
  add Torrent system-event receipts and the automation source catalog.
- Added opt-in Storage Studio: Guardian-scoped application, organization, and
  personal managed drives over the existing Storage engine, with stable keys,
  quotas, lifecycle and durable cleanup jobs, typed browser/scoped-server APIs,
  server-backed file search, object ACL editing, previews, and an adaptive
  control plane. It is independent of Fabric and disabled by default, so
  existing Storage routes, hooks, and bare `StorageManagement` usage remain
  behaviorally compatible. System migrations `034` and `035` add Studio
  sidecars and shared-CAS leases. Custom adapters must declare cooperative or
  durably journaled shutdown behavior and provide synchronous fenced deletion;
  enabling Studio additionally requires the adapter's `shared-cas`
  declaration and closes legacy unmanaged drive creation.

- Added the opt-in Data Studio feature for organization-owned runtime data in
  Fabric tenant databases. It includes fixed ReactiveDB storage for bounded
  logical schemas and rows, Guardian permission/role fragments, registered
  actor queries and commands, scope-closed Elysia APIs, typed browser clients
  and hooks, lightweight Sync invalidation metadata, and an adaptive packaged
  control plane with smooth geometry-preserving inline cell editing. Complete
  installation is admitted only for multi-tenant, advanced-authorization,
  tenant-database Fabric deployments. The official Resource fragment must be
  installed unchanged: partial, altered, or otherwise unsupported normalized
  Resource contracts fail closed with `DATABASE_CONFIG_INVALID` during startup.
  Admission also pins the official fixed schemas and Guardian metadata,
  mutation validators, actor query/command handlers, and catalog-full/row-lazy
  client Sync modes; same-name substitutions fail closed.
- Added the tokenized, display-only `SecretField` component for masked API
  keys, tokens, and signing secrets. It supports bounded prefix/suffix masking,
  controlled or uncontrolled reveal state, permanently masked and non-copyable
  policies, full-value clipboard copy with accessible status, narrow and React
  barrel exports, `zero add components/secret-field`, keyboard-safe manual
  selection, and Guardian's masked one-time issue/rotation reveal. The adapted
  MIT-licensed Mischief UI source is pinned in `THIRD_PARTY_NOTICES.md`.

## 2.0.0 - 2026-10-02

Major platform release unifying Zero's three named foundations: **Guardian**
for identity, tenancy, and authorization; **ReactiveDB Fabric** for isolated
multi-database application data; and **Torrent** for durable, versioned
workflow orchestration. These are product/documentation names—the established
`auth`, `databaseTopology`, and `workflows` APIs remain stable.

This release intentionally separates Zero/Guardian/Torrent system state from
application data. Fresh applications receive the split automatically. Legacy
combined databases must follow the documented backed-up, offline,
application-specific split procedure; Zero fails closed instead of moving
authority data silently. Applications that must remain on the legacy 1.3
database topology can use the maintained `release/1.3` Torrent compatibility
line without adopting Guardian/Fabric 2.0.

### Added

- Added a responsive DataTable toolbar contract with compact, table-only
  animated search; accessible Escape/Enter and reduced-motion behavior;
  configurable search widths and labels; arbitrary `controls`, `actions`, and
  `supplemental` slots; table/search/filter/selection render context; and
  wrapper forwarding through optional `tableToolbarSlots`. Existing boolean
  `searchable` and `toolbarActions` call sites remain source-compatible and
  require no migration, while the new public Popover
  package path supports first-class filter and action compositions.
- Upgraded `ThemeTogglerButton` with one inline SVG that rotates and reshapes
  between sun and moon states, a click-origin circular View Transition for the
  full page, keyboard-centered activation, resolved system-theme rendering,
  reduced-motion handling, and immediate fallbacks for unsupported browsers.
- Added the MIT-licensed Mischief UI `StreamingText` component as a first-class
  Zero surface for static, caller-owned progressive, replayed, and live async
  string output. It includes a semantic-token cursor, reduced-motion behavior,
  sentence-level polite announcements, source replacement fencing, callbacks,
  root and narrow package exports, `zero add` support, and browser lifecycle
  coverage. The package retains the immutable upstream source and license
  notice in `THIRD_PARTY_NOTICES.md`.

- Added a safe-by-default installation bootstrap ceremony at `auth.bootstrap`.
  Fresh authenticated apps now require an operator-held secret of at least 32
  characters (or an explicit `public`/`disabled` choice); Zero rejects invalid
  setup authority before password hashing, rechecks it under the serialized
  registration transaction, and durably closes bootstrap with the first admin.
  Public/admin config responses expose only readiness flags, the packaged
  register form supports the setup key, Doctor diagnoses missing/public setup,
  and upgraded databases with existing users are sealed automatically.
- Added explicit auth capability axes for `tenancy: 'single' | 'multi'` and
  `authorization: 'simple' | 'advanced'`. Existing/omitted configuration
  normalizes to `single/simple`; all four profiles now resolve through the same
  app-local authorization kernel. The existing global `users.role` remains a
  legacy compatibility boundary for declared global-admin routes and global-
  role mutation; it is distinct in both directions from advanced application
  permissions and never grants customer-tenant data access.
- Added durable multi-tenant browser sessions, explicit tenant selection and
  refresh-family-backed switching, transactional tenant creation, protected
  owner invariants, live membership/tenant generation validation, and
  tenant-aware native sessions. Registration can atomically provision the
  protected Administration Organization during installation bootstrap or
  return an identity-only onboarding continuation after bootstrap.
- Added static declarative permissions and simple/advanced scoped roles with
  retained assignment history, protected ownership transfer, optimistic role
  revisions, live grant-ceiling checks, and inert cleanup of retired role
  definitions. `single/advanced` includes the namespaced `/auth/application`
  control plane, typed client surface, identity-safe hook, and application-role
  composition in the adaptive `UserManagement` control plane.
- Added multi-tenant member administration, one-time expiring invitations,
  invitation-bound account creation, retained join requests, typed tenant
  administration clients/hooks, and packaged member, onboarding, creation,
  selection, and switching controls. The adaptive member control plane includes
  a focused invitation dialog with pending-only cursor pagination, explicit
  revoke confirmation, capability-projected roles, and one-time manual-token
  handling.
- Added one protected Administration Organization for each multi-tenant app,
  created atomically at bootstrap and visibly distinguished from customer
  organizations by the required tenant `kind`. The bounded `/auth/platform`
  control plane, `client.platformAdmin`, scope-fenced hooks, and capability-
  driven packaged controls now manage its members, invitations, roles, and
  ownership; browse/create/suspend/reactivate customer organizations; and
  inspect or administer customer memberships and roles without accepting an
  administration tenant ID from the browser. Cross-workspace member writes
  require `application.tenants:read`, `application.users:read`, and the new
  `application.tenant-members:manage`; reuse tenant role-revision, grant-
  ceiling, ownership, error, audit, and transaction guarantees; and never
  grant customer application-data access or global account controls to tenant
  organization managers. The adaptive Workspaces view composes these actions
  into its selected workspace/people control plane.
- Added opt-in verified-company-domain request onboarding with exact DNS and
  current-mailbox proof, non-enumerating discovery, retained fixed-role join
  requests, packaged administration/onboarding controls, and an owner-only
  release lifecycle with retained provenance and a seven-day cross-tenant
  quarantine. Domain autojoin, aliases/wildcards/subdomain inference, direct
  transfer, and upstream enterprise SSO remain separate future capabilities.
- Added a bounded append-only authorization and account-security control-plane
  audit. Protected mutations write their event transactionally where the
  underlying change is local; authorized platform/tenant list and export,
  retention, strict browser parsing, hooks, and a packaged viewer are included.
  This is deliberately not a general page/read/application-CRUD activity log.
- Added a sanitized current-authorization browser snapshot plus permission,
  tenant, and platform-admin gates. Browser credential transport now owns
  restoration, refresh, multipart authentication, authorization epochs,
  response-body fencing, cross-tab coordination, Zero-owned hook cache purging,
  and app-subtree/overlay replacement so UI state cannot be reused across
  accounts or tenants. Apps with their own caches can consume the public,
  credential-free `useAuthorizationScopeBoundary()` key and readiness state.
  Administration sessions also receive a separate additive
  `applicationScope` projection for live application-control-plane permissions;
  permission helpers inspect both projections, while tenant gates remain bound
  only to the active tenant scope.
- Added `authorizationPolicy()` for server-only resource declarations. Managed
  CRUD, lazy `/api/data`, and WebSocket Sync now evaluate the same structured
  access requirement and live application/tenant RBAC scope used by route
  guards, including advanced additive assignments and transaction/socket
  authority fencing.
- Added an explicit server-owned resource `exposure` axis: `internal`, `http`,
  `sync`, or `all`. Multi-tenant mode requires every registered resource to
  choose one; single mode preserves omitted-as-`all` compatibility. Sync-only
  resources must use full Sync, while lazy or auto-lazy Sync hydration requires
  `all` because it also reads through `/api/data`. Explicit `actions: []` now
  means no managed operations, and per-action policy maps reject unknown or
  undeclared action keys instead of silently retaining dead policy.
- Added opt-in immutable registered-resource field allow-lists through
  `defineResourceFields({ read, create, update, filter, sort })`. Managed CRUD,
  `/api/data`, Sync snapshot/catch-up/live/ack delivery, filters/sorts, caches,
  packaged forms, and cache-backed exports now use the same projection and
  client-write contract. Writes default to no fields once the contract is
  present; direct SQL, unregistered tables, custom endpoints, and app-owned
  exports remain trusted application code.
- Added migration `020`'s durable auth-authority revision. Security-relevant
  account/session/tenant/membership/assignment writes advance it through
  SQLite triggers, and managed Sync runtimes sharing the file poll it to
  promptly revalidate local sockets and managed ephemeral bindings.
- Added migration `021`'s join-request provenance fence. Verified-domain
  evidence now names its exact retained-request revision/source, legacy rows
  remain fail-closed until explicit resubmission, approve and deny require an
  optimistic `expectedRequestRevision`, and fixed/default approval roles stay
  entirely server-owned.
- Added migration `023`'s durable installed-auth-profile identity and monotonic
  generation. Startup now distinguishes exact restarts from supported
  simple-to-advanced adoption, transactionally preserves retained
  multi-tenant roles and live browser/native session families, rejects
  ambiguous legacy or reverse/tenancy-axis reinterpretation, blocks transitions
  around pending registration provisioning, and fences stale runtimes and Sync
  authority through the shared revision clock.
- Added migrations `024` through `028` for the protected Administration
  Organization, server-owned MFA assurance, invitation grant snapshots, and
  the durable authorization-registry manifest, plus exact administrator-user
  provisioning receipts. Legacy or missing MFA assurance
  steps up under the configured policy; pre-snapshot pending invitations must
  be reissued and current grants may narrow but never widen; and permission,
  role, profile, and evaluator semantics are fingerprinted behind monotonic
  `auth.authorization.registryVersion`. Same-version drift, rollback, corrupt
  manifests, and retained-assignment role reactivation fail startup, registry
  changes are system-audited, and stale runtimes fail closed.
- Hardened the durable Sync log as an exact, versioned compatibility boundary:
  storage classes, collations, indexes, triggers, and affected-row counts are
  validated; application/log writes remain atomic; history gaps reset policy
  state synchronously; and observer, filter, or projector failures now latch
  the runtime closed for current, pending, and future sockets instead of
  advancing past an authorization event. Managed writes now use PK-targeted
  ABORT upserts, canonical persisted row ids, target postconditions, lossless
  JSON payloads, rollback-only synchronous transactions, validated polling
  intervals, exact `RETURNING` confirmation for durable log inserts, and reject
  unobservable cascading/value-setting foreign-key actions. Replica dispatchers
  also latch closed if a trusted sequence or pruning watermark moves backward.
  Schema definition is now atomic and prohibited inside managed transactions;
  internal change row IDs must be non-empty strings; and pruning verifies the
  exact sequence, watermark, and retained-row postconditions before commit.
  Every outer managed write also fences the exact protected main/temp trigger
  set after any schema-version change and again after in-transaction DDL.
  Main-schema changes additionally revalidate every registered table's stored
  `CREATE TABLE` definition, object, column/default/constraint/collation/
  primary-key structure, and nonmutating FK actions. DDL-only schema installers
  remain supported, while transactions that mix any DDL with tracked changes
  roll back to prevent create/use/remove trigger or cascade side effects from
  escaping the durable log. Trusted scoped reads/writes and optimistic expected-
  row predicates now require exact JavaScript, SQLite storage-class, and
  `BINARY` equality, so declared `NOCASE` collations or affinity coercion cannot
  broaden an authorization boundary.
  Snapshot readers are explicitly synchronous and managed-read-only: escaped
  continuations remain poisoned, and caught write/schema/dispose attempts still
  roll back any enclosing transaction. Listener thenables are reported as
  contract violations with later rejections consumed, and listeners receive
  isolated canonical payloads through stable subscription snapshots and whole-
  batch reentrant ordering.
- Added the authoritative Zero auth philosophy, phased implementation
  checklist, and detailed audit/design record covering tenant isolation, RBAC,
  onboarding, verified domains, upstream SSO, Elysia integration, packaged
  control UI, installed clients, and the server-only schema-adjacent table-
  security direction.
- Documented the Zero 2.0 boundary explicitly: the protected Administration
  Organization and bounded platform tenant lifecycle UI are implemented;
  upstream enterprise SSO, break-glass, tenant-custom roles, broader
  populated-app discovery/migration tooling beyond exact pre-024
  administration reconciliation, verified-domain autojoin/aliases/direct transfer, and
  distributed coordination for separate-database/cross-host replicas remain
  deferred. Shared-file row
  fanout/auth invalidation and managed resource field policy are implemented;
  `hot`/`ephemeral` runtime replication, a cross-runtime ephemeral topic bus,
  application-owned caches, and raw SQL/custom response projection are not
  implied by those managed boundaries.
- Added ReactiveDB Fabric, an opt-in actor-backed multi-database topology which
  keeps the shared application database pinned while routing named or
  authenticated physical-tenant application data into independently reactive
  SQLite files. Guardian/Zero authority stays in the separate pinned system
  database.
  Fabric provides per-database FIFO writers, optional same-file WAL readers,
  concurrent work across admitted files, bounded file/hot/hybrid placement,
  strict root/file/logical identity and orphan-actor fencing, durable
  idempotency receipts, bounded restart backoff, app-local structured
  observability, and stable database/HTTP/Sync failure contracts.
- Integrated physical tenant databases through generated Resource CRUD,
  `/api/data`, request-local `zero.data`, and multiplexed ReactiveDB Sync. The
  server derives routing only from live authenticated tenant authority;
  snapshot pages materialize one exact durable head before contiguous replay,
  authority is rechecked across asynchronous and commit boundaries, and file,
  receipt, queue, binding, snapshot-session, payload, and transfer work all
  have explicit limits. Added the declarative `databaseTopology`/actor-realm
  surface, Doctor findings, package exports, deployment constraints, and the
  full Fabric architecture and SDK documentation. Zero 2.0 supports this
  inside the documented single-coordinator, exclusively owned local-root
  deployment boundary.
- Added always-separate pinned system and application database planes. `db`
  remains the application-facing `zero.db`/`zero.sql` plane; `systemDb` owns
  Guardian authority and Zero service state behind the privileged
  `zero.system` facade (or deliberate `zero.unsafe.system` boundary in
  multi-tenant request code). Startup rejects handle, main-file, snapshot,
  WAL/SHM/journal, filesystem-alias, and authority-sidecar collisions. This is
  a breaking storage-boundary change: legacy combined Guardian/application
  layouts fail closed with `DATABASE_SCHEMA_MISMATCH` and
  `requiredAction: 'split-system-database'`, while an application-owned
  `users` table alone remains valid. Existing deployments own a deliberate
  backup, stop, offline extraction, anchor seed, and verification migration;
  Zero does not silently mutate them. A future automated offline splitter is a
  convenience rather than a prerequisite for new separated-plane installs or
  deliberately migrated deployments.
- Added schema-declared, ID-only Guardian user and membership anchors for
  application and physical-tenant foreign keys. Guardian commits enqueue a
  durable system outbox; idempotent target receipts, watermarks, leases,
  quarantine, and installation binding drive shallow projection without
  copying credentials, email, roles, permissions, profile properties, or
  other PII. The authenticated data-realm readiness routes, client API/hook,
  and `DataRealmReadyGate` keep application collections closed until required
  anchors are ready while Guardian controls remain usable. The server-only
  auth barrel also exposes the stores, service, lifecycle hook, stable error
  codes, options/target contracts, and installation constant needed by
  advanced standalone adapters; managed apps continue to let `createApp()` own
  this lifecycle, and internal projection table rows are not an app query API.
- Added migration `029` and first-class Guardian user API keys. Keys are bound
  to one live user and, in multi-tenant mode, one live organization membership;
  only a SHA-256 digest and bounded lifecycle metadata are retained after the
  one-time secret reveal. Declarative policy controls self-service and tenant-
  administrator issuance, lifetime, and active-key limits. The typed client,
  hooks, packaged controls, audit events, Bearer authentication, rotation, and
  revocation all reuse Guardian's live RBAC and authority-generation checks.
  Service-level keys, HMAC request signing, and IP allow/deny policy remain
  separate future security slices rather than implied capabilities.
- Added one authority commit protocol across the separate system/application
  files. Process-local shared/exclusive leases close the final validation gap,
  and file-mode system authority adds the crash-released, zero-wait
  `<systemDb.path>.authority-fence.sqlite` lock so independent processes cannot
  interleave either a pinned or Fabric tenant application commit with a
  Guardian authority commit. Tenant writer actors reread the captured system
  revision at their own final commit edge and take compatible shared sidecar
  leases, preserving concurrent commits across different tenant databases.
  The sidecar stores no identity or application data.
- Added stable Sync negative-acknowledgement recovery codes
  `SYNC_DATA_REALM_NOT_READY` and `SYNC_DATA_REALM_UNAVAILABLE`, alongside the
  existing receipt-expiry/capacity codes. `sync.ack` now carries its owning
  `plane` when required by multiplexing plus optional machine-readable
  `errorCode`; clients roll back the rejected optimistic attempt and follow
  readiness state instead of parsing or tight-looping the human error string.
  `ClientConfig`/`SyncClientConfig` and both client surfaces now expose
  `onMutationRejected`, delivering the exported table/operation/plane/code/
  source record only after local rollback without allowing observer failures
  to interrupt Sync progress.
- Added the runnable `examples/guardian-fabric-proof` application as the
  combined Guardian/Fabric/Torrent acceptance fixture for the Administration
  Organization, customer workspaces, advanced RBAC, user API-key lifecycle,
  ID-only Guardian anchors, physical tenant task databases, multiplexed
  realtime Sync, and a versioned human-review workflow whose approved branch
  writes through its actor-scoped Fabric capability. Its tests use the same
  pure configuration factory as the runnable server so fixture-only policy
  cannot drift from the documented example.
- Added a safe, configurable web-auth return flow. Apps can set the top-level
  `postLoginPath` option (also available on `AppProvider`) while one validated
  local `redirect` deep link takes precedence after login. Server guards retain
  the requested path and query, client guards can also retain the fragment, and
  authenticated visits to the login route no longer strand users there.
- Added `useAuth().isRestoring` and coordinated browser refresh-token rotation.
  Browsers with Web Locks serialize one-time token rotation across tabs and
  workers, and each waiter rereads the current persisted token after acquiring
  the lock before it refreshes.
- Added native desktop and mobile authentication through a registered public
  OpenID Connect Authorization Code + PKCE provider and the
  `@zero/framework/native` SDK. Native sessions use the existing Zero users,
  MFA/account gates, route/resource authorization, live revocation generation,
  rotating refresh-token families, system-browser registration, and secure
  platform storage adapters; no client secret or copied signing key is used.
- Added packaged, dependency-free desktop loopback and mobile browser-session
  adapter recipes, plus outside-tree tarball compilation coverage for the public
  native SDK entry point in Bun desktop and browser-compatible build targets.
- Added a process-shared native credential broker and revision-ordered IPC
  client so multi-window apps keep one vault owner and cannot apply delayed
  authentication or access-token responses after sign-out.
- Documented the Chrome Manifest V3 public-client profile: service-worker
  credential operations, revision-ordered extension-page messaging, exact
  `chromiumapp.org` redirects, Chrome Identity, narrow host permissions, and
  non-synced credential storage. Privileged extension pages remain explicitly
  trusted because Chrome storage is not worker-isolated. The independently
  versioned Chrome adapter is a functional private `0.0.0` preview and is not
  bundled into applications created or updated by Zero. Its extension-global
  storage binding prevents server, client, persistence, or namespace changes
  from orphaning an older refresh family.
- Added safe-by-default native authorization admission keyed from the direct
  socket peer, plus explicit trusted-proxy CIDR unwrapping that ignores spoofed
  forwarding headers from untrusted connections and rejects universal `/0`
  trust ranges.
- Added `zero update` for narrowly scoped framework dependency upgrades in
  existing apps, with local-checkout and published-package sources, dry-run
  planning, opt-in project checks, installed-package verification, and
  transactional backup plus attempted rollback of Zero-managed artifacts when
  installation fails. Rollback failures preserve a recovery backup and are
  reported explicitly. Added a checkout-bound `zero-update`
  wrapper for safely refreshing local package-mode apps without regenerating
  app code.
- Added opt-in browser-grade PDF rendering through `zero.pdf` and
  `@zero/framework/pdf`, including modern HTML/print CSS support, secure
  resource defaults, bounded rendering, direct storage composition, stable
  errors/observability, and replaceable renderer/storage adapters.
- Added `zero pdf install` and `zero pdf status`, generated-app convenience
  scripts, Platform Doctor PDF checks, deployment configuration, real Chromium
  integration coverage, and comprehensive PDF documentation.
- Added **Torrent**, Zero's durable versioned workflow graph engine. The code DSL and canonical
  JSON-safe IR now support trusted versioned activities, persisted choices,
  concurrent branches with deterministic joins, bounded keyed array fan-out,
  channel-neutral human/external interactions, and ReactiveDB-backed private
  scratch memory. Code and database definitions share append-only versions,
  canonical fingerprints, mutable revision-fenced drafts, activation and
  retirement, plus an administrator definition API guarded by the explicit
  `databaseCallable` activity boundary.
- Added real-time graph observability through safe owner/scope-manager-filtered
  `workflow_steps`, `workflow_events`, and `workflow_interactions` projections.
  React workflow hooks now expose all active nodes, ordered redacted events,
  open waits, accurate parallel/input-wait flags, stable root-node progress,
  separate fan-out/delivery progress, version-pinned starts, and idempotent
  response submission whose privacy-safe result retains public validator
  rejection codes/messages without returning response values. The scope-fenced
  `useWorkflowTopology` hook loads a
  run's immutable sanitized presentation topology once and reports current
  transport failures through a stable frontend observability code. Definition
  IR, memory, policies, every event payload, interaction bodies, and all
  workflow instance/step inputs, outputs, and raw errors remain server-only.
  The frozen
  migration `030` adds graph/version/interaction state and conservatively
  backfills compatible Zero 1.3 workflow history. Appended migration `031`
  preserves that history while adding tenant-scoped interactions, per-scope
  definition names, immutable parent scope, and non-cascading observable
  workflow relations.
- Hardened workflow Sync composition with a composite owner/manager plus
  delegate read-authority fence. Delegate denials, predicates, projectors, and
  validators remain authoritative; advanced-RBAC management resolution must
  be synchronous, and stale or non-comparable filtered sockets fail closed
  before final row delivery.
- Bounded durable workflow execution state with a 1 MiB per-value limit, a
  transactional 32 MiB per-run execution-value budget, per-interaction
  submission count/byte limits, and per-run event inbox/retention count and
  byte quotas. Paused graph runs buffer authenticated named events but reject
  direct interaction submissions with retryable `WORKFLOW_DRAINING`, preventing
  authorization or validation work from racing resume.
- Bound delayed authenticated event responses to a private MAC-sealed Guardian
  authority and exact actor snapshot, with live actor revalidation before
  policy and commit. Added an explicit scope-checked system-event entry point;
  legacy/unsealed events can no longer answer interactions.
- Fenced custom interaction authority through the final response transaction.
  Synchronous policies are reevaluated at commit, while asynchronous allows
  must return a revision-aware lease with a synchronous commit assertion;
  unfenced async allows fail closed as invalid configuration.
- Sealed the complete durable event command/private envelope and made it
  immutable. Event-delivered interaction responses now carry a trusted origin
  and exact event foreign key; the public `event` channel/submission namespace
  is reserved, released rows upgrade as untrusted external submissions, and
  terminal/restart cleanup no longer infers runtime authority from public
  strings.
- Added migration `032` and a private durable workflow runtime generation
  lease. One live service owns recovery and execution for each physical
  workflow database; heartbeat expiry permits takeover, while exact-generation
  commit fences reject late legacy, graph, fan-out, interaction, authority,
  event/pause, and definition/draft writes from a former owner.
- Added migration `033`, a topology-independent Torrent integrity layer shared
  byte-for-byte with the maintained 1.3 compatibility line. SQLite now rejects
  malformed definition catalog values, cross-source active versions, invalid
  retirement transitions, drafts whose source or base version does not belong
  to their definition, and incoherent claimed/consumed/discarded event-delivery
  markers on either legacy or authority-sealed schemas.

### Fixed

- Rebuilt durable workflow execution around a strict sequential frontier and
  crash-safe attempt fencing. Retries can no longer let later steps overtake
  an unfinished predecessor; buffered events, claimed payloads, wait and retry
  deadlines, pause duration, and idempotency identity now survive restart;
  cancellation, pause, timeout, and late handler completion use first-winner
  durable transitions. Startup registers application handlers before a
  whole-set recovery preflight, publishes the ready service before recovered
  work is dispatched, and fails closed on malformed state or missing live
  handlers without partially normalizing stored runs. Workflow HTTP and Sync
  reads are now owner-scoped, with manager access limited to the active
  application/tenant service-data scope; executable topology
  remains server-only, definition start/inspect access is declarative, and all
  Sync writes to framework workflow tables are denied. Added stable workflow
  error/observability codes, structured client `ApiError` handling, live React
  run/progress actions, indexed repository queries, immutable ownership/parent
  guards, deterministic restart/concurrency/lifecycle coverage, and complete
  registration, recovery, authorization, hooks, and Zero 1.3 upgrade docs.
- Made event-delivered interaction acceptance crash-consistent. Accepted
  responses retain their exact claimed event until claim consumption, queue
  accounting, and wait completion commit together; restart and competing
  external-response races now atomically discard losing reservations and
  claims without reapplying a response or stranding queue capacity.
- Hardened workflow composition boundaries: app Sync filter projections are
  composed with Zero redaction across snapshot, catch-up, and live delivery and
  fail closed if they change row identity; managed workflow observability
  emitters reassert live authority immediately before sink writes.
- Added a shared browser authorization-data revision for live same-scope policy
  changes. Sync purges now cancel scoped HTTP work, clear cached authorization
  and workflow topology, reject late responses, and mask official hooks until
  replacement authority validates even when account and tenant IDs are stable.
- Made KV same-key mutations genuinely atomic within one service instance.
  Compare-and-set, counters, and all limiter shapes now make their decision and
  commit under one per-key boundary, return the result produced by their own
  mutation, use one recorded timestamp across decision and replay, preserve
  independent-key concurrency for unbounded stores, and coordinate globally
  when bounded capacity can evict unrelated keys. Durable journals now use a
  strict v2 sequence format with compatible v1 migration, exact result capture,
  crash-durable file/directory sync, torn-tail repair, journaled TTL cleanup,
  and atomic fsynced checkpoints. Startup gates downstream Elysia routes until
  recovery completes; managed lifecycle and background-persistence events stay
  bound to their owning app runtime. Granular flush/checkpoint failure codes
  are dual-emitted with the deprecated background-persistence umbrella code
  during a compatibility window. Deterministic concurrency, lifecycle,
  persistence, checkpoint, upgrade, failure, and restart coverage protects the
  contract.
- Made Fabric coordinator existing-only acquisition prove the target file
  exists before reserving or evicting capacity, then recheck after admission to
  close disappearance races. Missing targets no longer evict a healthy idle
  actor at capacity. Aggregate drain/shutdown failures now include bounded,
  privacy-safe canonical failure-code counts without accepting actor-supplied
  aggregate metadata.
- Consumed every background Sync authorization-revalidation rejection and
  report it through `SYNC_AUTH_REVALIDATION_FAILED` with only the channel and
  trigger before fail-closed invalidation. Local socket authorization state is
  cleared even when subscription teardown, capability release, observability,
  or transport close throws, preventing one broken connection from preserving
  or blocking cleanup of the remaining sockets.
- Fenced identity-projection acknowledgements, releases, and quarantines by a
  monotonic lease-attempt generation, closing stale-worker ABA races even when
  the same worker ID is reused. Rebuilt-target replay now leaves immutable
  completed source history intact on retryable target failures, validates the
  exact durable lease/watermark schema, and keeps tenant target registration
  plus initial user/membership seeding atomic.
- Kept tenant Sync snapshot TEMP-table cleanup outside the durable authority
  commit guard so one completed snapshot cannot detach other live bindings.
  ID-only Guardian anchor projection now rechecks its private routed
  capability at the actor FIFO head without taking application-data commit
  authority, allowing an immediately added member to switch into the tenant
  while ordinary application writes remain revision-fenced.
- Moved persisted automatic Sync-mode decisions into `systemDb` while still
  measuring application rows from `db`, and reserved every ID-anchor/projection
  mirror table from generic Sync reads and writes. Separate application/system
  snapshots, catch-up cursors, built-in services, and physical table placement
  now have adversarial integration coverage.
- Distinguished a retryable Guardian mutation collision with an active data
  commit as `AUTH_COMMIT_CONFLICT` instead of incorrectly telling a current
  user that authentication state changed. Browser SDK errors expose the
  server-owned `retryable` flag without changing existing call shapes.
- Validated physical-tenant Sync catalogs during plugin composition and stopped
  disguising unexpected catalog/protocol construction defects as tenant-auth
  failures; only the exact missing-tenant-authority condition receives the
  authentication close code, while server defects follow standard Sync
  observability and failure handling.
- Made migration drift classification and `ADD COLUMN` draft generation share
  one SQLite-aware parser. Unsupported primary-key, unique, generated,
  autoincrement, default, `NOT NULL`, and foreign-key combinations are now
  omitted for explicit rebuild review; data-dependent supported additions are
  marked guarded, and foreign-key `SET DEFAULT` actions are no longer confused
  with a column default.
- Enforced one lossless primary-key contract across direct ReactiveDB schema
  definition, app-config resolution, Fabric realm admission, and physical
  actor startup. Application tables now accept only declared SQLite `TEXT` or
  `INTEGER` affinity primary keys; `REAL`, `BLOB`, `NUMERIC`, typeless, and
  composite keys fail before use. Column definitions are isolated before SQL
  generation with SQLite-aligned tokenization, so top-level separators,
  injected table constraints, comment-split constraints, or ambiguous quoted
  type declarations cannot create a hidden composite key. Safe integer keys
  canonicalize to protocol string row IDs, and Platform Doctor reports
  definition or affinity failures at the exact table column.
- Moved deterministic Fabric realm incompatibilities to definition-time
  admission. `defineDatabaseRealm()` now rejects non-primary `BLOB`/typeless
  columns, generated columns, mutating foreign-key actions, SQLite/Zero-owned
  object names, and natural-identity index/table collisions with
  `DATABASE_CONFIG_INVALID`; actor startup retains independent physical
  hidden-column, affinity, and schema-drift defenses.
- Restricted registered Fabric commands to a frozen tracked-data capability.
  Command handlers retain ReactiveDB CRUD, identity, query, transaction, and
  post-commit APIs without access to raw SQL/SQLite handles, schema mutation,
  listeners, lifecycle controls, or internal-change surfaces. The per-command
  facade is revoked after result validation so retained methods cannot mutate
  outside the receipt/publication boundary.
- Preserved hot-image write exhaustion as the closed `max-bytes` classifier
  across actor and coordinator sanitization. The existing app-local operation
  failure event now reports `failureReason: 'hot-max-bytes'` while continuing
  to discard paths, SQL, row data, raw SQLite errors, and measured byte values.
- Made tenant-member role selection explicit across validation and service
  boundaries. Creation defaults an omitted role list to `member`, rejects an
  explicit empty list, requires exactly one simple-mode role, and bounds
  advanced creation to 32 roles without silently choosing the first value.
  Customer membership updates may still deliberately clear assignable roles,
  while Administration Organization memberships must retain administration
  authority. Application and customer advanced replacement now treat only a
  literal empty array as a deliberate clear; malformed, sparse, blank, and
  duplicate headless inputs fail with stable validation errors instead of
  being filtered into a different grant set.
- Validated verified-domain request roles as customer-organization roles even
  while the feature is disabled, hardened tenant input canonicalization against
  non-string values, and kept empty/runtime auth service contexts structurally
  identical.
- Kept verified-domain onboarding `/start` non-enumerating during internal
  failures while reporting `AUTH_DOMAIN_START_FAILED` through the app-local
  error channel, retained private DNS causes without reflecting them to Auth
  clients, and deferred transaction-coupled Auth success events plus every Auth
  email-outbox worker wake until the outer commit succeeds. Invalid headless
  status/filter inputs now fail with stable typed errors before mutation,
  explicit runtime `null` role selections no longer become defaults, stale DNS
  leases emit no result, and platform-admin SDK role contracts encode non-empty
  selections with their required revision fence. Caller-owned registration,
  invitation-acceptance, and user-creation inputs are now detached before
  password hashing, DNS, proof, and live-authority callbacks can yield or mutate
  audit/authorization state; a failed post-commit observer can no longer report
  a committed domain verification as a failed request.
- Updated the Elysia, validation, file detection, Tailwind/Vite/PostCSS, and
  synchronized AI SDK dependency families within their supported major lines,
  eliminating all advisories reported by `bun audit`. Dependency auditing is
  now an explicit release and clean-checkout gate.
- Bound authenticated browser fetches to the configured Zero server origin.
  Cross-origin targets now fail locally with
  `AUTH_REQUEST_ORIGIN_MISMATCH` before restoration or credential access, while
  relative, root-relative, and same-origin absolute requests keep their public
  behavior.
- Restricted native identity state and Chrome broker IPC to the documented
  standard OIDC identity claims. Arbitrary signed private claims are discarded
  after validation instead of being persisted or copied across the public
  credential-free boundary.
- Made application startup and shutdown ownership atomic. Managed Auth, KV,
  and Workflow services now finish startup before `createApp()` publishes the
  app; standalone plugins gate requests on the same caught startup promise and
  stop their listener after failure. Failed composition disposes app-local
  registrations and owned SQLite, while Scheduler, PDF, Vector, and KV cleanup
  is idempotent and awaited by the runtime stop barrier.
- Closed a hot-SQLite shutdown durability race: a final synchronous snapshot
  now supersedes older in-flight periodic work without allowing that older
  completion to overwrite the close snapshot, and a failed final snapshot
  leaves the database open for an explicit retry.
- Fixed `multi/simple` to `multi/advanced` upgrades silently retaining only
  protected owners. Zero now validates and adopts every non-removed active or
  suspended membership role, preserves owner behavior, excludes removed
  history, rolls back the complete transition on any registry/readiness/audit
  failure, and records framework adoption with system provenance instead of a
  fabricated user actor.

- Fixed public tenant-onboarding request admission so invitation inspection,
  join-request submission, and verified-domain onboarding use the same
  exhaustive six-flow runtime and persistence contract. Append-only migration
  `022` preserves legacy rows and indexes while widening historical databases;
  migration `012` remains immutable, and tenant-only onboarding routes are
  concealed before admission in single-tenant mode.
- Made managed app shutdown transport-first and deterministic on Bun: Zero now
  force-closes the native listener before runtime/database cleanup, then runs
  Elysia stop hooks. Accordingly, `createApp().stop(false)` and `.stop()` also
  force-close active native connections; applications that need a protocol-
  level drain must complete it before calling `stop()`.
- Bound live Sync mutation origins to exact committed local sequences instead
  of ambient delivery state. Transaction batches retain one socket origin,
  reentrant application writes remain originless, delayed local drains keep
  their attribution, and rollback, gap, invalidation, external, and replay
  paths cannot leak it.
- Serialized concurrent migration runners on SQLite's writer lock and rechecked
  durable state inside each forward/rollback transaction, preventing two stale
  replicas from both applying the same migration during startup. Opposing
  forward/rollback operations now fail safely instead of creating dependency
  gaps, and incomplete registries refuse unknown durable versions. Lock-
  acquisition timeouts do not create false failure events; failed rollbacks
  retain their applied state; rollback keeps `_migrations` synchronized; and
  partial or previously stale legacy ledgers reconcile per version. Concurrent
  backup contenders retain one audited backup, while skipped copies are
  discarded. Migration Doctor now reports the latest failed attempt separately
  from the last successful applied/rolled-back state.
- Closed mutation-authority time-of-check/time-of-use windows across platform
  user administration, application-role administration, tenant invitations,
  join review, verified-domain operations, and related lifecycle email work.
  Long-running mutations now capture a secret-free reference to the exact
  request session and revalidate it at the transaction/commit boundary; email
  delivery rechecks authority before persisting usable links. Auth responses
  now use private/no-store cache policy except for public JWKS discovery.
- Hardened shared auth-authority polling against startup and concurrency races.
  A first durable revision observed after a socket handshake now revalidates
  that socket, and authority changes arriving during an in-flight socket or
  managed-ephemeral sweep queue a follow-up pass instead of waiting for the
  slower periodic fallback.
- Moved ReactiveDB change-sequence allocation from a process-local counter to
  a SQLite-owned transactional log state. Application writes, explicit-format
  replay rows, sequence advancement, pruning-watermark movement, and physical
  pruning now commit or roll back together; retained legacy-v0 histories resume
  above their existing maximum without collisions across file-backed writers.
  A reserved seq-0 sentinel, immutable-log triggers, exact startup validation,
  and a poisoned legacy allocator make format/downgrade mistakes fail closed.
  The first fenced upgrade requires a coordinated stop of every pre-fence
  process sharing the SQLite file and cannot be rolled back to an older binary.
  Database reopen retains replay history by default; intentional clear now
  discards retained positive rows without resetting/reusing the sequence.
  File-mode Sync now
  polls that durable log, relays other connections' writes through each
  runtime's ordinary policy/fanout path, suppresses local duplicates, and
  classifies retention/continuity/format gaps, synchronously resets stateful
  authorization-policy caches, and closes sockets for a clean snapshot.
  Missing/async/throwing resets and non-retryable log failures latch the
  runtime closed for current, pending-auth, and future sockets until restart.
  Managed table and State SQL is explicitly bound to SQLite's `main` schema so
  connection-local temporary tables cannot shadow durable writes. This shared-file
  support does not replicate `hot`/`ephemeral` databases, separate database
  files, cross-host messages, or RAM-only ephemeral topic values.
- Closed default `createApp()` framework-table Sync reads across snapshots,
  catch-up, and live delivery: users, workflow definitions, and Storage
  metadata are private; notifications, receipts, rooms, and workflows now use
  their target/owner/membership policies. Room authorization revisions update
  independently of requested tables, and each app's policy captures its own
  ReactiveDB instance.
- Hardened framework authorization boundaries for notification receipts, room
  membership/detail routes, workflow ownership, inherited file-route API auth,
  middleware user properties, and Storage property grants. Direct
  `StorageService` consumers using property grants must now provide
  `isPolicyTrustedProperty`; without it, new property grants are rejected and
  persisted property grants fail closed.
- Tenant-scoped registered resources now server-stamp their discriminator and
  enforce it in generated CRUD, `/api/data`, Sync snapshot/catch-up/live
  delivery, mutations, and final SQL commit boundaries. Notifications, rooms,
  Storage, state/ephemeral channels, and durable workflow execution use the
  same live tenant authority; a global platform administrator receives no
  implicit tenant data-plane access. Startup also verifies that the actual
  SQLite table has the configured resource primary key as its sole primary key
  and that its tenant discriminator exists, is `NOT NULL`, and is not the row
  primary key; Doctor separately warns when declared index guidance does not
  show the tenant field leading a likely index.
- Added request-bound server service facades for multi-tenant routes and sealed,
  revalidated workflow execution authority. Raw database and setup services
  remain available only through the explicit `zero.unsafe` escape hatch in
  tenant-shaped request code.
- Hardened local auth navigation against external, scheme-relative, malformed,
  duplicate, recursive, backslash/control-character, and canonicalization-unsafe
  redirect targets. Login paths with equivalent trailing slashes are treated as
  the same route, and unsafe return targets fall back to `postLoginPath`.
- Upgraded `DatePicker` from a button-only calendar trigger to a synchronized
  typed input and calendar control. Unambiguous U.S. numeric dates with `/` or
  `-` normalize to the existing long display, while invalid or disabled dates
  are never emitted through the controlled value contract.
- Fixed authenticated Eden Treaty requests, including multipart `File`
  uploads, so the browser sends exactly one bearer value, replaces it after a
  401 refresh, and waits for an in-flight session restoration before sending
  the request body.
- Made Sync reconnects authoritative across server restarts, authorization-scope
  changes, sequence gaps, and socket backpressure. Clients now replace stale
  full and lazy caches when required, purge data after access changes, and use
  bounded privacy-safe mutation receipts so an uncertain retry either returns
  the current authorized result or fails closed without executing a write
  twice.
- Made `create-zero --force` transactional and boundary-safe: CLI option values
  can no longer become deletion targets, broad/overlapping/symlinked paths fail
  closed, generation and local package installation finish in a sibling staging
  directory, and replacement uses a checked backup/swap with rollback.
- Isolated independently versioned Rust/Tauri and Chrome SDK repositories from
  framework packaging, test discovery, generated apps, and updates. Scaffold
  replacement now refuses targets containing root or nested Git repositories,
  and custom templates never copy `.git` metadata. Both SDK repositories remain
  functional private `0.0.0` previews, not released framework packages.
- Moved public password-recovery and verification-resend delivery onto a
  durable privacy-safe outbox with identical immediate responses, bounded
  leasing/retry/dead-letter behavior, terminal PII scrubbing, crash recovery,
  per-attempt provider idempotency, and shutdown ordering that joins delivery
  before Sync or SQLite teardown. Deterministic provider 4xx responses now
  dead-letter once with a stable safe code, while 408/425/429, network failures,
  and 5xx responses retain bounded retry behavior without storing provider
  response details.
- Made email verification a single atomic security transition: consuming one
  link now verifies the account, revokes pre-verification sessions, advances
  the auth generation, and invalidates every sibling verification link before
  a new session is issued. Standalone `createAuthPlugin()` compositions can use
  `installAuthStopBarrier()` so `await app.stop()` joins auth email delivery
  before the caller disposes its injected database; Doctor warns when a direct
  public plugin composition omits that barrier.
- Bound every local authentication completion to the exact security generation
  proved or committed by its password, registration, email-verification, MFA,
  invitation, or password-change ceremony. A concurrent reset or revocation can
  no longer let an older proof adopt a newer generation while token signing is
  in flight; the handoff fails with `AUTH_STATE_CHANGED`. Tenant-onboarding
  continuation consumers also recheck that generation inside the invitation or
  join-request transaction before consuming the one-time proof.
- Named Zero's integrated identity, tenancy, session, and authorization system
  **Guardian** in documentation without renaming any `auth.*` configuration,
  route, package export, database object, or TypeScript API.
- Preserved the documented single-tenant page-cookie upgrade path: a verified
  pre-upgrade cookie with no generation claim may adopt the current generation
  only through its exact live refresh row, while explicit mismatches and all
  unbound multi-tenant legacy credentials continue to fail closed.
- Replaced per-app anonymous SIGINT/SIGTERM listeners with one process-shared
  createApp shutdown dispatcher. Normal stops unregister cleanly, repeated
  signals share one shutdown, and every active app lifecycle settles before the
  process exits.
- Derived a stable RFC 7638 key ID when a managed `AUTH_SIGNING_KEY` JWK omits
  `kid`, keeping JWT headers and JWKS discovery consistent across restarts and
  replicas that share the same key material.
- Bounded canonical auth-email inputs to the practical 254-character mailbox
  limit before identity lookup, storage, or background delivery admission.
- Added centralized, generous auth HTTP request bounds so oversized login
  identifiers and passwords are rejected before Argon2, oversized tokens before
  hashing or JWT work, and oversized admin search/profile/property payloads
  before database work, while retaining structured JSON user-property values.
- Bound native access tokens to live session families so sign-out, replay
  detection, family eviction, client removal, and administrator revocation are
  enforced on the next Zero HTTP request instead of waiting for JWT expiry.

- Made guarded native-auth migration backups WAL-safe by snapshotting the live
  SQLite connection before schema rebuilds, so committed WAL pages and existing
  application data are present in the recovery copy.
- Auth-enabled apps now default WebSocket Sync to authenticated-only. Apps that
  intentionally expose anonymous Sync must opt in with `syncAuth: 'public'`;
  startup observability and Platform Doctor report when the secure default is
  inherited so upgrades are explicit.
- Restored readable dark-mode contrast for warning badges in the admin-user
  security and auth-readiness surfaces, and added a reusable theme-aware
  `warning` Badge variant.
- Canonicalized auth email identities by trimming and lowercasing addresses
  across registration, administration, login, and password recovery while
  leaving usernames case-sensitive. Password-reset confirmations are now
  enumeration-safe, and privacy-safe requested, delivered, suppressed, and
  failed-delivery outcome events distinguish operational results without
  logging addresses, action tokens, or provider credentials.
- Made administrator-forced password gates delivery-only: setup/reset email
  must be accepted before Zero gates the account and revokes sessions, generic
  user updates cannot enable the gate, failed admin-created setup delivery
  rolls back only an exact untouched new account, concurrent identity or
  durable-reference adoption preserves the account, expired receipts recover
  by the same rule, and an explicit confirmed recovery action can clear an
  already-stranded gate for another user while invalidating sessions and
  outstanding links.
- Made reset/setup password completion atomic and sessionless. A successful
  action consumes its exact one-time link, saves the new password, clears the
  password gate, revokes existing sessions, clears browser auth state, and
  requires a fresh login, so later MFA delivery or session-signing failures
  cannot make a committed password change appear to have failed.
- Hardened email lifecycle readiness and failure cleanup. Sender/reply-to and
  Resend API-key environment fallbacks now contribute to real readiness,
  link-email capabilities additionally require a public app URL, rejected
  recipients fail closed, and undelivered reset/verification tokens plus email
  MFA challenges are removed so retries are not trapped behind silent
  cooldowns.
- Upgrade note: action links created before this hardening do not carry the new
  identity/generation binding and are rejected after upgrade. Resend any
  still-pending setup, reset, or verification email from the upgraded admin UI.
- Preserved authentication across browser refreshes and direct protected-page
  navigation with a revocable HttpOnly page session, while keeping APIs,
  mutations, server extensions, and sync strictly Bearer-authorized. Authenticated
  SSR now bypasses ISR and uses private/no-store response policy.
- Made locally linked `zero-new` projects typecheck cleanly by preserving
  package symlink boundaries in generated TypeScript configuration.
- Declared Elysia's required runtime peers in the framework package so fresh
  package-mode projects can run Doctor and start without missing-module errors.
- Changed local app creation to install a publish-style framework archive,
  preventing duplicate React runtimes and checkout-only file links in apps.
- Expanded package regression coverage to install a packed framework in a
  temporary outside-tree app, verify packaged docs, typecheck, and render SSR.
- Increased the package integration-test timeout for slower mounted filesystems.

## 1.3.3 - 2026-10-02

Maintained compatibility release for applications that must remain on Zero's
legacy single-database 1.3 topology. Use the exact `v1.3.3` tag or the
maintained `release/1.3` branch; the normal stable update wrapper follows 2.0.

### Added

- Added a public token-aware Popover subpath for composing table filter menus
  and other app controls without importing internal Animate UI files.
- Added the MIT-licensed Mischief UI `StreamingText` component as a first-class
  Zero export for AI, agent, and live text output. It supports async string
  sources, caller-owned progressive text, known-text replay, semantic-token
  cursor styling, reduced motion, and sentence-level screen-reader
  announcements. The package, source-copy registry, docs, tests, and required
  Tinkerers Labs notice are included together.

### Improved

- Upgraded DataTable's toolbar into a responsive control plane with a compact,
  table-only animated search, schema-aware exact/contains/array filters,
  selection-aware `controls`/`actions`/`supplemental` slots, accessible
  pagination, wrapper forwarding, and packed-package coverage. The existing
  `toolbarActions` outlet remains backwards compatible.
- Reworked the theme control around one masked sun/moon SVG and a native View
  Transition that reveals the new theme in a circle from the activated toggle.
  Keyboard users receive a control-centered reveal, reduced-motion preferences
  switch immediately, unsupported browsers retain a safe fallback, and
  multiple toggles use independent hydration-safe SVG masks.

### Fixed

- Updated the maintained 1.3 line's coordinated AI SDK 6 provider family
  within its existing major versions so fresh 1.3.3 installs resolve the
  patched `@ai-sdk/provider-utils` cohort. The 1.3 line now commits its Bun
  lockfile so release verification is reproducible.

## 1.3.2 - 2026-10-02

Maintained compatibility patch for applications that must remain on Zero's
legacy single-database 1.3 topology. Use the exact `v1.3.2` tag or the
maintained `release/1.3` branch; the normal stable update wrapper follows 2.0.

### Fixed

- Made event-delivered interaction acceptance crash- and race-consistent.
  Accepted responses retain their exact claim until claim consumption, queue
  accounting, and wait completion commit together. A direct response that wins
  while event policy is pending now atomically releases the losing reservation
  and claim, including after restart, without stealing a later wait's event.

## 1.3.1 - 2026-10-02

Compatibility release for applications that must remain on Zero's legacy
single-database 1.3 topology. It names and hardens the **Torrent** workflow
subsystem without importing Guardian multi-tenancy, ReactiveDB Fabric, or the
2.0 system/application database split. This initial compatibility tag is
superseded by `v1.3.2` and should not be selected for new updates.

### Added

- Added the versioned workflow graph engine, database definitions and drafts,
  durable interactions, conditional/parallel/fan-out nodes, private scratch
  memory, owner-scoped real-time projections, and migrations `030`, `032`, and
  topology-neutral `033`.

### Fixed

- Hardened Torrent sequencing, retry/recovery, cancellation, pause, timeout,
  event/wait delivery, fan-out, definition integrity, privacy, authorization,
  single-owner runtime fencing, and accepted-event crash recovery.
- Made ReactiveDB tracked writes and durable sequence records atomic across
  handles, rejected asynchronous transaction callbacks, and preserved commit
  order for reentrant listeners and live Sync delivery.
- Included the maintained 1.3 line's KV concurrency/durability, authenticated
  multipart transport, auth-navigation, native-auth, Sync recovery, PDF,
  packaging, security, and lifecycle fixes accumulated since 1.3.0.

## 1.3.0 - 2026-07-06

Framework-readiness release focused on package-mode development, safer app
composition, stronger auth flows, richer admin surfaces, and a Zero-driven
LaunchBoard reference app.

### Framework Distribution

- Added a stabilization plan focused on audit, docs, package-mode hardening,
  local app creation, and release readiness instead of new feature expansion.
- Added a root `README.md`, comprehensive canonical `llms.txt`, and `llm.txt`
  compatibility pointer so humans and agents have clear framework entry points.
- Improved `create-zero` with `--local`, `--install`, and `--template` support
  for unpublished framework development and local app initialization.
- Converted `scripts/create-project.sh` into a package-mode wrapper over the
  local `create-zero` flow instead of copying framework source into apps.
- Added package metadata and a package `files` allowlist that includes the
  source exports, package-mode starter, docs, README, agent guide, and
  changelog.
- Added `bun run test:package`, including a tarball smoke test that packs the
  framework, verifies the package-mode starter is included, extracts the
  tarball, and runs `create-zero` from the packed package.
- Expanded the generated app README with setup, project shape, canonical import
  examples, `.env.example` guidance, and the packaged docs location.
- Expanded `llms.txt` into a full agent-facing framework documentation bundle
  with setup, package mode, backend/frontend usage, built-in systems, UI rules,
  verification, and a complete docs catalog with descriptions for every docs
  Markdown file.
- Added Doctor source usage audit checks for app-owned frontend/backend code,
  including raw controls, custom modal/toast usage, direct backend provider
  bypasses, internal imports, backend `console` calls, and large-file
  responsibility warnings.
- Added `zero-doctor` local wrapper support for running the framework checkout's
  doctor from generated apps before the package is published.
- Reworked the package-mode starter into a blank app-owned project shape with
  server-rendered default layout/page files, empty schema/config defaults,
  app-owned `components/`, `hooks/`, `lib/`, and `server/resources/` folders,
  and no TypeScript fallback aliases into `@zero/framework/src`.
- Added `bun run install:local-tools` to install repeatable local `zero-new`
  and `zero-doctor` wrappers in `~/.bin`; `zero-new` can create a target
  folder or initialize the current directory while keeping Zero in
  `node_modules/@zero/framework`.

### Auth And Account Security

- Expanded the built-in auth lifecycle with configurable public/private
  registration, first-user admin bootstrap, email verification, password reset,
  setup-password, and branded account email flows.
- Added optional or enforced MFA support with email OTP and self-hosted TOTP
  authenticator methods, including enrollment, challenge, method storage,
  challenge persistence, and recovery-safe token handling.
- Split the auth implementation into smaller responsibility-focused plugins and
  services for sessions, runtime wiring, MFA, user properties, schemas, response
  mapping, and account email templates.
- Improved default auth screens with the platform layout, smoother transitions,
  subtle token-driven input focus states, animated icon behavior, email
  verification screens, MFA enrollment/challenge screens, and reset/setup
  password flows.
- Updated admin user management to support richer account lifecycle actions,
  user-property editing, admin promotion controls, and the newer auth contracts.

### LaunchBoard Reference App

- Reworked LaunchBoard into a package-mode reference app using root
  `zero.config.ts`, a thin `app/server.ts`, framework imports through
  `@zero/framework/*`, app-owned route files, and explicit resource
  registration.
- Added public registration defaults for LaunchBoard with first-user admin
  bootstrap, optional MFA, and email verification disabled by default for local
  demo use.
- Made LaunchBoard categories, boards, columns, and cards owner-scoped through
  resource policies, row-filtered sync, `owner_id` fields, and owner-aware
  mutation helpers.
- Removed seeded demo assumptions so new users start from clean empty states in
  the category switcher, sidebar, and board workspace.
- Added LaunchBoard table compatibility and owner-index helpers, then registered
  those indexed fields with Doctor so owner-filtered app data avoids noisy
  index warnings.
- Split LaunchBoard data code into focused type, utility, collection, and
  mutation modules so the reference app stays easier for agents to read and
  extend.

### Doctor And Runtime Guidance

- Added Doctor source usage audit checks for app-owned frontend/backend code,
  including raw controls, custom modal/toast usage, direct backend provider
  bypasses, internal imports, backend `console` calls, and large-file
  responsibility warnings.
- Added `doctor.indexedFields` app config so apps can document known indexes for
  policy-filtered fields without hard-coding every app table into the platform.
- Made Doctor resource-aware for sync policy checks so tables covered by
  registered resource policies are not reported as unprotected app sync tables.
- Improved Doctor output so info-only runs finish as completed reports rather
  than warning reports.
- Added tests for package exports, distribution packaging, scaffold behavior,
  Doctor usage audit checks, resource-aware sync policy reporting, and app
  config typing.

### Admin And Storage UI

- Improved storage management with richer drive detail surfaces, settings,
  permissions, auth-aware configuration helpers, bucket visibility, and clearer
  admin inspection paths.
- Expanded reusable admin data-management surfaces around master-detail state,
  data browsing, row detail views, and table-style platform UI composition.
- Improved AppShell sidebar behavior for empty workspace/category lists so
  users can still reach create actions without seed data.

### Docs

- Added and updated docs for package-mode apps, framework developer surfaces,
  LaunchBoard, auth architecture, MFA/email verification planning, Doctor usage
  audit rules, storage/admin surfaces, SDK imports, component inventory,
  platform configuration, release flow, and start-here guidance.
- Expanded `llms.txt` into the canonical agent-facing guide and docs catalog so
  agents can discover Zero APIs before creating duplicate app infrastructure.

## 1.2.1 - 2026-07-02

Patch release for the public frontend component lane and Zero website/demo
composition.

### Frontend Components

- Added reusable `CtaSection` and `FooterSection` public components with
  package exports, `@zero/framework/react` barrel exports, and `zero add`
  registry support.
- Improved `FeaturesSection` icon bullets so Zero animated icons trigger from
  feature-row hover instead of rendering as static decoration.
- Expanded `Faq` composition support with custom header/list class hooks and
  title-less layouts for pages that provide their own section heading.

### Public Demo And Docs

- Expanded the public component docs and examples around landing-page
  composition using Zero public sections, text effects, code blocks, FAQ, CTA,
  footer, and the public design-token lane.
- Polished the reusable footer layout with labeled navigation, CTA copy,
  resource/social links, responsive overflow-safe footer actions, and stronger
  full-width visual hierarchy.
- Updated public component docs, component inventory, framework surface docs,
  SDK reference, start-here guidance, package exports tests, and `zero add`
  copy coverage for the new frontend components.

## 1.2.0 - 2026-07-01

Sitemap release for package-mode apps and public route discovery.

### Framework Runtime

- Added opt-in `sitemap` app config for serving request-time XML sitemaps from
  public static file-router pages.
- Added automatic route discovery that omits API routes, dynamic routes,
  catch-all routes, protected page/layout branches, and route-group folder
  names from sitemap output.
- Added manual sitemap entries, default `changefreq`/`priority`, public URL
  normalization, path excludes, and fail-closed behavior when route config
  cannot be imported safely.

### Tooling And Docs

- Updated `create-zero`, the package-mode fixture, and the legacy
  `create-project` script so generated apps show the sitemap setup.
- Added sitemap coverage to router, start-here, platform configuration,
  framework, system map, package-mode, and frontend docs.
- Added tests for sitemap config normalization, XML generation, auth/public
  route filtering, generated-app smoke behavior, and router mounting before the
  catch-all route.

## 1.1.0 - 2026-07-01

Framework-mode release that turns Zero into a package-first app platform while
preserving the in-repo LaunchBoard reference app as a durable example.

### Framework Runtime

- Added package-mode app composition through public `@zero/framework/*` exports, config-driven app startup, app-owned server routes, middleware, plugins, and service access.
- Added file-router route groups, route-owned layout branches, explicit route auth metadata, and client-side protected-route blanking/redirect behavior when auth is lost.
- Added a provider-only root layout plus route-group AppShell pattern so public flows, dashboards, and root-mounted app shells can coexist cleanly.
- Wired shared hot SQLite persistence into the platform runtime with memory-backed operation, snapshot recovery, file mode, and ephemeral mode options.
- Added durable platform KV/cache runtime with checkpoint/journal recovery, counters, namespaces, TTL, LRU eviction, and rate-limiter helpers.
- Reopened existing zvec collections cleanly so vector storage can recover and reuse persisted collections across restarts.

### Frontend And Reference App

- Preserved LaunchBoard as a tracked reference app under `app/`, using AppShell, ReactiveDB, platform modals, Radix-backed forms/selects, KanbanBoard, theme switching, and hot persistence.
- Added the route-group LaunchBoard structure at `/`: `app/(launchboard)/layout.tsx` owns shell chrome while `app/launchboard/launchboard-page.tsx` owns board content.
- Improved AppShell with the Animate UI/Radix sidebar pattern, workspace switcher, nested nav, breadcrumb/header row, theme toggler support, action menus, and animated icon handling.
- Improved form helpers, Radix-backed field rendering, Sonner styling, component inventory docs, forms docs, and frontend SDK docs.

### Tooling And Docs

- Expanded platform doctor coverage for route auth, package-mode config, resource policies, and newer runtime guidance.
- Updated start-here, framework, AppShell, router, LaunchBoard, SDK, auth, token, platform configuration, roadmap, and package-mode example docs.
- Added durable docs for webhooks and component inventory so app-building agents can discover existing Zero surfaces before creating duplicates.

## 1.0.0 - 2026-06-28

Initial versioned platform release.

### Platform

- Hardened the Elysia/Bun backend foundation with stricter sync policy, safer `/api/data` querying, result limits, pagination, sorting, filtering, and platform doctor guidance.
- Added first-class migration tooling with status, planning, rollback safety classification, schema history, drift checks, and doctor integration.
- Added centralized observability contracts, stable event codes, default sinks, frontend reporting, and a protected platform event endpoint.
- Added auth account lifecycle support for controlled registration, admin-created users, password reset/setup flows, email delivery through the platform email service, and admin user management capabilities.
- Added natural identity support for relationship-style tables so apps can keep one ReactiveDB sync primary key while enforcing composite uniqueness semantics.
- Added AI service integration for Vercel AI SDK providers, model aliases, provider readiness, conversation helpers, workflow bridges, tool registration, and documentation for required provider environment variables.
- Added zvec-backed vector storage with collection management, query helpers, AI bridge utilities, doctor checks, and documentation.

### Frontend

- Added and documented reusable admin user management, storage management, data table, details view, auth, storage, sync, workflow, AI, vector, upload, and platform-specific hooks.
- Added a generic hook library for common React behavior such as idle detection, clipboard, click-away, OS detection, text selection, debounce, and throttle helpers.
- Added Animate UI animated Lucide icons as the default platform icon pack through `@platform/frontend/icons`.
- Improved auth persistence and session refresh behavior so expired or invalid sessions redirect through the configured login route.

### Tooling And Docs

- Added `docs/start-here.md`, platform feature docs, frontend hook/icon docs, AI/vector docs, and updated environment examples.
- Added `bun run version:bump -- <semver>` for explicit package version metadata updates.
