---
id: zero.frontend.app-shell.header-and-account
type: reference
audience: [developer, agent]
owner: frontend-app-shell
status: draft
visibility: internal
system: frontend-components
feature: app-shell-header-account
maturity: supported
applies_to: ["2.15.2 working source with Guardian status controls; package qualification pending"]
modes: [browser, SSR, Guardian single, Guardian multi]
reviewed_against:
  package: "@zero/framework"
  version: "2.15.2"
  commit: "3481e78cd9dfa035ab4b8129addbaff122c041bf"
  snapshot: dirty
  date: "2026-12-18"
  evidence_level: source-observed
---

# Header, Breadcrumbs And Account Menu

[AppShell index](./index.md) · [Documentation index](../../index.md)

The outer shell accepts breadcrumbs and actions as shortcuts. A header object
spreads after those values, so header.breadcrumbs/header.actions take precedence.
header=false hides the outer header; hide belongs to the outer configuration,
not the direct AppShellHeaderProps contract.

AppShellHeader supports showSidebarTrigger (true by default), breadcrumbs, title,
subtitle, leading, content, actions, themeToggle, trailing and className. Set
showSidebarTrigger=false when rendering it outside SidebarProvider. topbar and
simple-sidebar already suppress the sidebar trigger. Starting in 2.15.0,
setting `sidebar={false}` also hides the generated toggle in dashboard,
auth-dashboard and custom layouts. leading appears before the
primary content; actions, theme control and trailing occupy the right region.

content takes precedence over breadcrumbs/title/subtitle when not nullish.
Otherwise a truthy breadcrumbs value selects the breadcrumb component; otherwise
title/subtitle render. An empty breadcrumbs array is truthy but the breadcrumb
component renders nothing, so omit it or use false when a title should appear.

```tsx
import { AppShell } from '@zero/framework/components/app-shell';

export function AccountFrame({ children }: { children: React.ReactNode }) {
  return (
    <AppShell
      breadcrumbs={[{ label: 'Workspace', href: '/app' }, { label: 'Settings' }]}
      header={{ themeToggle: true }}
      user={{ name: 'Example Operator', accountHref: '/app/account' }}
    >
      {children}
    </AppShell>
  );
}
```

This fragment needs the normal theme provider; a theme button cannot configure
server authentication. themeToggle true uses ghost/default-size, light/dark and
ltr defaults. An object merges those defaults with AppShellThemeToggleConfig
(ThemeTogglerButtonProps without children). Omitted/false means no theme control.
See [themes](../design-system/index.md) for provider and transition behavior.

## Breadcrumb And User Descriptors

AppShellBreadcrumbs accepts items (array or false) and className. Each breadcrumb
requires label, optionally href/icon. Empty/false returns nothing. The last or
unlinked item is a page label; preceding linked items are ordinary anchors.
Ancestors/separators are visually hidden below the md breakpoint.

AppShellUser requires name, optionally userId, email, avatar, fallback, accountHref,
notificationsHref and onLogout. Avatar fallback uses caller fallback or initials.
Omitted/null user means no account menu; it does not sign the client out.

The generated footer account button has a collapsed-desktop tooltip and
accessible label derived from `user.name`. Likewise, when the sidebar displays
the brand instead of a workspace switcher, its hint is derived from `brand.name`.
Both use the same [viewport-aware public tooltip](../components/overlays/tooltip.md)
as navigation items. Pointer hover shows the hint; keyboard focus alone does
not. Clicking the control/opening its dropdown suppresses the hint until the
pointer leaves and hovers again, and expanding the sidebar dismisses it. The
actual button and its ref remain
stable across the collapsed/expanded transition.

Without userMenu, accountHref creates Account, notificationsHref creates
Notifications, and onLogout creates Log out. No configured actions produces a
disabled Settings item. Supplying userMenu replaces that generated action list,
including an explicit empty array. onLogout is a caller-owned command; call the
[official authentication client](../guardian/index.md), not an invented local
session reset. footer renders before the user menu in the generated sidebar.

## Guardian status in the footer

The generated sidebar observes [Guardian presence](../../backend/guardian/presence.md)
when the app enables it. Use the signed-in account for `user`. Pass its Guardian
`userId` when available so the shell can hide status controls if the displayed
identity and the current session differ.

```tsx
<AppShell
  user={{ userId: account.userId, name: account.username, accountHref: '/app/account' }}
>
  {children}
</AppShell>
```

Both round avatars use the same fresh, scoped observation. The ring and the
visible status label disappear when the observation expires or the feed loses
its connection. A saved preference alone cannot turn the ring green. A
read-only session can see a fresh status without an edit action. Standalone
shells and apps with presence disabled keep their ordinary account actions.
The menu shares the SDK's existing tracker and creates no activity lease.

Open **Status** to see the current manual selection. On desktop the choices
open beside the account menu. On mobile they replace the actions inside the
same panel. **Back** or Escape returns to the account actions. A custom
`userMenu` still replaces the generated actions, independently of Status.

The choices come from Guardian's selectable catalog. Automatic Idle and
Offline never become choices. A change uses the last confirmed revision and
remains in effect until changed. Selecting Available resumes automatic
activity tracking. The menu reloads time-limited preferences at expiry.
If a change cannot be confirmed, **Reload status** retrieves the server value
before another change. Closing the picker or replacing the session cancels
pending requests. Reopening reads the current server value.

## Related Guides And Next Steps

- [Navigation and menus](./navigation.md) defines the shared menu union.
- [Configuration](./configuration.md) locates every public type/prop.
- [Notifications](../notifications/index.md) provides the actual inbox components.
