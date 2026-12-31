---
id: zero.work.floating-chat
type: inventory
status: draft
owner: messaging
audience: [developer, agent]
visibility: internal
---

# Answer messages without leaving the current task

[Working evidence](./index.md)

**Zero 2.18.0 implementation record.** A signed-in person working elsewhere
in an app can open Messages, answer a chat and return to the same field or
document. The app can offer this experience without a Messages route. Apps
that keep the current workspace alone see no change.

The owner requested a floating button, an inbox above it, minimized avatars,
compact chats and consistent alignment in Conversation settings. The two
product references establish the interaction. Use Zero's own icons, controls,
identity rules and theme. Use synthetic accounts for internal visual checks.
No owner screenshot review is part of the workflow.

## Source and verification

Use the [integration examples](../frontend/messaging/workspace.md#floating-chat)
and [upgrade instructions](../guides/upgrade.md#zero-2180-floating-chat)
for adoption. The original requirements below describe the intended checks.

The implementation shares one controller across the floating window,
managed phone dialog and optional route. The summary carries up to eight
requested shortcuts and a capped unread count. Archived, admitted IDs
preserve a reviewed voice clip without retaining an active shortcut.
The private realm stays at migration 017. The existing app controls
navigation and whether messaging, presence, calls and sounds are enabled.

- [Workspace browser tests](../../src/components/messaging/messaging-workspace.browser.test.ts)
  cover real providers, a synthetic native service, narrow and landscape
  layouts, keyboard overlap, focus, dirty form state, an off-page unread,
  nine minimized chats, revocation and a lost send acknowledgment.
- [Voice and reading position](../../src/components/messaging/floating-continuity-check.ts)
  exercise a synthetic microphone and a restore beyond the latest page.
  [Settings checks](../../src/components/messaging/floating-settings-check.ts)
  compare artwork and label coordinates within one CSS pixel, including the
  managed Administrators example, an ordinary group and direct chat.
- [Native summary tests](../../src/messaging/inbox.integration.test.ts)
  exercise blocks, archive and live changes. File-backed realm tests cover
  cursor filtering and count saturation. Treat real device keyboards in
  iOS and Android browsers and installed apps as pending device checks.
  Chromium viewport simulation does not verify physical keyboards.

## Original settings requirement

**float-settings** applies to the full workspace, inbox settings and compact
conversation wherever the same actions appear. It can ship independently.

In [WorkspaceManage](../../src/components/messaging/workspace-manage.tsx),
Search messages and Shared items are padded buttons. Between them,
[WorkspaceMute](../../src/components/messaging/workspace-conversation-menu.tsx)
uses a label with [vertical padding only](../../src/components/messaging/workspace-inbox.css).
This puts the bell and its text left of both neighbors.

1. Give the settings action list a common logical inset, icon column, gap,
   flexible text column and trailing control column. Use Zero spacing, type,
   radius, focus and target tokens. Center the icon artwork in a consistent
   square. Apply the same row treatment to Start a group when available.
2. A switch stays a labeled switch with a single focus stop. Actions remain
   native buttons. Keep the switch against the trailing inset. Wrapped labels
   and secondary text start under the first line. A hidden action leaves no
   gap. Scope these styles to this menu so the inbox preview and participant
   mutes keep their own layout.
3. Align the title, section heading and participant list on a shared outer
   gutter. Indent the policy explanation consistently with the action
   labels. Preserve role text, long names, optional read sharing and all
   existing permissions. Managed groups still explain organization policy.

**Acceptance.** In the browser, compare the three icon center coordinates
and the first text line's logical start edges to within one CSS pixel.
Check trailing switch position, row focus outlines and the absence of
horizontal overflow. Toggle mute once with the label and once with Space.
Cover a managed group, ordinary group and direct, with and without mutes
or sharing. Repeat on phone and desktop, light and dark, RTL, enlarged
text and a 22px theme radius. The geometry test also runs in the floating
panel once available.

## What the person sees

The default is **one open chat and up to eight minimized shortcuts**
per signed-in shell. This preserves the workspace's single active transcript
and avoids starting a live conversation for every avatar.

| Surface | Contents and behavior |
| --- | --- |
| Collapsed | A round Messages button near the lower trailing safe edge, with an accessible unread-chat indicator. Position above app navigation and avoid save bars and other floating controls. Minimized avatars stack above it. |
| Inbox | Open above the button, anchored at its trailing edge. Hide the entire avatar rail from sight and keyboard navigation. Show Chats, New conversation, expand, and a menu for available archive, past group and other inbox actions. Search and filter controls stay put as rows scroll. |
| Chat | Replace the inbox with one compact conversation. On a wide screen put the panel beside the restored avatar rail, aligned to the bottom. Keep the underlying page usable. Header actions include identity and settings, optional audio and video calls, minimize and close. Move lower-priority actions into the menu before truncating essential controls. |
| Minimized | Tapping a round photo restores that chat. Show permitted presence and a distinct unread marker. Use a group identity or initials when necessary. Show only as many heads as fit, with a named overflow button for the rest. |
| Expanded | With an integrated Messages route, open that route on the selected conversation. Without one, expand the same workspace over the current screen and provide a return control. A page-only link is absent when no page exists. |
| Phone | Open a single safe-area-aware view with Back, minimize and close. Hide the rail and button behind the open view. Back from a conversation returns to the previous inbox position. Back from the inbox returns to the app. |

### Inbox and chat details

- Start desktop trials with a 56px round button, 48px round heads and
  a 360px-wide inbox above the button. Use theme sizing and spacing
  equivalents. Let the compact chat grow to about 400px wide and 600px
  tall where space allows. Reduce the visible head count before shrinking
  targets. If the rail no longer fits next to the chat, move it into the
  inbox. Verify these starting sizes against the host's available space.
- Use the [scrolling inbox](./chat-inbox.md) with circular photos, group
  markers, two compact lines, local time, unread emphasis and the existing
  preview and mute menu. Opening a preview leaves the thread unread.
  The existing People section can start or resume a direct chat.
- Keep one readable preview line under the name. Reserve trailing space for
  an unread indicator and row menu. Truncate the preview before the time or
  unread state. Use the theme's selected surface and contrast tokens, with
  an accessible unread label independent of color.
- Offer **All**, **Unread** and **Groups** when the server supports each
  filter. Keep the selected filter, search term and scroll anchor on return.
  Filtering happens before paging. Sidebar text search retains the existing
  loaded-range behavior and scoped people search. Keep transcript search
  separate. Distinguish a quiet inbox from an empty filter.
- In contacts mode, surface incoming requests only from the authorized
  contact service. Keep accept and decline in the existing workflow.
  Omit unsupported categories. Ordinary Zero groups do not imply a separate
  community directory or an external message-request system.
- Reuse grouped bubbles, subtle date and time dividers, typing, message
  actions, reactions, accurate send state, the new-message jump and opt-in
  read times. Never paint a peer's avatar as proof they read a message
  without the required server evidence and consent.
- Reuse the compact composer with mentions, plus menu, file drop and voice
  review. Preserve search, Shared items, group actions, configured calls
  and call history. Keep icon buttons reachable with native Zero tooltips
  and accessible names. Do not add fake call, GIF or other provider controls.
- Give the launcher an accessible name, expanded state and a relationship
  to the open panel. Describe a head by the admitted chat name and unread
  state. Offer Close in the head's keyboard and touch menu. In overflow,
  show names alongside the same avatars. Keep New conversation within
  reach from both the inbox and the minimized list.

### Transitions and recovery

| Action | Result |
| --- | --- |
| Press Messages again, click outside the inbox or press Escape | Dismiss the topmost menu first. Closing the inbox returns the previous rail and focus. An intentional click in the app keeps focus there. |
| Choose another chat or press Messages while chatting | Save the current reading anchor and draft. Minimize that chat, then show the target or the inbox. Clicking the app behind a desktop conversation lets the person keep working with the panel visible. |
| Minimize or restore | Keep one shortcut per conversation in recent-use order. Remove the active chat from the rail. A ninth shortcut displaces only the oldest shortcut. Preserve drafts and pending work under the existing workspace limits. |
| Close | Remove the window and its shortcut. Leave the chat, membership, history, unread state and draft intact. Reopening through the inbox recovers in-memory work. No automatic send, discard or archive. |
| Receive a message | Update the admitted badge and matching head. Do not steal focus, reorder heads under the pointer, expand a window or interrupt the app. Respect mute, Do not disturb, quiet hours and status preferences. |
| Enter the full page | Retire floating input and activity before activating the page. Hide the launcher and rail. Explicit navigation targets take priority over prior selection. On exit restore the launcher and minimized shortcuts without popping a conversation open. |
| Switch account, organization or relationship | Hide stale identity and chat content synchronously. Abort obsolete work, revoke media URLs, release capture and discard invalid shortcuts and anchors. Late callbacks cannot restore them. Recheck admission for the new scope. |

## Integration and technical sequence

### 1. One shell owner

Use the public messaging facade for the components below.

- A persistent `MessagingHost` under the existing authenticated AppProvider
  owns one `useMessagingWorkspace` call. In the simplest app it renders
  the launcher alongside ordinary shell content. No route is required.
- An optional `MessagingPage` outlet uses the same owner while mounted
  and an app-supplied navigation callback handles expansion. Route presence
  comes from the outlet, avoiding guesses based on a hard-coded path.
  Handle navigation failure by retaining the original panel and draft.
- Keep standalone `MessagingWorkspace` working as today. Extract its
  existing renderer for use by both hosts. Mount one interactive view at
  a time. Do not inject a custom source just to share a controller. This
  would bypass native presence, notifications, mutes and People.
- Keep the owner across in-app route changes. Preserve existing leave guards
  for a real loss of the host or document with unsent work. Leave unrelated
  app form guards intact. Do not persist private drafts, heads or message
  data in browser storage. A reload begins a fresh session.
- Hide the feature when disabled, signed out or unauthorized. Restrict
  the initial implementation to native signed-in workspaces. Keep the
  existing anonymous support widget and restricted member portal isolated.

### 2. Authorized counts, filters and minimized identities

[ConversationQuery](../../src/messaging/contracts.ts) currently takes
an opaque cursor, limit and archive flag. [WorkspaceInbox](../../src/components/messaging/workspace-inbox.ts)
keeps at most two adjacent batches of 25. Neither those batches nor bell
notification receipts can establish an inbox-wide count.

1. Add optional capabilities and backward-compatible query fields. Use
   the same admission predicates as [the existing list](../../src/messaging/realm-queries.ts)
   for authorized filters, ordering, visibility, membership history, blocks,
   support roles, configured groups, relationship epochs and scope. Clear
   incompatible cursors when the filter, archive state or scope changes.
2. Supply a bounded live summary for the number of **active conversations
   with unread messages** and the requested minimized IDs. Show 99+ at
   100. A muted chat remains unread. Exclude archived and inaccessible
   threads. Return only fields needed for admission, label, photo and
   indicator. Never return hidden message bodies or inaccessible IDs.
3. Reuse native commit hints and an authorized projection. One bounded
   watch covers the entire rail, with no per-head message watches. Suspend
   hidden directory, search, history and transcript reads. Avoid concurrent
   duplicate data sources at host handoff. Test available connections during
   file uploads, media playback and reconnects.
4. Measure indexed unread existence checks and cursor access on large
   synthetic file-backed and hot realms. Avoid scans of retained message
   history, broad fan-out on send and network awaits in write locks.
   If a maintained index or counter is necessary, design and rehearse its
   additive migration, repair and reconciliation before enabling the count.
   Preserve migration identities through 017. No schema change is assumed.
5. On older servers, omit unsupported filters and global totals. Keep
   basic chat available. Revalidate minimized IDs on restore. Withhold
   private labels and photos that lack fresh authorization. A transient
   failure must never replace an unknown total with a false zero.

### 3. One active conversation

- Release transcript and people watches when minimizing. Keep bounded
  in-memory shortcut IDs, scroll anchors and draft references with the
  scoped owner. Reauthorize every restore and use an admitted message ID
  and offset to recover the position. If that message disappeared, use
  a safe admitted position without acknowledging unseen arrivals.
- Keep attachments, mentions, visibility and uncertain receipts tied
  to the original scope and destination. An interrupted send keeps its
  request ID. A dropped file is only staged for the current writable draft.
  Honor existing draft, file and byte limits.
- The [voice composer](../../src/components/messaging/voice-composer.tsx)
  currently owns unstaged recordings locally. Before a switch, stop capture
  and preserve a reviewable clip with the original draft or keep the person
  in review until they choose Attach or Discard. Stop a late microphone
  grant. Never hide a running microphone, auto-attach a clip or discard
  a recording during ordinary navigation.
- Only the foreground, visible, uncovered conversation can publish typing,
  accept drops or suppress its normal notifications. Stop activity before
  exit animation. Require a fresh [750 ms visible-end dwell](../../src/components/messaging/use-messaging-transcript.ts)
  after restoring. Respect manual read policy. An active mention may still
  sound under existing settings. Route through the existing alert provider.
- Notification actions open the active host or configured page after a
  fresh admission check. A page-less app can use a real authenticated
  shell path for the existing `?conversation=` link. Treat IDs as hints,
  handle a denied or removed thread, and do not reopen a consumed link
  on every render. Never navigate away from an unfinished form silently.
- Keep [quiet stream recovery](../backend/messaging/configuration.md#inbox-and-shared-items).
  Refresh authorized reads after temporary outages. Show a retry for a
  failed initial open and a clear decision for uncertain writes. A genuine
  denial clears protected content immediately.

### 4. Layout, focus and motion

Use a Zero Button, message icon, Tooltip and badge for the launcher.
FloatingButtonGroup supplies a command tray but leaves placement and
conversation state to its caller. Compose the desktop inbox with Zero
Popover, native overlay ownership and a ScrollArea. Place conversation
controls inside [their panel boundary](../../src/components/messaging/use-chat-popover.ts).
Use a nonmodal desktop window and a full-size owned Zero modal on phones.
Keep header and composer fixed within the panel. Let the transcript own
its scroll area. Switch on **available panel space** so a narrow window
inside a wide desktop never renders two compressed columns.

Use logical insets and safe areas once. The existing [keyboard fit](../../src/components/messaging/workspace-keyboard.ts)
handles measured visual viewport overlap. Avoid a second keyboard spacer.
Do not focus the composer or summon a phone keyboard on open. Support
rotation, pinch zoom, a multiline draft and host resizing. Keep 44px touch
targets, a visible focus ring, reduced motion, theme changes and forced
colors. Animate the panel from its anchor without a jump on handoff.
Restore focus to the triggering head or launcher when the prior trigger
is gone. A covering app modal owns focus and takes priority over chat.

## Implementation order and proof

The first change fixes settings in the existing workspace. Then qualify
the data contract, shared owner, floating surfaces and adoption in order.
Use the [workspace browser suite](../../src/components/messaging/messaging-workspace.browser.test.ts)
and real native services with synthetic users. These are **planned** checks.

| Pilot requirement | Release evidence |
| --- | --- |
| float-host | Exercise disabled, page-only, floating-only and combined apps. Move between routes with a dirty form. Confirm one owner under Strict Mode, no duplicate watches and no leftover subscriptions after logout. |
| float-inbox | Put the only unread group beyond row 50. Filter, archive, unarchive, mute, preview, search and mark read in another tab. Verify counts and old-server fallback. |
| float-heads | Minimize nine threads, activate overflow with keyboard and touch, restore in reverse order and close. Check duplicates, unread indicators, revoked photos and the underlying page position. |
| float-continuity | Switch during multiline editing, microphone permission, clip review, drag, upload, a call and a lost send acknowledgment. Recover only the correct draft and verify one committed send. |
| float-attention | Minimize immediately before dwell expiry. Cover the panel, blur, restore, send a normal message and a mention. Confirm no hidden read, extra sound or missed mute. Interrupt live reads and verify one catch-up. |
| float-privacy | Revoke membership, leave and rejoin, change role and switch accounts or tenants while reads are pending. Verify no stale text, count, attachment bytes, photos or unauthorized activity. |
| float-mobile | Check a narrow desktop panel, 320px phone, landscape, large text, theme switching, nested Escape and reduced motion. Exercise real iOS and Android keyboards in browser and installed modes. Record any unavailable device checks. |
| float-settings | Measure the existing and floating action columns as defined above. Cover missing optional rows, mobile fit, focus, long labels and switch placement. |

Finally verify package exports, typecheck both adoption examples and run
an installed-package upgrade with retained data. Document configuration,
supported fallbacks and any migrations in the canonical setup and upgrade
guides. Qualify release and app adoption separately.

## Planning record

This work follows the committed [Pilot continuity feature](../../pilot/features/chat-continuity.md)
and [chat research](../../pilot/research/chat-foundations.md). Pilot tracks the
`floating-chat` feature, work item B-floating-chat and its test references.
The settings alignment request is an additional acceptance requirement
from the owner. The owner opted out of screenshot approval. Release and
consumer deployment are separate operations.
