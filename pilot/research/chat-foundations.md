<!-- pilot:v1 -->
# chat-foundations · zero 2.14.1

[All research](index.md)

## Research

**Question** How can Zero improve date context, avatar and message actions, typing and sharing without weakening chat privacy or claiming unverified read times?

### Evidence

- installed · src/components/messaging/index.ts · 2.14.1 · ./messaging — The selected archive exposes MessagingWorkspace, ConversationSeparator, MessageBubble, MessagingComposer and ConversationTypingIndicator through the messaging facade.
- source · src/components/messaging/messaging-workspace.tsx · 2.14.1 — The managed workspace renders admitted avatars, UTC day boundaries and an anchored transcript shared by support.
- source · src/components/messaging/workspace-message.tsx · 2.14.1 — Current files open as downloads. Own messages show server acceptance, with no peer read time.
- source · src/messaging/conversation-commands.ts · 2.14.1 — A read cursor can be initialized at join and has no individual message timestamp. New receipts need explicit policy and evidence.
- docs · docs-next/frontend/messaging/workspace.md · 2.14.1 — Reuse private file access, scoped realtime and visible-end confirmation, preserving manual mode.
- source · src/messaging/realm-queries.ts · 2.14.1 — Authorized per-conversation prefix search accepts bounded cursor pages independently of the loaded transcript.
- source · src/frontend/exports/controls/scroll-feedback.ts · 2.14.1 — Existing scroll controls use the same library as Personal Chat. Keyboard resize still needs a viewport-aware anchor.

**Gap** The workspace has no participant action slot, inline media preview or authorized per-message read timestamp. The presentation read state alone cannot supply this evidence.

### Approaches

- **Extend the managed workspace** — Both app and support surfaces share the existing controls and authorization. Policy-backed read events require separate server work.
- **Create a custom chat surface** — More freedom for visuals, but another lifecycle would have to reproduce permission changes, focus, typing and upload behavior.

**Choice** Extend the managed workspace — Preserves existing opt-in configuration, verified private file access, message identity and scroll behavior while improving the shared experience.

### Risks

- Do not expose hidden staff activity or participant metadata.
- Release preview bytes and revoke URLs on scope loss.
- Keep long press optional and let scrolling cancel it.

### Follow-up

- Mobile keyboard and touch. Keep the composer in view, preserve a reader’s anchor and keep the latest visible when following. Verify on phones as well as narrow desktop panels.
- Scrolling. Reuse the library from Personal Chat for the animated return to latest with reduced motion. While paused, count only newly arrived peer messages and show a quiet top alert.
- Search the current conversation. Page through authorized results, support previous and next matches and restore the reading position on exit. Suspend read confirmation while searching.
- Direct read times need opt-in from both participants, verified server times and scope-loss tests.

## Used by

- [conversation](../features/conversation.md)
- [chat-continuity](../features/chat-continuity.md)
- [floating-chat](../features/floating-chat.md)
- [timeline](../ui/views/timeline.md)

## Review

- approve · Owner explicitly chose “Approve the research and follow-up plan” in the chat review on 2026-12-17.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":2,"action":{"name":"pilot_research","input":{"id":"chat-foundations","mode":"zero","pack":{"version":"2.14.1","releaseVersion":"2.14.1","commit":"c5a04827c51399ef6e2ac915199f2b45bc6080b3","exports":["./package.json",".","./react","./react/app-provider","./react/hydrate-runtime","./react/hooks","./react/query-params","./react/authorization-scope","./react/logging-results","./server","./workers","./workers/actor","./workers/tasks","./schema","./seo","./calendar","./calendar/server","./calendar/client","./components/calendar","./calendar/tokens.css","./calendar/theme.css","./blog","./blog/server","./blog/client","./components/blog","./components/command-palette","./logging","./logging/actor","./components/logging","./icons","./ai","./auth","./native","./doctor","./data-studio","./data-studio/server","./database-automations","./email","./payments/client","./payments","./email-inbox","./messaging","./messaging/server","./messaging/actor","./messaging/client","./components/messaging","./hooks","./kv","./migrations","./modals","./drawers","./notifications","./observability","./observability/codes","./pdf","./persistence","./rooms","./resources","./jobs","./jobs/server","./scheduler","./storage","./tokens","./sync","./sync/client","./sync/identity","./sync/types","./vector","./workflows","./components/auth","./components/app-shell","./components/animated-list","./components/bento-grid","./components/code-block","./components/code-block/metadata","./components/code-block/highlight","./components/code-block/server","./components/cta","./components/collapsible","./components/data-table","./components/dense-list","./components/vector-visualization","./components/charts","./components/charts/arc","./components/charts/native","./charts/native","./charts/arc","./charts","./charts/react","./vector/visualization","./components/data-studio","./components/json-editor","./components/dropdown-menu","./components/context-menu","./components/button-group","./components/floating-button-group","./components/popover","./components/expandable-card","./components/faq","./components/features","./components/footer","./components/hero","./components/kanban","./components/qr-code","./components/radial-menu","./components/secret-field","./components/phone-input","./components/avatar-group","./components/avatar-editor","./components/settings-matrix","./components/integration-settings-list","./components/profile-settings","./components/form-save","./components/kbd","./components/cascader","./components/signature-pad","./components/sidebar","./components/master-detail","./components/navbar","./components/text-effects","./components/streaming-text","./components/tooltip","./components/typography","./components/storage","./components/ui/*","./design-system","./styles-next.css","./styles.css","./styles-legacy.css"],"components":["MessagingWorkspace","ConversationList","MessageBubble","MessagingComposer","ConversationSeparator","ConversationTypingIndicator","Popover","DropdownMenu","ContextMenu","AvatarGroup","ModalManager"],"docs":["docs-next/frontend/messaging/index.md","docs-next/frontend/messaging/workspace.md","docs-next/backend/messaging/index.md"]},"research":{"question":"How can Zero improve date context, avatar and message actions, typing and sharing without weakening chat privacy or claiming unverified read times?","sources":[{"kind":"installed","ref":"src/components/messaging/index.ts","version":"2.14.1","exportKey":"./messaging","finding":"The selected archive exposes MessagingWorkspace, ConversationSeparator, MessageBubble, MessagingComposer and ConversationTypingIndicator through the messaging facade."},{"kind":"source","ref":"src/components/messaging/messaging-workspace.tsx","version":"2.14.1","finding":"The managed workspace renders admitted avatars, UTC day boundaries and an anchored transcript shared by support."},{"kind":"source","ref":"src/components/messaging/workspace-message.tsx","version":"2.14.1","finding":"Current files open as downloads. Own messages show server acceptance, with no peer read time."},{"kind":"source","ref":"src/messaging/conversation-commands.ts","version":"2.14.1","finding":"A read cursor can be initialized at join and has no individual message timestamp. New receipts need explicit policy and evidence."},{"kind":"docs","ref":"docs-next/frontend/messaging/workspace.md","version":"2.14.1","finding":"Reuse private file access, scoped realtime and visible-end confirmation, preserving manual mode."},{"kind":"source","ref":"src/messaging/realm-queries.ts","version":"2.14.1","finding":"Authorized per-conversation prefix search accepts bounded cursor pages independently of the loaded transcript."},{"kind":"source","ref":"src/frontend/exports/controls/scroll-feedback.ts","version":"2.14.1","finding":"Existing scroll controls use the same library as Personal Chat. Keyboard resize still needs a viewport-aware anchor."}],"options":[{"approach":"Extend the managed workspace","tradeoffs":"Both app and support surfaces share the existing controls and authorization. Policy-backed read events require separate server work."},{"approach":"Create a custom chat surface","tradeoffs":"More freedom for visuals, but another lifecycle would have to reproduce permission changes, focus, typing and upload behavior."}],"choice":"Extend the managed workspace","reason":"Preserves existing opt-in configuration, verified private file access, message identity and scroll behavior while improving the shared experience.","gap":"The workspace has no participant action slot, inline media preview or authorized per-message read timestamp. The presentation read state alone cannot supply this evidence.","risks":["Do not expose hidden staff activity or participant metadata.","Release preview bytes and revoke URLs on scope loss.","Keep long press optional and let scrolling cancel it."],"followUp":["Mobile keyboard and touch. Keep the composer in view, preserve a reader’s anchor and keep the latest visible when following. Verify on phones as well as narrow desktop panels.","Scrolling. Reuse the library from Personal Chat for the animated return to latest with reduced motion. While paused, count only newly arrived peer messages and show a quiet top alert.","Search the current conversation. Page through authorized results, support previous and next matches and restore the reading position on exit. Suspend read confirmation while searching.","Direct read times need opt-in from both participants, verified server times and scope-loss tests."]}}},"review":{"decision":"approve","evidence":"Owner explicitly chose “Approve the research and follow-up plan” in the chat review on 2026-12-17."}}]
~~~
</details>
