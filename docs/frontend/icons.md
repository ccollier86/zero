# Frontend Icons

Zero's default icon pack includes Animate UI’s Lucide and Hugeicons families. Use these icons
for platform UI and app UI by default. Use `lucide-react` directly only when
Zero does not ship an animated icon for the shape you need.

Import direct icon components from `@zero/framework/icons`. Zero's shared
`Button` automatically drives nested Zero animated icons on hover and tap:

```tsx
import { Button } from '@zero/framework/components/ui/button';
import { Check, Trash } from '@zero/framework/icons';

export function DeleteButton() {
  return (
    <Button type="button" variant="ghost">
      <Trash size={18} />
      Delete
    </Button>
  );
}

export function SavedState() {
  return <Check animate className="text-emerald-600" />;
}
```

Direct icon imports are animation-capable, but non-button surfaces still need a
trigger. Use `animate`, `animateOnHover`, or `animateOnTap` on the icon itself
for icon-only controls, or wrap custom action surfaces in `AnimateIcon`:

```tsx
import { AnimateIcon, Plus } from '@zero/framework/icons';

export function NewItemButton() {
  return (
    <AnimateIcon animateOnHover animateOnTap>
      <button type="button">
        <Plus size={16} />
        New item
      </button>
    </AnimateIcon>
  );
}
```

Platform-owned interactive surfaces such as `Button`, `AppShell` sidebar rows,
`DropdownMenu` rows rendered by AppShell, `ModalManager` close buttons, and the
packaged dialog/sheet close buttons already wire this trigger for you.

Use `ZeroIcon` when the icon is data-driven from config, schema metadata, or a
generated UI description:

```tsx
import { ZeroIcon, hasZeroAnimatedIcon } from '@zero/framework/icons';

function FieldIcon({ icon }: { icon: string }) {
  if (!hasZeroAnimatedIcon(icon)) return null;
  return <ZeroIcon name={icon} size={16} animateOnHover />;
}
```

The registry exports `zeroAnimatedIconNames`, `zeroAnimatedIcons`,
`getZeroAnimatedIcon`, `resolveZeroAnimatedIcon`, and `hasZeroAnimatedIcon`.
Canonical registry names are kebab-case and match the generated Animate UI
filenames, for example `arrow-right`, `circle-check`, `log-in`, and `trash`.

## Available Icons

See the [complete icon list and refresh instructions](../../docs-next/frontend/design-system/icons.md).
For example, import `BellRing` or `HugeBellRing` and use `bell-ring` or
`hugeicons-bell-ring` with `ZeroIcon`. The two families share the same triggers.
