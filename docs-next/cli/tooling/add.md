---
id: zero.cli.tooling.add
type: how-to
audience: [developer, agent, operator]
owner: cli-tooling
status: verified
visibility: internal
system: cli-tooling
feature: add
maturity: supported
applies_to: ["2.6.0"]
modes: ["Bun package-mode applications", "trusted local development"]
reviewed_against:
  package: "@zero/framework"
  version: "2.6.0"
  commit: "c5656b306051b04ec6adc641b7057a0672fd7a3e"
  snapshot: clean
  date: "2026-10-07"
  evidence_level: source-observed
---

# Copy Components And Hooks With zero add

[Tooling index](./index.md) · [Documentation index](../../index.md)

Prefer package imports for maintained components. Use `zero add` when the app
needs to own and customize selected component/hook/modal source.

```sh
# Planning only, from the intended application directory:
bunx --bun zero add components/data-table hooks --dry-run
# After reviewing the plan:
bunx --bun zero add components/data-table hooks
```

`--target <dir>` changes the default current-directory target.
`--list` prints the static addable registry and dynamic primitive pattern.
No items without list/help prints usage and exits one. Unknown options fail.

In Zero 2.20.0, `zero add components/auth` uses browser helpers from
`@zero/framework/react/auth-ui` and public Zero icons. Configure provider
credentials only on the server through [Guardian](../../backend/guardian/social-login.md).
Use [zero plugins](./dispatch.md#bundled-providers) for provider setup.

## Animated icon dependencies

In the icon refresh, copied controls use the installed `@zero/framework/icons`
for shared animation state, named exports and dynamic lookup. Directly referenced
glyph modules can still be copied locally. A control using `ZeroIcon` no longer
copies hundreds of unrelated glyph files.

When upgrading older source copies, compare `components/animate-ui/icons/icon.tsx`,
`index.ts` and `registry.ts` together with a fresh copy in a separate target.
Merge customizations deliberately. Mixing an old local animation provider with
installed icons can break inherited hover and tap. A retained local registry
can also omit newer names. The default copy skips existing files.

## Copying Behavior

The copy engine gathers supported source and reachable app-owned dependencies,
rewrites framework-internal imports to public package paths where known, and
maps copied app-owned imports to app aliases. It reports requested items,
planned/written/skipped paths and import rewrite counts.

DataTable's low-level query dependencies use the focused public
`@zero/framework/react/query-params` subpath. Keep the matching framework package
installed after copying; source ownership does not make its client/query services
local. Copied inline editing and form-save hooks similarly retain their live
scope guards through `@zero/framework/react/authorization-scope`, not a private
client-source import. [Source ownership](./source-copy.md) explains this boundary.

Existing files are skipped by default. `--force` overwrites them; inspect the
specific target and preserve your changes first. `--dry-run` reads source and
plans rewrites but does not write planned target files. Source copy is not a
database migration, deployment, dependency update or automatic merge engine.

Once copied, those files are app-owned. Framework updates do not replace them
or reconcile custom behavior. Keep needed third-party dependencies and notices;
test copied components against the app's provider, styles and public imports.

## Related Guides And Next Steps

[Source targets](./source-copy.md) lists the registry,
[configuration](./configuration.md#package-commands) specifies defaults, and
[update](./update.md) explains the distinct package-owned update boundary.
