---
id: zero.documentation-work
type: index
audience: [agent, maintainer]
owner: zero-documentation
status: draft
visibility: internal
---

# Documentation Working Evidence

This section holds preparation material for the documentation rebuild. It is
not a reader-facing API reference and must be excluded from future public-site
publication, search, and production agent bundles.

[Documentation index](../index.md) · [Process](../documentation-process.md)

## Available Material

- [Incremental storage](./fabric-incremental-io.md) records the Fabric, KV and file storage changes tested for 2.21.0.
- [Conversation list and shared items](./chat-inbox.md) records the inbox acceptance checks for 2.17.0.
- [Floating chat and conversation settings](./floating-chat.md) covers
  the launcher, minimized chats, optional Messages page, shared settings
  layout and acceptance checks proposed after Zero 2.17.0.
- [Built-in backup service follow-on](./built-in-backup-service-plan.md): native,
  configurable backups with destination adapters; recorded for later design,
  not part of the current worker/scheduler implementation or an available API.
- [Shared scheduling, jobs and worker foundation](./durable-jobs-and-workers-plan.md):
  the agreed prerequisite framework upgrade: cron/durable scheduling, fair worker
  pools, Guardian/Fabric/Torrent service integration, public facades, docs and
  final package qualification before calendar backend work.
  - [Private scheduling storage checkpoint](./durable-jobs-storage-checkpoint.md):
    real Fabric state/lifecycle, immutable admissions, permanent receipts, fenced
    handoffs, bounded overlap/recovery and explicit remaining managed integration.
  - [Calendar return handoff](./calendar-return-handoff.md): preserved UI and
    backend requirements to resume only after the shared foundation is qualified.
  - [Calendar managed integration plan](./calendar-integration-plan.md): reviewed
    configuration-to-UI/backend design, private Fabric placement, Guardian,
    authoritative booking/recurrence, Jobs/Torrent integration gaps, capacity,
    live updates, async native UI, adoption and staged qualification. Its
    [managed one-off core](../backend/calendar/index.md) is now connected on the
    implementation branch; later stages and release qualification remain open.
  - [Calendar participant admission notes](./calendar-participant-admission-notes.md):
    canonical Guardian-user references, independent discovery/detail/binding policy,
    final target-revocation fences, provisioning-clock gap, app-contact adapter
    boundaries and the next participant qualification matrix; not an implemented API.
  - [Independent appointment overlap design](./calendar-overrides-design.md):
    next canonical F4 package after effective locations; separate Guardian/object
    grants, readonly review, private keyed witness, atomic exception history and
    native editor ownership. Planned, not an enabled API or migration.

- [Logging and auditing replacement](./logging-auditing-replacement-plan.md):
  the current generic product plan replacing transport-centered activity with
  automatic native operations, historical lists, record views and duration,
  committed differences, public extension tools and a readable native DataTable.
  Includes configuration, public-asset safety, worker/storage ownership,
  retained-state transition and end-to-end release acceptance. Implemented on a
  feature branch; normal release qualification remains separate.
  - [Activity auditing qualification](./activity-auditing-qualification.md):
    source/browser checks, retained installed-archive/Linux proof, exact diagnostic
    candidate and outstanding release gates; not a selected main update.
- [Combined blog messaging and logging release](./combined-blog-messaging-logging-release.md):
  current assessment, remaining product polish, shared runtime failures, exact
  archive qualification and normal updater publication in execution order.
- [Durable messaging implementation](./messaging-backend-implementation.md): actor
  persistence checkpoint, remaining service boundaries and release gates.
- [Configurable messaging correction](./messaging-configuration-correction.md):
  directory/contact modes, manual/property-managed groups and independent internal
  assistants using existing Guardian, Fabric, AI, typing, Storage and presence.
- [Messaging management design](./messaging-administration-plan.md): planned
  single AppShell management organism, delegated database-backed settings,
  manual/Guardian-managed groups, safe previews and atomic membership changes.
  - [Management experience](./messaging-administration-experience.md): one
    adaptive table/detail/settings workspace, creation and rule-editing flows,
    native components, drafts, live updates and empty/error states.
  - [Implementation and qualification](./messaging-administration-qualification.md):
    staged backend/UI work, three design reviews, retained-state upgrades,
    security/concurrency/browser acceptance and normal updater release gates.
- [Native messaging workspace review](./messaging-workspace-review.md): real
  provider/SDK workspace integration, exact intents, per-lane drafts, read policy,
  bounded live history, native file/browser checks and remaining release gates.
- [Private chat avatar qualification](./private-chat-avatars-qualification.md):
  frozen 2.11.1 source/native/browser evidence, explicit release-task storage
  exception and the external receipt owning exact archive/publication results.
- [Private chat avatar release handoff](./private-chat-avatars-release-handoff.md):
  standalone patch boundaries, current relationship/private-byte policy and
  separately approved application adoption after exact-archive qualification.
- [Public support continuation](./messaging-public-channels.md): earlier visitor
  and human-destination planning. The [current native support manual](../backend/messaging/website-support.md)
  defines implemented sessions, routing and handoff; email/Facebook connectors
  are app-owned and outside the approved Zero baseline.
- [Blog publishing implementation](./blog-publishing-implementation.md): private Fabric
  content, publication snapshots, media, metrics and the remaining presentation,
  editing and release qualification gates. Unreleased feature work is not the
  selected main archive.
- [PracticeIQ navigation, audit and avatar repair](./practiceiq-integration-repair.md):
  main-based isolated repair, exact installed baseline, framework/app ownership,
  real document-request/retention/native upload checks and release gates. Blog
  work and production state remain excluded.
- [Whole-platform audit](./audits/index.md): source-backed inventories,
  public-surface catalogs, findings, and the execution ledger.
- [Templates](./templates/index.md): reusable system-inventory and feature-guide
  checklists. Templates do not establish implemented capabilities.
- [Documentation checks](./checks/index.md): read-only Bun authoring checks and
  synthetic parser regressions; not public Zero commands.
- [Filters integration plan](./filters-integration-plan.md): planned standalone
  query editing, compact visuals, DataTable/Data Studio integration, execution
  parity, authorization, verification and documentation deliverables.
- [Configurable core logging](./logging-system-plan.md): basic through detailed
  activity/compliance presets, granular capture, dedicated Fabric databases and
  workers, honest browser evidence, scoped investigation UI and shared filters.
  - [Investigation UI repair](./logging-workspace-polish.md): compact native filters,
    grouped evidence, real live connection state and browser qualification.
  - [Logging foundation review](./logging-foundation-review.md): working private
    Fabric storage, validation and batching milestone with real-actor tests;
    separates source groundwork from the remaining managed/client/UI guarantees.
  - [Strict logging qualification](./logging-compliance-qualification.md): the
    separate main-based completion branch, mandatory release gates, measured
    results and PracticeIQ handoff boundary; unfinished blogging is excluded.
- [Automation and Torrent enqueue review](./automation-torrent-enqueue-review.md):
  commit-acknowledged handoff for long AI work, unchanged eager compatibility,
  source/request authority fences and real managed/package regression evidence.
- [Email Inbox plan](./email-inbox-plan.md): approved double-sidebar email
  workspace with visible folders, optional mailbox switching, safe HTML,
  composition/drafts, scoped service integration and live updates. The
  [current manuals](../frontend/email/index.md) distinguish the implemented
  working-source baseline from the remaining product and qualification work.
  - [HTML email rendering](./email-html-rendering-plan.md): researched library
    recommendation, email-viewer/webmail comparisons, HTML/CSS/resource policy,
    isolated browser rendering and sizing/scroll/privacy qualification gates.
- [Declarative configuration evolution](./declarative-configuration-plan.md):
  domain-organized configuration, detailed setting contracts, optional
  database-backed settings, organization/user delegation and safe post-bootstrap
  reconciliation with shared Doctor/startup compatibility checks.
- [Modal system redesign](./modal-system-redesign-plan.md): source-backed,
  dependency-ordered plan for standardized modal layouts, dense lists, owned
  overlays, acknowledged forms, reactive-record awareness, Torrent progress,
  Doctor migration assistance and package/documentation qualification.
- [Modal system independent review](./modal-system-review.md): findings,
  corrected ownership/acknowledgment defects, actual synthetic/archive evidence
  and remaining release qualification; not a shipped release assertion.
- [Ingestion and vector search visualization](./vector-visualization-plan.md):
  composable organisms, Zero-native operations, external-engine/story adapters,
  real map/progress data, hybrid retrieval, optional reranking and chat/agent binding.
- [Design token and default theme evolution](./design-token-theme-evolution-plan.md):
  visual direction from the complete ingestion/search interfaces, including stage
  controls, query readouts, dividers and ranked rows; component-first implementation
  followed by the wider Arc-led default-theme redesign. Includes required magnetic
  coverage, compact dashboard content, default Morph Select presentation and shared
  Arc UI ScrollArea treatment with viewport/semantic compatibility gates.
- [Arc design language and effects](./arc-design-language-audit.md): pinned public
  source and published-site analysis for global surfaces, type, density, selection
  paint and reusable interactions; distinguishes proposed standard product effects
  from optional expressive/public treatments and preserves approved Zero behavior.
  The [broader token inventory](./arc-design-token-inventory.json) indexes 109
  component directories, 18 block directories, foundation declarations, motion
  presets and scoped website CSS separately from the existing chart inventories.
- [Typography system plan](./typography-system-plan.md): Arc's standard type scale,
  shared text recipes, compact/analytical exceptions, preservation baselines,
  application-owned fonts and staged consumer/accessibility qualification.
- [Frontend component organization](./frontend-component-organization-plan.md):
  family-owned source structure, current catch-all/flat-folder inventory, stable
  public facades and graph-wide copy dependencies. Two qualified passes cover
  Card/Select, date/time, Popover/shared mechanisms, curated exports and chart
  manuals; the roadmap records smaller next slices and separate theme-retirement gates.
- [Arc interaction follow-up](./arc-interaction-follow-up-plan.md): exact requirement
  register and dependency order for the new user-selected controls. Floating
  Button Group now has a working-source implementation; the other additions
  retain their explicit staged contracts.
  - [Scroll treatment across surfaces](./arc-scroll-surface-plan.md): actual
    viewport coverage, partial-content edge fades and both axes. The new managed
    modal body/panel/navigation adapter and next DatePicker/ContextMenu wrappers
    keep the original engines/native options; the plan separates each bounded
    qualification from the remaining surface gaps.
  - [Managed drawers and BottomSheet](./drawer-bottom-sheet-system-plan.md): shared
    modality ownership, detents/gestures, standard chrome, custom composition,
    guards/results and mixed-stack verification.
  - [NumberField and RollingNumber](./number-field-rolling-number-plan.md): numeric
    field/table helper contracts and reusable changed-digit presentation, preserving
    nullable drafts, validation and acknowledged mutations.
  - [Input modernization](./arc-input-modernization-plan.md): TagInput, complete
    PhoneInput/US+1/optional country and flag UI, users/presence-aware MentionInput
    and revision-aware InlineEdit presentation with migration/qualification gates.
  - [Floating Button Group](./floating-button-group-plan.md): implemented additive
    action tray, magnetic material, stationary controls, reserved labels,
    row/column keyboard behavior and existing Tooltip/overlay integration. The
    [token supplement](./floating-button-group-token-inventory.json) reconciles
    every captured reference without changing the dated broad inventory. The
    [full manual](../frontend/components/controls/floating-button-group.md)
    covers the current API and command boundaries.
- [Zero charts](./charts-system-plan.md): reference-led Sankey and Race Bar composition,
  Arc and handmade analytical coverage, typed ZeroChart dispatch, existing-query
  integration, chart token notes and incremental aggregate-service design
  alongside the compatible Recharts implementation.

## Working Status

[Tooltip Motion Kit implementation](./tooltip-system-plan.md) records the
existing-primitive integration sequence, motion defaults and qualification gates.

The whole-platform audit is in progress. Its indexes distinguish existing
evidence from planned inventories and guides; none of those plans should be
read as a completed audit or qualification result.

Inventories link to final feature guides once available. Do not maintain a
second detailed contract here or turn an implementation defect into a published
limitation. Follow the
[audit procedure](../documentation-process.md#audit-every-system-before-feature-rewriting).
