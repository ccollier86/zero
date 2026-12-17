---
id: zero.frontend.app-shell.configuration
type: reference
audience: [developer, agent]
owner: frontend-app-shell
status: draft
visibility: internal
system: frontend-components
feature: app-shell-configuration
maturity: supported
applies_to: ["2.6.0 working source; next application theme default; publication qualification pending"]
modes: [browser, SSR, Guardian single, Guardian multi]
reviewed_against:
  package: "@zero/framework"
  version: "2.6.0"
  commit: "335b27372b0b8ef57a1e92cf93cec378923fe50b"
  snapshot: dirty
  date: "2026-10-10"
  evidence_level: source-observed
---

# AppShell Configuration

[AppShell index](./index.md) · [Documentation index](../../index.md)

All settings are React props/descriptors evaluated at render time, not environment
variables, backend initialization settings or automatically discovered Doctor
configuration. Public types are exported by
`@zero/framework/components/app-shell`, the root and React barrels.

| Outer prop | Contract/default |
| --- | --- |
| children | Required ReactNode; application content. |
| preset | AppShellPreset; dashboard default; [preset differences](./presets.md). |
| themeFoundation | next or legacy; next default. Marks the existing application frame, not document/public roots. |
| brand | AppShellBrand: name required; subtitle/icon/logo/href optional. |
| nav / secondaryNav | AppShellNavGroup arrays; empty generated navigation by default. |
| workspaces | AppShellWorkspaceConfig; omitted shows brand instead. |
| user / userMenu | AppShellUser or null; optional AppShellMenuItem overrides. |
| breadcrumbs / actions | Breadcrumb array/false and ReactNode header shortcuts. |
| header | AppShellHeaderConfig or false; object overrides header shortcuts. |
| sidebar | ReactNode or false; [preset-dependent interpretation](./presets.md). |
| footer | ReactNode before generated account menu. |
| currentPath | Caller-owned pathname for active navigation appearance. |
| className / contentClassName | Outer frame/content classes merged with defaults. |
| contentMode | workspace or document. Dashboard/auth-dashboard/custom/simple-sidebar default workspace; topbar/minimal default document. |
| defaultSidebarOpen | Initial uncontrolled SidebarProvider open state. |
| sidebarOpen / onSidebarOpenChange | Controlled sidebar open/request pair. |

The full nested public declarations are AppShellIcon, AppShellBrand,
AppShellBreadcrumb, AppShellWorkspace, AppShellWorkspaceConfig, AppShellMenuItem,
AppShellNavItem, AppShellNavGroup, AppShellUser, AppShellHeaderConfig and
AppShellThemeToggleConfig. Exact field tables and precedence live in
[navigation](./navigation.md), [workspace selection](./workspaces.md) and
[header/account](./header-and-account.md), rather than duplicated schema copies.

Direct AppShellSidebarProps exposes brand, nav, secondaryNav, workspaces, user,
userMenu, footer, currentPath and customSidebar. It requires SidebarProvider.
A truthy customSidebar replaces its generated internal content. Direct
AppShellBreadcrumbsProps exposes items/className. Direct AppShellHeaderProps
omits hide and otherwise follows the header configuration.

## Application Theme And Rollback

AppShell activates the [next foundation](../design-system/foundation-next.md)
on its existing outer element with compact density. Omitted mode follows the
existing ThemeProvider's `.dark` class and saved/system preference. There is no
additional wrapper, animation controller or auth authority.

For top-level rollback, set `themeFoundation="legacy"` and select legacy managed
styles or import `@zero/framework/styles-legacy.css`. This preserves the original
token files. It does not isolate a legacy shell nested inside a deliberately
next-themed ancestor; inherited custom properties still apply there.

## Workspace Height And Document Flow

`workspace` uses a bounded frame with a zero-minimum flex/grid content
chain. The header and sidebar stay outside the scrolling content panes.
Preserve `min-h-0 min-w-0 flex-1` in any
extra page wrappers and let the chosen data-control component own its scroll
regions. See [MasterDetailPage](../data-controls/master-detail.md) and
[ListDetailLayout](../components/primitives/list-detail.md) for complete examples.

Starting in 2.15.0, narrow screens and devices with a coarse pointer
use the dynamic viewport height (`100dvh`) for the default workspace,
with the small viewport height as fallback. The shell and portaled mobile
sidebar each respect safe areas. Keep this padding in one place when
removing local mobile workarounds. On wide landscape phones the fixed
sidebar clears the side cutout as well. The header can wrap its actions,
and the sidebar toggle and expanded menu rows have at least 44 CSS pixel
touch targets. Since 2.15.2 these controls respect larger theme targets
and header buttons keep their control line height.
A short document in a minimal or simple-sidebar layout counts
safe-area padding inside its first screen so it can fit without scrolling.
Keep browser zoom available. The [shared sign-in controls](../guardian/auth-primitives.md)
also account for short screens and larger text.

The [browser regression](../../../src/components/app-shell/app-shell-mobile.browser.test.ts)
signs in through Guardian with synthetic data, scrolls a long workspace,
opens the mobile sidebar after rotation and checks the last navigation item.
The source check covered Chromium, Firefox and WebKit at widths from 320
to 1280 CSS pixels. Chromium also simulated top, bottom and landscape side
insets, including a wide 844-pixel phone using the fixed sidebar. On
physical phones, repeat the sign-in with the keyboard visible,
collapse and expand the browser toolbar, and open the sidebar without
dragging the page. Check both orientations with larger text enabled.

document preserves natural page scrolling for landing pages, long articles and
traditional vertically growing content. topbar and minimal retain that default;
other presets choose workspace. Select contentMode explicitly when changing a
dashboard to a document page or a minimal/topbar frame to a data workspace.
This working-source API is additive, but the dashboard default now establishes a
bounded workspace: a long document in that preset should opt into document mode.
Styles that replace the fixed frame or zero-minimum content chain also replace
that layout guarantee.

## Lifecycle And Authority

Callbacks are UI commands, not awaited server transaction contracts. The shell
neither loads lists nor invents pending/error state; its data source supplies
those signals. Replacing props updates presentation, but uncontrolled sidebar and
nested expansion defaults are initial values. Controlled values remain owned by
the parent. Do not infer application or cross-tenant access from these descriptors.

## Related Guides And Next Steps

- [Workspaces](./workspaces.md) gives the pending/committed-selection contract.
- [Presets](./presets.md) identifies provider/layout differences.
- [Guardian](../../backend/guardian/index.md) supplies real authorization rules.
