# Zero Framework

Zero is a Bun/Elysia full-stack app framework for building data-heavy web apps
quickly from one integrated platform. It ships backend services, frontend
components, routing, Guardian auth, storage, sync, Torrent workflows,
notifications, AI, vector
storage, browser-grade PDF rendering, migrations, observability, and app-ready
hooks so new apps do not start by rebuilding the same foundation.

Zero's [animated icon catalog](./docs-next/frontend/design-system/icons.md)
includes Lucide and Hugeicons. Import named icons from `@zero/framework/icons`
or use `ZeroIcon` for names stored in configuration.

Zero's opt-in managed-drive control plane is **Storage Studio**. It extends the
existing Storage engine with Guardian-scoped application, organization, and
personal drive ownership; stable keys; lifecycle and quotas; durable jobs;
typed browser/server surfaces; and an adaptive control plane. It is independent
of Fabric and keeps control metadata in the system database while adapters own
bytes. See [Storage Studio](./docs/storage-studio.md).

Zero's integrated identity, session, tenancy, and authorization subsystem is
called **Guardian**. This is a documentation/product name; its established
`auth.*` configuration, `/auth/*` routes, and `@zero/framework/auth` API remain
unchanged.

Guardian includes optional [Google and GitHub sign-in](./docs-next/backend/guardian/social-login.md)
for the web and hosted desktop and mobile sign-in. Storage supports
[local disk, R2 and S3](./docs-next/backend/storage/cloud-drives.md) by drive
and [Cloudflare or CloudFront delivery](./docs-next/backend/storage/cloud-delivery.md).
Use `bunx --bun zero plugins --list` in an updated app to see the setup commands.

Email supports first-class [SMTP delivery](./docs-next/backend/email/smtp.md)
alongside Resend, plus optional [IMAP mailboxes](./docs-next/backend/email/mailbox.md)
with MIME/attachments, drafts, flags and live IDLE updates. Configure them
through `email` or the shared `emailFromEnv()` helper; Guardian uses the same
sender without a separate integration. Receiving is server-only and opt-in,
not automatic public access to mailbox contents.

Zero's durable, versioned workflow and orchestration system is called
**Torrent**. Torrent is also a documentation/product name: the established
`workflows` configuration, `/workflows/*` routes,
`@zero/framework/workflows`, `zero.workflows`, `useWorkflow*` hooks,
`Workflow*` TypeScript contracts, `workflow_*` tables, `WORKFLOW_*` errors,
and `workflows.*` observability codes remain unchanged.

For scheduled background work, use released [Scheduler](./docs-next/backend/scheduler/index.md),
optional durable [Jobs](./docs-next/backend/scheduler/durable-jobs.md) and
[worker pools](./docs-next/backend/workers/index.md), with Torrent retaining
workflow execution/recovery. These are distinct from the appointment Calendar
system: its experimental UI is released, but its backend/full-product
integration is still on a feature branch. Check
[Calendar availability and adoption](./docs-next/backend/calendar/configuration.md#availability-in-normal-projects)
before adding it to a new app; `zero-new` uses qualified main, not that branch.

**ReactiveDB Fabric** is Zero's supported multi-database runtime. It extends
the pinned shared application database with bounded actor-owned application
databases while Zero/Guardian/Torrent authority stays in the always-separate
system database.
Its tenant mode derives a pseudonymous database binding from trusted
authorization scope, so tenant identity selects the database rather than a
caller-provided path or a redundant `tenant_id` predicate. The deterministic,
unkeyed binding reference is operational correlation metadata—not a secret or
authorization token—and a low-entropy source ID can be guess-correlated.
File/WAL placement supports independent writer processes across files and
optional same-file reader actors; bounded hot placement and synchronous hybrid
selection are also implemented. Resource CRUD, lazy data queries, and
multiplexed realtime Sync
use the selected database while preserving server-side policy and commit-time
authority checks. See the
[ReactiveDB Fabric architecture](./docs/framework/multi-database-architecture.md)
for its exact supported contract and deliberate exclusions, and see
[System and Application Database Planes](./docs/framework/system-database.md)
for the ownership boundary.
That boundary is a breaking upgrade for legacy combined databases: startup
fails closed until the operator completes a backed-up, offline, app-specific
split. Zero does not silently move authority data or currently ship a generic
splitter; new separated-plane apps are unaffected.

Zero 2.0's supported boundary: Guardian implements all four auth
profiles—`single/simple`, `single/advanced`, `multi/simple`, and
`multi/advanced`—through one app-local authorization system. Multi-tenant
sessions, registered resources, Sync, scoped built-in services, tenant
administration, invitations/join requests, browser authorization state, and
packaged controls are present, including opt-in verified-company-domain
request onboarding and the bounded authorization/control-plane audit.
Optional user-bound API keys reuse that same live scope and RBAC system, with
explicit per-route credential admission, session-only lifecycle controls, and
standalone SDK/UI surfaces.
Multi-mode bootstrap now creates a protected Administration Organization, and
the browser SDK, hooks, and packaged controls cover its people plus the
capability-gated customer-organization directory and lifecycle. Upstream
enterprise SSO, break-glass, tenant-custom roles, broader populated-app
discovery/migration tooling beyond the exact documented pre-024 administration
reconciliation, and domain
autojoin/aliases/direct transfer remain explicitly deferred. Registered
resources now declare explicit server-owned client exposure and optional
field-level read/write/filter/sort allow-lists. File-mode runtimes sharing a
relevant SQLite plane relay that plane's durable changes; runtimes sharing
`systemDb` also relay authorization invalidations across their active sockets.
Hot/ephemeral or independently coordinated database files still need an
external coordination layer. Multi-mode
startup verifies their actual SQLite primary key and tenant discriminator,
requires a non-partial tenant-leading index, rejects tenant-owned business
uniqueness that omits the tenant, and requires tenant-to-tenant foreign keys to
carry the tenant pair in the same composite constraint.
Default `createApp()` installs the
framework-table and managed-topic policies, while direct `createSyncPlugin()`
composition still requires explicit auth and policy. See
[Releasing Zero](./docs/releasing.md) for the exact supported-versus-preview
boundary and the
[auth implementation checklist](./docs/auth/multi-tenant-auth-implementation-checklist.md)
for the evidence behind Guardian's shipped profiles.
The exact Administration Organization contract is documented in
[Platform Administration Organization](./docs/auth/platform-administration.md).

## Native client SDKs

Use [native SDK setup](docs-next/cli/tooling/dispatch.md#native-sdks) for independent, revision-pinned SwiftPM, Rust and Kotlin Android clients. Run `zero-sdk list` with the workstation tools from this checkout.

## Create A Local App

For a collaborator setting up a Mac from the private `CollabMDorg/zero` clone,
use the [Mac CLI setup kit](./cli-tools/README.md). It includes a portable
installer for the five commands and [Codex setup instructions](./cli-tools/CODEX_SETUP.md)
that record the recipient's checkout and installation paths.

Install the local tools once, then generate a package-mode app from the saved
committed-`main` package:

```sh
bun run install:local-tools
zero-new ../my-zero-app
cd ../my-zero-app
bun run dev
```

`zero-new` installs `@zero/framework` from a saved `.tgz` package. Both the
framework and starter template come from that package, never the active
checkout. Each app records the source commit and checksum in `zero-release.json`.

`zero-release --status` shows the active package. `zero-release` refreshes it
from local `main` using Git's committed tree, even while a feature branch or
uncommitted changes are present. The installer adds repository-local
`post-commit` and `post-merge` hooks that refresh it only on `main`. Existing
custom hooks are preserved; if installation reports one, refresh explicitly.
Failed publication retains the previous package. Commands refuse a missing or
corrupt saved archive instead of falling back to the checkout.

For intentional framework development against the working checkout, use:

```sh
bun run create-zero -- ../my-zero-app --local --install
cd ../my-zero-app
bun run dev
```

Without `--install`, run `bun install` yourself before `bun run dev`.

The explicit `create-zero --local` development path packs the working tree,
including eligible uncommitted files. The installed `zero-new` command instead
copies the saved release into the app's ignored `.zero/framework/` cache. Both
use normal package dependency installation and avoid duplicate frontend runtimes.

## Update An Existing App

Stop the app/dev server, then update a checkout-local app without regenerating
it:

```sh
bun run install:local-tools       # install saved-package tools and main hooks
cd ../my-zero-app
zero-update                       # installs the saved committed-main package
zero-update --dry-run             # inspect the plan only
```

For an app using a published Zero package, use the framework CLI:

```sh
bun run zero update --project .           # update within the configured package source
bun run zero update --project . --latest  # intentionally select the latest release
```

If the installed Zero version predates the update command, bootstrap it with
`bunx --package @zero/framework@latest zero update --project .`. The project
must already have exactly one `bun.lock` or `bun.lockb`, even for `--dry-run`.
Commit that lockfile for checkout-local apps so a fresh clone can be restored
without first resolving its ignored local archive.

The updater owns only the `@zero/framework` dependency, its local archive when
present, and package-manager install state. For `zero-update`, the ignored
`.zero/framework/zero-framework.tgz` cache is copied from the saved stable
package; the development checkout is never packed. An explicit
`zero update --local /path/to/checkout` remains available for framework testing.
With Zero 2.0 on `main`, legacy combined-database apps that are staying on
the maintained 1.3 line must use that explicit local path from the exact
`v1.3.3` tag or `release/1.3` checkout; the `zero-update` stable wrapper follows
`main` and therefore selects 2.0. See
[Maintained 1.3 compatibility line](./docs/releasing.md#maintained-13-compatibility-line).
After a clean clone, `.zero/`, `.zero/framework/`, and the archive may
all be absent; a mutating local update safely creates that managed cache before
installing Zero. `--dry-run` reports the pending bootstrap without creating
anything. Existing symlinks or non-directory/non-file entries at those managed
paths are rejected. The updater does not regenerate or overwrite app-owned
source, configuration, environment files, databases, or storage in its default
mode. By default it runs no app-defined scripts. `--check` executes the
project's existing typecheck and Doctor scripts; review them first because
their side effects are outside updater rollback. Zero itself never selects a
migration command. Run `bun run migrate:plan` separately and intentionally
against the correct database or a safe copy before applying any database
change.

Archive-based workspace apps can keep a matching root
`overrides['@zero/framework']` entry and their workspace Zero peer declarations.
Zero 2.2.1 stages the dependency and matching override together, preserves
workspace manifests and unrelated pins, and restores the original root manifest
bytes. No temporary removal of the override or peers is needed for that update.

Never use `create-zero --force` or `zero-new --force` as an updater. Those are
scaffolding commands and may replace a non-empty target project.

For a published package later, the same shape becomes:

```sh
bunx -p @zero/framework create-zero my-zero-app
cd my-zero-app
bun install
bun run dev
```

## App Shape

Generated apps keep application code outside the framework source tree:

```txt
app/                 # file-router pages, layouts, and app server entry
components/          # app-owned UI components and overrides
hooks/               # app-owned React hooks
lib/                 # app-owned helpers
server/              # app-owned routes, endpoints, middleware, plugins, resources
db/schema.ts         # shared data model definitions
zero.config.ts       # platform systems and runtime settings
.zero/generated/     # generated build glue, ignored by git
```

Zero runtime code stays in `node_modules/@zero/framework`. Use package imports
instead of reaching into this repository:

```ts
import { createApp, defineZeroConfig } from '@zero/framework/server';
import { AppProvider } from '@zero/framework/react/app-provider';
import { useCollection } from '@zero/framework/react/hooks';
import { Button } from '@zero/framework/components/ui/button';
```

Installed desktop/mobile clients can use the implemented TypeScript
`@zero/framework/native` core to authenticate against the same Zero users and
server-side route/resource/Sync policy through system-browser OIDC + PKCE. A
client ID is public; installed apps never ship a Zero API secret or signing
key. Choose the integration before building a host bridge: the separate
Rust/Tauri repository is a functional private `0.0.0` preview with a
Rust-owned OIDC/PKCE engine and deny-by-default Tauri boundary, while the
separate `@zero/chrome-auth` repository is a functional private Manifest V3
preview. Neither is a released registry package or bundled into generated
apps. Start with the
[App Authentication SDK Guide](./docs/auth/app-auth-sdk-guide.md).

## Docs Map

- [Start Here](./docs-next/start-here.md): primary platform and coding-agent entrance.
- [Adaptive account settings](./docs-next/frontend/guardian/profile-settings.md):
  reusable own-profile/security/contact/availability UI, private avatar cropping,
  optional required completion and [server policy](./docs-next/backend/guardian/configuration.md).
  Check each guide's source/release status before enabling it in an installed app.
- [Documentation index](./docs-next/index.md): organized backend, frontend, CLI,
  agent and task guides, with per-feature version/evidence metadata.
- [Compatibility entrance](./docs/start-here.md): older links and deep references.
- [Framework Docs](./docs/framework/README.md): package-mode app conventions,
  route loading, middleware, resources, and create-app behavior.
- [Framework Developer Surface](./docs/framework-developer-surface.md):
  canonical imports and app-owned extension examples.
- [Optional Plugins](./docs/plugins/index.md): explicitly installed features,
  with compatibility references for separately installed packages.
- [Markdown documentation](./docs-next/plugins/docs/index.md): the optional
  `@zero/plugin-docs` public reader, publication boundaries and
  [passage-aware search](./docs-next/plugins/docs/search.md). Read its local-archive
  installation guidance; registry publication is not assumed.
- [CodeBlock](./docs-next/frontend/components/public-pages/code-block.md): the shared
  code-example family, composable tools, server preparation and syntax highlights;
  the [compatibility reference](./docs/frontend/code-block.md) remains available.
- [ReactiveDB Fabric](./docs/framework/multi-database-architecture.md):
  supported multi-database topology, actor isolation, file/WAL and bounded
  hot placement, tenant routing, realtime behavior, capacity, durability, and
  operational boundaries.
- [Data Studio](./docs/data-studio.md): optional organization-owned logical
  tables over fixed Fabric schemas, Guardian permissions, the browser SDK,
  smooth inline editing, and headless function/workflow access.
- [Storage Studio](./docs/storage-studio.md): opt-in managed-drive ownership,
  Guardian permissions, configuration, lifecycle, quotas, jobs, browser and
  scoped-server APIs, adaptive UI, routes, and upgrade behavior.
- [Drive placement](./docs-next/backend/storage/cloud-drives.md) covers local
  disk, Cloudflare R2 and Amazon S3. Add [Cloudflare or CloudFront delivery](./docs-next/backend/storage/cloud-delivery.md)
  independently.
- [Storage Studio And Vector Studio Roadmap](./docs/control-plane-roadmap.md):
  shipped Storage Studio context plus future Vector Studio direction.
- [Auth System](./docs/auth/README.md): canonical auth index for installation
  bootstrap, all four tenancy/authorization profiles, declarative permissions,
  administration, onboarding, user API keys, browser state, audit, and
  installed-app auth.
- [Guardian User API Keys](./docs/auth/api-keys.md): opt-in configuration,
  live scope/RBAC authority, route admission, management APIs, browser SDK,
  hooks, standalone controls, and one-time-secret operations.
- [App Authentication SDK Guide](./docs/auth/app-auth-sdk-guide.md): choose the
  web, TypeScript native, Rust/Tauri, or Chrome surface and follow the installed
  app onboarding/release checklist.
- [Desktop, Mobile, and Chrome Extension Auth](./docs/auth/native-app-auth.md):
  public-client registration, provider endpoints, system-browser account flows,
  secure storage, Sync, revocation, packaged desktop/mobile host bridges, and
  the Chrome MV3 security profile.
- [Zero Auth Philosophy](./docs/auth/zero-auth-philosophy.md): stable direction
  for additive single/multi-tenancy and simple/advanced authorization. The
  linked implementation checklist distinguishes current behavior from planned
  capabilities.
- [PDF Rendering](./docs/pdf.md): secure Chromium HTML/CSS rendering, storage
  composition, runtime setup, limits, and adapter contracts.
- [Torrent: Durable Workflows](./docs/workflows.md): code DSL, canonical graph IR,
  immutable code/database versions, trusted activities, memory, interactions,
  recovery, and safe real-time React visualization data.
- [AI](./docs/ai.md): server-side service methods, aliases, conversations,
  tools, Torrent integration, vector composition, status, and security bounds.
- [AI Generation And Streaming](./docs/ai-generation.md): SDK 7 instructions,
  reasoning, typed output, timeouts, retries, contexts, approvals, lifecycle,
  errors, and compatibility guidance.
- [AI Embeddings And Reranking](./docs/ai-embeddings-reranking.md): bounded
  single/batch embeddings, reranking, integrity checks, aliases, and vector
  composition.
- [AI Hosted Files And Video](./docs/ai-files-video.md): bounded provider-hosted
  file lifecycle, reusable provider references, preview video generation, and
  model-pinned durable operation envelopes.
- [AI Agents](./docs/ai-agents.md): immutable versioned definitions, typed
  context, bounded ephemeral execution, signed approvals, and Torrent boundary.
- [Durable AI Agents With Torrent](./docs/ai-durable-agents.md): private
  persisted agent state, durable approvals, recovery, live authority, and
  idempotent tool-effect guidance.
- [AI Providers](./docs/ai-providers.md): canonical provider catalog,
  credential modes and precedence, capabilities, endpoints, aliases, and
  readiness behavior.
- [Observability](./docs/observability.md): stable event/error sink contracts,
  redaction rules, ownership, and operational event coverage.
- [Component Inventory](./docs/frontend/component-inventory.md): reusable UI,
  app shells, data organisms, frontend sections, and use-first rules.
- [Streaming Text](./docs/frontend/streaming-text.md): accessible AI/agent text
  from live string streams, caller-owned progressive output, or demos.
- [Secret Field](./docs/frontend/secret-field.md): tokenized display-only
  masking, reveal policy, and full-value copy for authorized browser-held
  secrets and Guardian's one-time API-key reveal.
- [Frontend Router](./docs/frontend/router.md): layouts, route groups, auth
  boundaries, sitemap, and file-router behavior.
- The [messaging workspace guide](./docs-next/frontend/messaging/workspace.md)
  covers setup, private avatars, timeline search, voice notes, groups and
  optional call controls. Existing chat apps should follow the
  [2.15 rollout checklist](./docs-next/frontend/messaging/workspace.md#upgrading-an-existing-chat-app).
  See the
  [messaging roadmap](./pilot/roadmap.md), [work status](./pilot/status.md)
  and [changelog](./CHANGELOG.md) for plans, verification and release status.
- [Zero Product Roadmap](./docs/platform-roadmap.md): living, unordered product
  direction and candidate work; unchecked items are not current APIs or release
  promises.
- [Releasing Zero](./docs/releasing.md): versioning and verification checklist.
- [llms.txt](./llms.txt): comprehensive agent-facing framework documentation
  with the main usage guide and full docs catalog.

## Useful Commands

```sh
bun run dev                 # watch the Zero CLI entry point
bun run create-zero -- app  # scaffold a generated app
bun run typecheck
bun run test
bun run test:package
bun run build
bun audit                    # fail the release review on known dependency advisories
bun run doctor -- --config ./zero.config.ts
bun run pdf:install
bun run pdf:status
bun run zero update --project . --dry-run
zero-update --dry-run
zero-doctor --config ./zero.config.ts
```

`doctor` checks both platform configuration and app source usage. It warns when
app code bypasses Zero components/services, imports framework internals, uses
raw frontend controls where Zero primitives fit, logs through `console` in
backend app code, or grows source files past the responsibility threshold.

## Current Package State

Zero is Bun-first and exports TypeScript source through the package export
map. Zero 2.21.0 pins Bun 1.5.0 for development and new scaffolds. Existing
apps, CI and Docker can continue using Bun 1.4.4 or newer.
Bun 1.3.14 has a native crash when clients cancel asynchronous HTTP streams;
the [upstream repair](https://github.com/oven-sh/bun/pull/32120) is included in
the new minimum. Qualification also found a child-response/file-writer stall
on 1.4.0; 1.4.4 completes the same isolated probe. Managed startup, build,
install/update and runtime Doctor
checks reject unsupported runtimes before application state is opened or
changed. Compiled executables embed Bun and must be rebuilt after upgrading it.
That is intentional for package-mode development. Public npm publication also
requires the maintainers to select the repository license and complete the
broader supported deployment matrix described in
[Releasing Zero](./docs/releasing.md). The older
[stabilization plan](./docs/stabilization-plan.md) is retained as historical
context, not as the release gate.
