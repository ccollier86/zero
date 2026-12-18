<!-- pilot:v1 -->
# floating-chat · Floating inbox and minimized chats

Read and reply without leaving the current task, including in apps with no Messages page.

## Start and outcome

- A signed-in person is using a screen outside Messages in an app that opted into floating chat.
- They can reply, minimize, restore or close a chat without losing the underlying screen, draft, scroll position or privacy.

## Main path · 3 steps available

- Open the floating Messages button.
- Select a chat, a person or New conversation.
- Reply or minimize and resume the underlying task.

## Defaults

- Opt in once in the authenticated application shell. Keep the existing standalone workspace unchanged.
- One foreground transcript and at most eight minimized IDs in memory. Hide the rail behind the inbox. No auto-open on arrival.
- Use the current theme, motion preferences, shell insets, Guardian, messaging realm, notifications and read policy.

## Out of scope

- Multiple simultaneous live transcripts, operating a call service, third-party branding, extra app databases or independent sockets.
- No new community model or external message requests. No consumer deployment or owner screenshot review.

## Failure cases

- An older off-screen thread is missing from unread results or counts. → float-inbox.1
- A minimized chat sends a read or suppresses an arrival. → float-attention.1
- Scope changes show a stale avatar or draft. → float-privacy.1
- The keyboard or another layer covers an action. → float-mobile.1
- Switching chats loses a draft, recording or uncertain send. → float-continuity.1

## Requirements

- float-host · Keep one authorized workspace and one active surface. · planned
- float-host.1 — When The feature is disabled or the user is signed out, then No launcher, extra subscriptions or changed route behavior appear.
- float-host.2 — When The app enters or leaves its optional Messages page, then One controller retains drafts and only the intended surface is active. Without a page, expand and return in place.
- float-inbox · Show compact, searchable and scrollable All, Unread and Groups views with the existing actions. · planned
- float-inbox.1 — When An unread or group chat lies beyond row 50, then Server-filtered results include it. The badge reflects admitted chats and never sums a partial list.
- float-inbox.2 — When The user previews a row or opens the inbox, then Keep unread state unchanged. Hide the head rail while the inbox is open.
- float-heads · Minimize a conversation to its round identity and restore it in one tap. · planned
- float-heads.1 — When Minimized chats exceed the space available, then A keyboard-accessible overflow opens the rest. Close never deletes, archives or leaves a chat.
- float-heads.2 — When The user switches heads or selects a duplicate, then Keep one shortcut per chat, preserve drafts and move focus to the chosen conversation.
- float-continuity · Reuse the native transcript, composer, optional calls and authorized attachments. · planned
- float-continuity.1 — When A user switches during recording, upload or uncertain send, then Stop hidden capture, retain review or require a decision, keep the original destination and never resend automatically.
- float-continuity.2 — When The user opens an existing conversation, then Group, search, mentions, mutes, file drops, voice, calls and read times match the installed capabilities.
- float-attention · Treat only the visible foreground conversation as active. · planned
- float-attention.1 — When The user minimizes, previews, opens a covering layer or changes tabs, then Cancel dwell and typing. Apply normal alert policy to arrivals and never mark the chat read.
- float-attention.2 — When A focused active mention arrives or a temporary GET reconnects, then Respect mute and Do not disturb. Avoid duplicate alerts, writes and outage banners.
- float-privacy · Remove private presentation on authorization changes. · planned
- float-privacy.1 — When Account, tenant, relationship or membership changes while reads are pending, then Clear invalid heads, previews and revoked state. Ignore stale callbacks and check admission again on restore.
- float-privacy.2 — When The installed server lacks new capabilities, then Hide unsupported filters and counts. Ordinary chat continues with current admission checks.
- float-mobile · Use one compact pane on desktop and a safe full-height surface on phones. · planned
- float-mobile.1 — When The keyboard pans or resizes the screen, or another overlay opens, then Keep the composer usable, preserve zoom and the reading anchor, close the topmost menu first and return focus.
- float-mobile.2 — When A keyboard, touch or reduced-motion user opens or closes chat, then All actions remain reachable, labeled and token themed without requiring hover or motion.

## Backend

- Capability-gate scoped unread and group filters and one compact authorized head and badge projection. Preserve the old contract.

## Implementation

- Bound admission, live updates and compatibility first. Qualify unread and filter behavior on retained data.
- Share session ownership, composer state and activity across hosts before attaching floating controls.
- Build launcher, inbox, compact transcript, heads and phone layout with existing Zero components. Verify against both app configurations.

## Existing precedent

- docs-next/_work/chat-inbox.md · Reuse the existing native scrolling inbox, private sharing, mute, preview and recovery behavior from Zero 2.17.0.

## Research

- [chat-foundations](../research/chat-foundations.md) · Extend the managed workspace

## Permissions

- Only currently admitted conversations, people, identity fields and action capabilities. Reauthorize every navigation hint.
- Separate native signed-in chat from anonymous support and restricted portal surfaces.

## Transitions

- Launcher opens the inbox. Selection replaces it with a conversation. Minimize restores heads. Close removes the shortcut only.
- Full-page activation takes over the same session. A page-less app expands locally.

## Config

- An optional shell host owns a single controller. Optional page integration yields the same controller to the full view.

## Gaps

- Show native chat anywhere without duplicating selection, read timers or drafts. · MessagingWorkspace, useMessagingWorkspace, FloatingButtonGroup, MessagingLayout · Each standalone workspace currently owns subscriptions and drafts. The existing floating action tray lacks conversation lifecycle and placement. → Extract a shared workspace host and add a compact mode with a native launcher.
- Give off-window heads, unread indication and filters current authorized data. · ConversationQuery, MessagingWorkspaceController, WorkspaceInbox, NotificationCenter · A loaded cursor window and notification receipts cannot supply a global chat total or authorize an old conversation. → Use capability-gated bounded server projections. Omit unsupported counts or filters on older servers.

[Implementation](../work/B-floating-chat.md) · [Plan](../plan.md)

- Depends on [chat-continuity](chat-continuity.md)
- floating-inbox · to plan
- floating-conversation · to plan

## Review

- approve · The owner reviewed the floating chat plan delivered from 8f2ae3a2 and explicitly requested full implementation, review and polish. The additional settings alignment requirement is in that repository plan.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":18,"action":{"name":"pilot_feature","input":{"request":"Plan a native opt-in chat button with unread badge in the authenticated shell. Off the Messages page it opens the inbox above it and hides minimized chat avatars. Open one compact conversation with the normal controls, minimize to an avatar, restore, switch and close. Work without a Messages route. Preserve private drafts, alerts, access, calls and mobile keyboard fit. Verify visuals internally.","feature":{"title":"Floating inbox and minimized chats","job":"Read and reply without leaving the current task, including in apps with no Messages page.","startsAt":"A signed-in person is using a screen outside Messages in an app that opted into floating chat.","outcome":"They can reply, minimize, restore or close a chat without losing the underlying screen, draft, scroll position or privacy.","budget":3,"steps":["Open the floating Messages button.","Select a chat, a person or New conversation.","Reply or minimize and resume the underlying task."],"basis":{"ref":"docs-next/_work/chat-inbox.md","reason":"Reuse the existing native scrolling inbox, private sharing, mute, preview and recovery behavior from Zero 2.17.0."},"researchIds":["chat-foundations"],"defaults":["Opt in once in the authenticated application shell. Keep the existing standalone workspace unchanged.","One foreground transcript and at most eight minimized IDs in memory. Hide the rail behind the inbox. No auto-open on arrival.","Use the current theme, motion preferences, shell insets, Guardian, messaging realm, notifications and read policy."],"excludes":["Multiple simultaneous live transcripts, operating a call service, third-party branding, extra app databases or independent sockets.","No new community model or external message requests. No consumer deployment or owner screenshot review."],"views":["floating-inbox","floating-conversation"],"dependsOn":["chat-continuity"],"permissions":["Only currently admitted conversations, people, identity fields and action capabilities. Reauthorize every navigation hint.","Separate native signed-in chat from anonymous support and restricted portal surfaces."],"config":["An optional shell host owns a single controller. Optional page integration yields the same controller to the full view."],"backend":["Capability-gate scoped unread and group filters and one compact authorized head and badge projection. Preserve the old contract."],"transitions":["Launcher opens the inbox. Selection replaces it with a conversation. Minimize restores heads. Close removes the shortcut only.","Full-page activation takes over the same session. A page-less app expands locally."],"failures":["An older off-screen thread is missing from unread results or counts.","A minimized chat sends a read or suppresses an arrival.","Scope changes show a stale avatar or draft.","The keyboard or another layer covers an action.","Switching chats loses a draft, recording or uncertain send."],"failureChecks":["float-inbox.1","float-attention.1","float-privacy.1","float-mobile.1","float-continuity.1"],"requirements":[{"id":"float-host","statement":"Keep one authorized workspace and one active surface.","checks":[{"when":"The feature is disabled or the user is signed out","then":"No launcher, extra subscriptions or changed route behavior appear."},{"when":"The app enters or leaves its optional Messages page","then":"One controller retains drafts and only the intended surface is active. Without a page, expand and return in place."}]},{"id":"float-inbox","statement":"Show compact, searchable and scrollable All, Unread and Groups views with the existing actions.","checks":[{"when":"An unread or group chat lies beyond row 50","then":"Server-filtered results include it. The badge reflects admitted chats and never sums a partial list."},{"when":"The user previews a row or opens the inbox","then":"Keep unread state unchanged. Hide the head rail while the inbox is open."}]},{"id":"float-heads","statement":"Minimize a conversation to its round identity and restore it in one tap.","checks":[{"when":"Minimized chats exceed the space available","then":"A keyboard-accessible overflow opens the rest. Close never deletes, archives or leaves a chat."},{"when":"The user switches heads or selects a duplicate","then":"Keep one shortcut per chat, preserve drafts and move focus to the chosen conversation."}]},{"id":"float-continuity","statement":"Reuse the native transcript, composer, optional calls and authorized attachments.","checks":[{"when":"A user switches during recording, upload or uncertain send","then":"Stop hidden capture, retain review or require a decision, keep the original destination and never resend automatically."},{"when":"The user opens an existing conversation","then":"Group, search, mentions, mutes, file drops, voice, calls and read times match the installed capabilities."}]},{"id":"float-attention","statement":"Treat only the visible foreground conversation as active.","checks":[{"when":"The user minimizes, previews, opens a covering layer or changes tabs","then":"Cancel dwell and typing. Apply normal alert policy to arrivals and never mark the chat read."},{"when":"A focused active mention arrives or a temporary GET reconnects","then":"Respect mute and Do not disturb. Avoid duplicate alerts, writes and outage banners."}]},{"id":"float-privacy","statement":"Remove private presentation on authorization changes.","checks":[{"when":"Account, tenant, relationship or membership changes while reads are pending","then":"Clear invalid heads, previews and revoked state. Ignore stale callbacks and check admission again on restore."},{"when":"The installed server lacks new capabilities","then":"Hide unsupported filters and counts. Ordinary chat continues with current admission checks."}]},{"id":"float-mobile","statement":"Use one compact pane on desktop and a safe full-height surface on phones.","checks":[{"when":"The keyboard pans or resizes the screen, or another overlay opens","then":"Keep the composer usable, preserve zoom and the reading anchor, close the topmost menu first and return focus."},{"when":"A keyboard, touch or reduced-motion user opens or closes chat","then":"All actions remain reachable, labeled and token themed without requiring hover or motion."}]}],"implementation":["Bound admission, live updates and compatibility first. Qualify unread and filter behavior on retained data.","Share session ownership, composer state and activity across hosts before attaching floating controls.","Build launcher, inbox, compact transcript, heads and phone layout with existing Zero components. Verify against both app configurations."],"tasks":["Qualify the private projection and older-server fallback.","Prove single controller, scope retirement and minimized read behavior.","Integrate floating and full-page hosts with Zero UI.","Run browser, upgrade, device and package checks and document adoption."],"gaps":[{"need":"Show native chat anywhere without duplicating selection, read timers or drafts.","checked":["MessagingWorkspace","useMessagingWorkspace","FloatingButtonGroup","MessagingLayout"],"decision":"Extract a shared workspace host and add a compact mode with a native launcher.","reason":"Each standalone workspace currently owns subscriptions and drafts. The existing floating action tray lacks conversation lifecycle and placement."},{"need":"Give off-window heads, unread indication and filters current authorized data.","checked":["ConversationQuery","MessagingWorkspaceController","WorkspaceInbox","NotificationCenter"],"reason":"A loaded cursor window and notification receipts cannot supply a global chat total or authorize an old conversation.","decision":"Use capability-gated bounded server projections. Omit unsupported counts or filters on older servers."}]},"id":"floating-chat"}},"review":{"decision":"approve","evidence":"The owner reviewed the floating chat plan delivered from 8f2ae3a2 and explicitly requested full implementation, review and polish. The additional settings alignment requirement is in that repository plan."}}]
~~~
</details>
