---
id: zero.work.chat-inbox
type: inventory
status: draft
owner: messaging
audience: [developer, agent]
visibility: internal
---

# Conversation list and shared items

[Working evidence](./index.md)

The native Zero workspace serves both narrow and wide layouts. A person should be able to find someone, open the right private chat, and retrieve something shared without leaving Messages. Keep the existing Guardian scope, notification policy, private attachment storage, and single AppProvider.

## Implementation and acceptance plan

1. **Browse.** Put Recent and People in the same scroll area. Reserve two compact lines for each recent chat. Use round identity pictures, presence when known, an unobtrusive group glyph, the last message, a local time or day and a high contrast unread count. Keep archive, history and new chat in the header. Scroll across 55 chats in both directions with a retained draft and a stable visible row. Exercise keyboard focus, phone Back, archive switching, local filtering, live moves, errors and access loss. Keep at most two adjacent authorized batches live. Recover transient failures using the existing stream retry. Never mark a failed list as empty.
2. **Open someone.** Use the scoped directory or accepted contacts. Omit current direct peers already shown. Browsing makes no conversations. Explicit activation may create a direct or reopen the most recently active exact pair inside the current relationship. Test simultaneous opens, both pair orders, retained duplicates, uncertainty, archived chats, blocked contacts, older servers and portal restrictions.
3. **Inspect.** An independent row button opens a last-message preview without selecting or acknowledging the chat. Put the same personal mute in the row menu and conversation settings when alerts are configured. Verify receipt and unread stability, preference isolation and focus return.
4. **Share.** Drop files on the active writable conversation to stage an unsent draft through the native upload pipeline. Reject changed destinations, unsupported files and unavailable drafts. Preserve private notes. Use a separate authorized window for shared images, video, other files, links and email addresses. Check older results, media filters, edits, deletion, participant withdrawal, no automatic external visits and closed preview cleanup.
5. **Fit and finish.** Fit all eight reactions in one desktop strip and two rows of large touch targets. Keep edit and remove distinct and preserve confirmation. Check the picker at 320px, including the selected state. Match all bubble corners, remove the square textarea focus edge, keep the rounded composer focus visible, and bound conversation panels at large theme radii. Use Zero controls and tooltips with touch, pointer and keyboard. Exercise small and large radii, 320px layouts, a 22px theme, dark mode and forced colors.
6. **Upgrade.** Keep existing requests compatible. Use additive indexes 016 and 017 after 015. Rehearse on synthetic retained records, verify the bundled realm and installed package, document the update, and leave consumer deployment separate.

The existing Pilot conversation and continuity records cover the original workspace. This extension tracks the subsequent review and implementation, with no change to those original approvals.

## Live recovery

Treat the connection symptom as a release check alongside the visual review. Trace a committed change from the private messaging realm through its authorized snapshot and the SDK to the inbox and open transcript. Hold a quiet connection across its normal renewal, including through loopback forwarding. Interrupt a retryable read, commit while disconnected, and verify that both views catch up without manual refresh, duplicate records, writes or delivery sounds. Keep clean renewal distinct from an actual failure. Close stale previews and recheck grants on interruption. Confirm access denial clears the protected view. No polling or independent client.

## Qualification in the 2.17.0 checkout

The framework change uses the existing MessagingWorkspace, native Button, Tooltip, Popover, Switch, ScrollArea and attachment pipeline. This keeps the original authorization and read boundaries. Directory and shared-item requests require the matching server capability. No app-owned service, separate subscription client or shared public media URL is required.

- The native realm, managed integration, portal, migration, response and build-plugin suites passed 62 cases. The populated v15 fixture exercises retained directs, receipts and shared candidates through private migrations 016 and 017.
- The focused component and client run passed 126 cases. It includes delayed access refusal, cancellation during the first read, the live window boundary, attachment authorization and private avatar withdrawal.
- Chromium exercised 29 workspace cases and two additional foreground and background window cases across focused runs. Checks cover 55 conversations in both directions, mobile return, quiet reads, muted preview, shared media, drag and drop, large theme radii, touch reactions and keyboard space.
- With Bun 1.4.4 and synthetic loopback traffic, an idle connection previously dropped before its 20-second renewal. Both the direct and forwarded routes reached normal renewal with the keepalive. The browser test then interrupted both list and transcript reads with a 503. One peer message appeared once in each view, the local draft stayed intact and the browser submitted no message.
- These checks use synthetic data. Physical phones, consumer proxy behavior, app-specific policies and production cutover remain separate checks.
