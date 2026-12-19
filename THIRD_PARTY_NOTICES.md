# Third-Party Notices

Zero includes or adapts the following third-party software. The notices below
apply to those portions and do not change the licensing of unrelated Zero
code.

## Mail Protocol and MIME Dependencies

Zero's optional mail modules use installed packages rather than copying or
reimplementing their protocol engines:

- Nodemailer 10.2.1 — SMTP and MIME composition, MIT license, https://github.com/nodemailer/nodemailer
- ImapFlow 2.9.1 — IMAP/IDLE, MIT license, https://github.com/postalsys/imapflow
- PostalMime 4.1.4 — bounded MIME parsing, MIT-0 license, https://github.com/postalsys/postal-mime
- smtp-server 3.21.1 — development-only loopback protocol fixtures, MIT license, https://github.com/nodemailer/smtp-server

Their npm distributions retain their upstream license files. Zero's facade,
configuration, ownership, policy and integration remain Zero code.

## Received Email Rendering and Composition

The optional email workspace uses installed libraries, not copied webmail-client source:

- DOMPurify 3.4.17 — HTML sanitization, MPL-2.0 OR Apache-2.0; used under Apache-2.0. https://github.com/cure53/DOMPurify
- CSS Tree 3.2.1 — CSS syntax trees and validation, MIT. https://github.com/csstree/csstree
- parse5 8.0.1 — HTML5 parsing, MIT. https://github.com/inikulin/parse5
- Tiptap React/Core/StarterKit/ProseMirror integration 3.32.0 — rich-text composition, MIT. https://github.com/ueberdosis/tiptap

Upstream distributions retain their license files and transitive notices. Zero's
email policy, resource handling, isolated document, controller and UI are its own
implementation. Proton and Tuta were architecture references only; their client
code was not copied or vendored.

## Pheralb Code Blocks — Shared Code Examples And Shiki Compositions

Source repository: https://github.com/pheralb/code-blocks/tree/a726aec02e94797e1d8276f2eb5806ffc9f40d97

Reference documentation: https://code-blocks.pheralb.dev/docs/getting-started/prerequisites

Inspected source at that pinned revision:

- `apps/website/src/components/code-block/code-block.tsx`
- `apps/website/src/components/code-block/copy-button.tsx`
- `apps/website/src/components/code-block/client/shiki.tsx`
- `apps/website/src/components/code-block/mdx/pre-shiki.tsx`
- `apps/website/src/components/code-block/blocks/inline-code.tsx`
- `apps/website/src/components/code-block/blocks/copy-text-morph.tsx`
- `apps/website/src/components/code-block/blocks/multi-tabs.tsx`
- `apps/website/src/components/code-block/blocks/copy-with-select-package-manager.tsx`
- `apps/website/src/components/code-block/blocks/copy-with-tabs-package-manager.tsx`
- `apps/website/src/utils/shiki/highlight.ts`
- `apps/website/src/utils/shiki/transformers/` and `apps/website/src/styles/shiki.css`

Zero adapts the complete code-example composition and interaction family into
its existing public CodeBlock facade: composable surfaces/tools, copy/morph,
file tabs, compact snippets, package-manager selection/persistence, shared Shiki
metadata/highlight/wrap/diff/focus/anchor behavior, and browser/server/compiled
Markdown adapters. Styling, syntax colors, metrics and motion use Zero tokens;
controls and icons reuse Zero primitives. The existing `code`/`files` API remains
supported. Alternative Prism/SugarHigh examples are represented by the same
shared Shiki renderer rather than introducing additional highlighter engines;
the MDX adapter does not execute authored MDX. Pheralb's source and MIT license
were inspected directly, alongside the official public registry items.

MIT License

Copyright (c) 2026 Pablo Hdez

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## react-easy-crop — Profile Avatar Cropping

Source: https://github.com/ValentinH/react-easy-crop

Dependency version: 6.2.4. Zero composes the installed crop engine with its own
Dialog, avatar, dropzone, buttons, scope fences and styling. The engine retains
its distributed MIT license. Zero does not replace its geometry engine with a
bespoke crop implementation.

MIT License

Copyright (c) 2022 Valentin Hervieu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## sharp — Server Avatar Validation And Normalization

Source: https://github.com/lovell/sharp

Dependency version: 0.35.5. Zero uses the existing decoder for bounded actual
raster validation, EXIF orientation, resizing, metadata removal and WebP output.
The dependency and native codecs retain their distributed license notices;
sharp is distributed under Apache License 2.0, available in its installed
LICENSE file and at https://www.apache.org/licenses/LICENSE-2.0.
No upstream source file or native binary is vendored as Zero-authored code.

## ReUI — SVG Signature Pad, Button Group, Context Menu, Phone Input, Avatar Group And Kbd

Source: https://github.com/keenthemes/reui/blob/ef0fe1252d9b24d69bdedee48a69ec9b29d1f217/registry-reui/bases/radix/reui/signature-pad.tsx

Additional component references:

- https://github.com/keenthemes/reui/blob/ef0fe1252d9b24d69bdedee48a69ec9b29d1f217/registry/bases/radix/ui/button-group.tsx
- https://github.com/keenthemes/reui/blob/ef0fe1252d9b24d69bdedee48a69ec9b29d1f217/registry/bases/radix/ui/context-menu.tsx
- https://github.com/keenthemes/reui/blob/6e433ddaba3a4be38182c8c8883b6cc335183c42/registry-reui/bases/radix/reui/phone-input.tsx
- https://github.com/keenthemes/reui/blob/ef0fe1252d9b24d69bdedee48a69ec9b29d1f217/components/ui/kbd.tsx
- https://github.com/keenthemes/reui/blob/ef0fe1252d9b24d69bdedee48a69ec9b29d1f217/registry/styles/style-vega.css

Phone Input examples inspected through the public `radix-vega` registry:

- https://reui.io/r/radix-vega/c-phone-input-7.json
- https://reui.io/r/radix-vega/c-phone-input-8.json

Avatar Group references inspected through the public `radix-vega` registry:

- https://reui.io/r/radix-vega/c-avatar-29.json
- https://reui.io/r/radix-vega/c-avatar-12.json

Zero adapts its SVG outline geometry, pressure/velocity pointer handling,
guides and preview presentation into focused modules using Zero's own controls,
form binding, guarded history, lifecycle handling and observability.
Button Group adapts the public joined-control composition, with Zero controls,
logical-direction styling and Radix selection. Context Menu adapts the public
item/submenu composition with Zero tokens, focused modules, native Radix
behavior, keyboard opening and leading/trailing adornments. No paid ReUI Pro
blocks or assets are redistributed.

Phone Input adapts the flags, joined country/number composition, searchable
picker, size variants and read-only example to Zero's existing Input, Button,
Popover, Command, ScrollArea and icons. Formatting and bundled flags retain the
`react-phone-number-input` engine; headless canonical validation uses
`libphonenumber-js`. Native canonical form submission, shared read-only semantics,
reset handling and schema/form integration are Zero additions. Its upstream MIT
license was inspected directly in `LICENSE.md`; dependency packages retain their
own distributed notices.

Avatar Group adapts the overlapping avatars, overflow count/icon and optional
separate add action to Zero's existing Avatar, animated group, Button and
Tooltip controls. Shape/size and opt-in presence decoration are presentation
extensions; no upstream example is represented as a connected presence service.

Kbd and KbdGroup adapt the native keyboard-hint composition and `radix-vega`
compact defaults into Zero semantic colors and documented CSS metric variables.
Tooltip hints target Zero's actual tooltip surface rather than an upstream slot.
No keyboard command registry, shortcut listener or operating-system detection is
included in this presentation component.

MIT License

Copyright (c) 2025 Keenthemes Inc

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Mischief UI — Streaming Text

Source: https://github.com/Tinkerers-Labs/mischief-ui/blob/92c335bf6910007b95e282a6e0a1168555b86cf1/registry/default/streaming-text/streaming-text.tsx

MIT License

Copyright (c) 2026 Tinkerers Labs

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Mischief UI — Secret Field

Source: https://github.com/Tinkerers-Labs/mischief-ui/blob/7e9f81c61a73d0b84c5d58d906f039b61e5d953a/registry/default/secret-field/secret-field.tsx

MIT License

Copyright (c) 2026 Tinkerers Labs

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Notification sounds

Pop, Glass and Duet combine synthesized tones with edited samples from
Robin Lamb’s [UI Sound Effects](https://opengameart.org/content/ui-sound-effects-button-clicks-user-feedback-notifications),
released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
The source clips in `ui_wav.zip` are `click_3.wav`, `ding_deep.wav` and
`click_1.wav`, respectively. Zero distributes the three finished MP3s.

## aws4fetch — Storage request signing

Zero uses the MIT-licensed aws4fetch 1.0.20 signer for S3-compatible requests and CloudFront invalidations.

Copyright 2018 Michael Hart (michael.hart.au@gmail.com)

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Animated icons

Zero adapts SVG geometry and motion data from Elliot Sutton’s
[Animate UI Lucide icons](https://github.com/imskyleen/animate-ui/tree/bb02a8258a0d50908c940b9d2cf17ef89ce3400b/apps/v2/registry/icons)
and [Animate UI Hugeicons](https://github.com/imskyleen/animate-ui/tree/bb02a8258a0d50908c940b9d2cf17ef89ce3400b/apps/v2/registry/hugeicons)
in its shared icon renderer. The source revision is `bb02a8258a0d50908c940b9d2cf17ef89ce3400b`
(December 16, 2026). The icon artwork also carries the notices below.

### Animate UI

[Upstream license](https://github.com/imskyleen/animate-ui/blob/bb02a8258a0d50908c940b9d2cf17ef89ce3400b/LICENSE.md)

```text
MIT + Commons Clause License Condition

Copyright (c) 2025 Elliot Sutton

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

## Commons Clause Restriction

You may use this Software, including for any commercial purpose, **so long as you do not sell or redistribute the components themselves in their original form—whether alone or in a bundle.**

## No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Lucide and Feather

The [Lucide 1.88.0 license](https://github.com/lucide-icons/lucide/blob/1.88.0/LICENSE)
identifies the icons derived from Feather and credits both projects.

Copyright (c) 2026 Lucide Icons and Contributors

Copyright (c) 2013-present Cole Bemis

Zero’s [lucide-react 0.577.0 distribution](https://github.com/lucide-icons/lucide/blob/0.577.0/LICENSE)
includes the following ISC and MIT notices.

```text
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2026 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2026.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2026 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Hugeicons Free — Stroke Rounded

The [Hugeicons Free](https://github.com/hugeicons/hugeicons/tree/4fd1c2d5572f832eb908d401ca95a18013069abf/packages/core-free-icons)
artwork carries the [MIT license shipped with `@hugeicons/core-free-icons` 4.4.0](https://github.com/hugeicons/hugeicons/blob/4fd1c2d5572f832eb908d401ca95a18013069abf/packages/core-free-icons/LICENSE.md).

```text
MIT License

Copyright (c) 2025 Hugeicons

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
