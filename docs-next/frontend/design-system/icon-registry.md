---
id: zero.design-system.icon-registry
type: reference
audience: [developer, agent, operator]
owner: design-system
status: draft
visibility: internal
system: design-system
feature: icon-registry
maturity: supported
applies_to: ["Animated icon refresh on 2.20.0 source, pending release"]
modes: ["React browser UI", "SSR markup", "managed frontend styling"]
reviewed_against:
  package: "@zero/framework"
  version: "2.20.0"
  commit: "407dabea3882ff708435ddc763957945f97a19a2"
  snapshot: dirty
  date: "2026-12-19"
  evidence_level: source-observed
---

# Typed And Dynamic Icon Lookup

[Design-system index](./index.md) · [Documentation index](../../index.md)

Import registry helpers from `@zero/framework/icons`, `@zero/framework/react`
or the package root. Use `bell-ring` for Lucide and `hugeicons-bell-ring` for
Hugeicons. The families have independent catalogs. Check a name before using it,
especially when configuration is shared across applications on different releases.

| API | Result / input admission |
| --- | --- |
| zeroAnimatedIcons | canonical kebab-name→component map |
| zeroAnimatedIconNames | frozen readonly array of canonical names |
| getZeroAnimatedIcon(name: ZeroAnimatedIconName) | directly returns indexed component |
| hasZeroAnimatedIcon(name: string) | own-property check; narrows to valid name |
| resolveZeroAnimatedIcon(name: string) | component or null when not present |
| ZeroIcon({name,...props}) | renders valid typed name; no missing-name fallback |
| ZeroAnimatedIconName / ZeroAnimatedIconComponent / ZeroIconProps | public type contracts |

getZeroAnimatedIcon is typed admission, not runtime fallback: bypassing types
with an unknown name can yield undefined. Do not pass unvalidated API strings
to ZeroIcon. Resolve/narrow before rendering.

Complete component example:

```tsx
import { hasZeroAnimatedIcon, ZeroIcon } from "@zero/framework/react";

export function ConfigIcon({ name }: { name: string }) {
  if (!hasZeroAnimatedIcon(name)) return null;
  return <ZeroIcon name={name} size={20} aria-hidden="true" />;
}
```

Use named imports for compile-time choices and the registry for schema/config
data. Missing optional icon data may legitimately render nothing; app controls
must retain text/accessible meaning. Names and lookup do not authorize any
action.

[Named pack](./icons.md) is the exact mapping,
[animation](./icon-animation.md) owns props and
[configuration](./configuration.md) records defaults.
