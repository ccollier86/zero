---
id: zero.frontend.messaging.workspace
type: reference
audience: [developer, agent, maintainer]
owner: messaging
status: draft
visibility: internal
system: messaging
feature: managed-workspace
maturity: experimental
applies_to: ["2.15.0", "2.15.1", "2.15.2", "2.16.0", "2.16.1", "2.17.0", "2.18.0"]
---

# Native Messaging Workspace

[Messaging components](./index.md) · [Backend configuration](../../backend/messaging/configuration.md) · [Integration status](../../backend/messaging/index.md)

`MessagingWorkspace` assembles the existing conversation sidebar, transcript,
composer, identity/presence, typing, menus and shared confirmations over
`client.messaging`. It belongs **inside the existing AppShell**. It does not
create a second application sidebar, authenticate a second client, copy the
theme, expose private tables or require fabricated row-change events.

For a new integration, see [Ordinary integration](#ordinary-integration).
For an existing deployment, follow the [upgrade checklist](#upgrading-an-existing-chat-app).

Optional [notification sounds and quiet active conversations](../notifications/sounds.md)
are owned by AppProvider's shared feedback policy. The native workspace registers
its real visible transcript, not a per-row audio player or a second Sync client.
This does not change the chosen read policy or native unread/notification receipts.

## Mention someone

Type `@` at a word boundary in a direct conversation or group. The picker
filters the current authorized participants by display name. Choose with
touch, click or arrow keys and Enter. Escape dismisses the picker. Selecting
a name inserts a highlighted mention when sent. Pasted names remain plain
text. The picker requires a current, eligible participant list, a writable
conversation and the server's [mention capability](../../backend/messaging/configuration.md#participant-mentions).
It stays out of staff notes, support, assistant and historical surfaces.

With [personal alerts](../notifications/sounds.md) enabled, open
**Conversation options** to mute this conversation or another participant
across chats. A direct header can show how long a contact has been Away
when a fresh Guardian observation is available. It measures confirmed time
in that status and updates with the server’s checkpoints. No last-activity
timestamp or inferred read time is shown.

## Ordinary Integration

Enable the [native backend](../../backend/messaging/configuration.md) in the
application configuration. A simple peer/team deployment can select
`messaging: { directory: 'everyone', support: false }`. Select `contacts` instead
when ordinary new conversations require accepted contact requests. Preserve the
existing Guardian, private Fabric and Storage configuration. Named assistants
additionally require the configured AI service and Torrent executor.

Use the application's **one common auth-enabled AppProvider**, ordinary Zero
styles and router. Enable `auth.presence.enabled` when availability rings are
wanted. The provider supplies the existing ephemeral client as well as Sync;
applications must not construct another typing connection. An SDK deliberately
configured with `autoConnect: false` still requires its owner to connect it.

```tsx
import { MessagingWorkspace } from '@zero/framework/messaging';

// Inside the existing AppProvider/AppShell. Its parent must have a bounded
// height and min-height: 0 so the transcript, not the document, scrolls.
export function MessagesPage() {
  return <div className="h-full min-h-0">
    <MessagingWorkspace avatarShape="circle" />
  </div>;
}
```

The identical component family is available from
`@zero/framework/components/messaging`, the root and `/react` facades. Import
native transport types from `@zero/framework/messaging/client`; server composition
belongs to `@zero/framework/messaging/server`, not a browser bundle.

Single tenancy selects the app's private messaging Fabric database. Multi
tenancy selects the current Guardian organization's private database. Do not
pass a tenant ID from a URL, selector, participant record or search field.

## Floating chat

Since Zero 2.18.0 a signed-in app can put one `MessagingHost` inside the
existing authenticated AppProvider, above the changing route content.
Keep it mounted while navigating. The standalone workspace remains a
page-only option. The launcher is opt-in and stays out of anonymous support
and the restricted member portal.

**Without a Messages route**, wrap the current shell once.

```tsx
import type { ReactNode } from 'react';
import { MessagingHost } from '@zero/framework/messaging';

export function WithChat({ children }: { children: ReactNode }) {
  return <MessagingHost>{children}</MessagingHost>;
}
```

The round button opens Chats. Expand uses a managed full-screen workspace
when there is no route. On phones chat already occupies the screen.
Use `bottomOffset="4rem"` to clear a persistent bottom bar. The host adds
the safe-area inset. Keep the host outside clipping and transformed
containers and use a theme ancestor shared by the shell and the dialog host.

**With a Messages route**, render one outlet in that route in place of
`MessagingWorkspace`. The router still owns navigation and form guards.

```tsx
import type { ReactNode } from 'react';
import { MessagingHost, MessagingPage } from '@zero/framework/messaging';

export function ChatShell({ children, navigate, target }: {
  children: ReactNode;
  navigate: (path: string) => unknown;
  target?: string;
}) {
  return <MessagingHost conversationId={target} onOpenPage={id =>
    navigate(id ? '/messages?conversation=' + encodeURIComponent(id) : '/messages')}>
    {children}
  </MessagingHost>;
}

export function MessagesRoute() {
  return <MessagingPage />;
}
```

Use your app's path and a height-bounded outlet. The launcher withdraws
when the outlet mounts. A declined navigation leaves the current panel
and draft intact. Pass the current conversation query parameter as
`target` and clear it when the URL changes. The host consumes a changed
hint once. Inside the host, `useMessagingLauncher()` exposes `openInbox()`
and `openConversation(id)` for app commands. Every target goes through a
fresh native admission. Supply the existing `calls`, `participantActions`
and `headerActions` to the host to keep them across views. Keep call
transport and outcomes in the app's calling integration.

### What survives switching views

- Minimize keeps a shortcut. Close removes it. Back returns to the previous
  inbox filter and scroll position. None of these actions leaves or archives
  the chat. Eight shortcuts fit in memory. Overflow lists the ones that
  do not fit on screen. Right-click, hold or press Shift+F10 for actions.
- The current host retains drafts, private stages and pending send receipts.
  It remembers up to 32 reading positions, with a bounded range read on
  return to older messages. Losing a shortcut leaves the draft intact.
  Minimizing releases the microphone. Review or delete the clip before
  sending. Clips and uploads share the workspace's file and byte limits.
- Work is memory-only. Signing out, replacing authority, disabling the host
  or unloading it retires that state. A document unload can warn about
  unfinished work. Keep the host mounted across router navigation and guard
  any app action that intentionally destroys it. Resolve an uncertain send
  with **Check send result** before retrying.
- The badge counts unread chats, including muted ones. A preview, minimized
  chat or covered panel does not acknowledge new messages. The existing
  [alert policy](../../guides/chat-alerts.md) applies. Set
  `auth.presence.enabled` to true and pass the signed-in `userId` with the
  AppShell user for native status rings and switching.
- [Server filters](../../backend/messaging/configuration.md#floating-inbox)
  cover the full admitted inbox. The search field still filters loaded
  chats and eligible people. Use conversation search for message history.
  On older servers only currently admitted list rows can supply shortcuts.
  Counts and the filter strip stay hidden.

## Browse the inbox

Since 2.17.0, scroll in either direction through **Recent**. The workspace
holds at most two adjacent live batches of 25 chats. It keeps a visible row
in place when moving between them. Use the header to switch to archived
chats, revisit past groups or start a conversation when available. Hover or
focus icon controls for Zero tooltips. A group badge sits on the avatar.
Times are local, with a day label for older conversations.

- Select a row to open it. Use its **Preview and options** button to inspect
  the latest admitted summary without opening the transcript or changing
  read state. **Mute conversation** here and in conversation settings uses
  the same personal preference. It requires the native notification service
  and AppProvider sound preferences. [Enable alerts](../../guides/chat-alerts.md)
  to show it. Muting leaves the conversation and unread history intact.
- **People** appears below recent chats or while searching in the active
  native inbox. It shows up to 50 admitted directory results or accepted
  contacts from the first contact batch, excluding yourself and visible
  direct peers. Search queries up to 100 characters filter the directory
  by name or the loaded contacts locally. Use **New conversation** to page
  through additional choices. Viewing a name creates nothing. Selecting it
  reopens the most recently active eligible direct chat or starts a new one.
  Archived chats and chats from a previous relationship stay separate.
- The sidebar filters loaded names and previews. Use the range controls
  when filtering a long inbox. For a full conversation, use the separate
  [message search](#finding-messages-and-returning-to-the-latest) inside the open chat.
- Open **Conversation settings** and choose **Shared items**. Filter Media
  by image or video. The Files section includes voice notes. Links and Emails show
  recognized web addresses and email addresses. Browse older ranges even
  when a filter has no results in the current range. Private previews load
  on request. Opening this panel does not contact external sites, advance
  the transcript or disclose private notes or gaps in membership.
- Drop files on the writable conversation to stage them with the existing
  attachment controls. Check the destination and choose Send. A changed
  destination, disabled uploads or an active recording prevents the drop.
  The same file limits and private storage rules apply.
- **Message options** offers a single reaction strip on desktop and larger
  choices in two rows on touch screens. Your own messages also have edit
  and remove actions. Composer focus follows the entire rounded outline.
  Sent and received bubbles use the same theme radius on all four corners.

Temporary live read failures recover in the background. The last admitted
chat list stays usable while the SDK reconnects. A private shared preview
closes on interruption and needs a fresh authorized read. Access loss and
uncertain writes still require attention. Do not resend a message with a new
request ID just because a connection was interrupted.

## Upgrading an existing chat app

**Upgrading to 2.17.0** requires [private indexes 016 and 017](../../backend/messaging/configuration.md#messaging-realm-upgrade-after-2141).
Rebuild server, actors, client and styles. A standard workspace gets the
new layout automatically. People and Shared items depend on new server
capabilities. Older servers and restricted portal clients omit them.
Verify an existing pair reopens, an unread preview stays unread, and a
quiet chat receives messages after a network interruption. Check your
proxy allows streaming and leaves idle connections open through renewal.


**Upgrading from 2.15.x to 2.16.x** requires [private migration 015](../../backend/messaging/configuration.md#messaging-realm-upgrade-after-2141).
Follow the [presence, mentions and alerts checklist](../../guides/chat-alerts.md)
to enable sounds, toasts, synced preferences and the footer status menu.

**Required for 2.14.1 → 2.15.x.** Follow the [server rollout and recovery
steps](../../backend/messaging/configuration.md#messaging-realm-upgrade-after-2141)
before enabling the updated browser client. A standard `MessagingWorkspace`
keeps its AppProvider, Guardian configuration, private storage and existing
read policy. Rebuild with the matching SDK and Zero styles. No new chat
provider, database name or keyboard library is required.

**Already on 2.15.0 or 2.15.1?** Version 2.15.2 needs no further database change.
Update the server and browser together. The managed workspace uses the
current user's capabilities. Clients since 2.15.1 keep ordinary chat, search
and **New conversation** available when an older server omits the group
shortcut flag. They skip assistant discovery when assistants are unavailable.

| App feature | What to check |
| --- | --- |
| A custom SDK adapter or test double | Implement the [new client methods](../../guides/upgrade.md#zero-2150-chat-and-mobile-update). The Past groups view also needs `watchHistoryPeriods` and `watchHistoryMessages`. Use `watchReadTime` for live consent withdrawal. Keep the server's capability checks. |
| A proxy or route allowlist | Forward authenticated `/api/messaging/history-periods` and its children, conversation `read-sharing` and message `read-time` routes. Preserve `historyPeriodId` on private file requests. Keep live event streams unbuffered and out of shared caches. |
| Phone layout overrides | Keep a bounded workspace with `min-height: 0`. Review duplicate keyboard spacers, forced scrolling, fixed heights and safe-area padding. Test [sign-in](../guardian/auth-primitives.md), the sidebar and [keyboard](#mobile-keyboard) on real phones before retiring overrides. Preserve pinch zoom. |
| Media restrictions | Verify private uploads and downloads. Check that the app's content policy allows the local `blob:` previews it uses. Voice recording needs a secure context, browser recording support and microphone permission. Test the denied path too. |
| Audio or video calls | [Call controls](#audio-and-video-call-integrations) are optional. The app supplies authorized actions and call state. No provider is connected by updating Zero. |

### Theming the workspace

In 2.15.2 the workspace takes its colors and sizing from the surrounding
[Zero theme](../design-system/foundation-next.md). AppShell supplies a
theme boundary by default. For a standalone workspace use the same
boundary and matching Zero styles. Set overrides on that boundary so
the resolved aliases reach open menus as well as the transcript.

| To change | Use |
| --- | --- |
| Outgoing text, voice notes and Send | Pair `--zero-theme-primary-fill` with `--zero-theme-primary-foreground`. Incoming voice labels and waveforms use the card foreground. |
| Composer and timestamps | Use `--zero-type-input-size`, `--zero-type-input-leading` and `--zero-type-caption-size`. Mobile text entry keeps a 16 CSS pixel minimum. |
| Bubble corners, menu spacing and touch targets | Set `--zero-theme-radius-surface`, the menu row padding roles and `--zero-theme-hit-target-min`. The main phone controls retain at least 44 CSS pixels. |
| Participant photos and initials | Set `avatarShape` on `MessagingWorkspace`. The same choice applies in member lists and group pickers. The default is a circle. |
| Motion | A zero fast duration makes Jump to latest instant. The recording meter uses the instant duration. The operating system's reduced-motion setting takes priority. |

Check a pale primary fill with dark text, light and dark mode, and enlarged
type while a menu is open. Test actual contrast for the selected palette.
Safe areas, viewport limits, the waveform and other functional geometry
still follow the available space and the device.

### Enabling more features

Keep the existing directory, relationship rules and group history policy
when adding an optional integration. **Portal mode changes access.** It
restricts ordinary members to authorized support destinations. Existing
peer messages remain stored but those members lose peer access. To keep
ordinary chats alongside support, configure [support](../../backend/messaging/configuration.md#support-compatibility-and-review)
without switching members into portal mode. Test as an existing member
and an operator. Check both allowed and denied actions after a fresh login.

### Checks before reopening chat

- Open an existing direct conversation. Start a group and confirm the
  direct history and files stay private. Repeat with the same active group
  and confirm it reopens. Previously inactive members gain no past access.
  Check that a full group hides the add-member picker while retaining
  ownership controls, then confirm the picker returns when a member leaves.
- For an ordinary group, test voluntary departure, readmission and owner
  removal. Check search and files as well as the timeline. A returning user
  can read the earlier visit in Past groups and new messages after rejoining.
  Content from the absence stays hidden. Sequence gaps can reveal counts.
- Direct read sharing starts off. Verify that old read positions create no
  timestamps, both participants must opt in for new messages, and withdrawal
  clears an open read time.
- On a phone, open and dismiss the keyboard, rotate with a multiline draft,
  then send while a typing indicator is visible. Check both the input and
  Send button. Confirm a reader scrolled into history keeps their place.

## Default Behavior

This is the participation workspace, not a messaging configuration editor.
The proposed [single AppShell management view](../../_work/messaging-administration-experience.md)
is separate planned work; rendering the current workspace does not provide
administrative group policies or grant transcript access to administrators.

### Private Avatar Lifecycle

Zero 2.11.1 lets this same
workspace display private Guardian photos without a `participantFor` override
or a second auth client. Configure the server-side
[viewer-to-subject read policy](../../backend/guardian/avatars.md#viewer-to-subject-private-read-policy)
for an application whose photo audience is narrower than Guardian's legacy
active-account/organization directory. Photo admission and DM initiation remain
separate: a current housemate can have a group photo without becoming a direct
recipient. The UI is not the authorization boundary.

Admitted `privateAvatar: { revision, asset }` metadata is rendered through
authenticated `client.userAvatar.deliver()` and locally owned blob URLs, never
an image-element request to an arbitrary private/provider path. Contact picker,
participant roster, headers, conversation previews and message identities all
use the native Avatar fallback. Null/removed/denied private metadata masks any
retained inline/public photo; unavailable bytes show initials.

The native directory/people watches replace full admitted metadata, including
replacement/removal from another session with no conversation revision change.
The preview is keyed to the current authorization scope, subject, revision and
asset; it is not a user-ID cache. Projection retirement, account or tenant
switch, sign-out and unmount cancel reads and revoke object URLs. A late body
or stale list/people reply cannot restore the old account's photo. A held asset
URL still has to pass live server policy if requested again.

For custom components, `useUserAvatarPresentation(subjectId, presentation)` is
available from `@zero/framework` and `/react`. It consumes an already authorized
projection in the existing provider; it does not grant directory access.
External/custom facades may omit `privateAvatar`, `watchDirectory` and
`watchPeople`; the previous public-photo/one-shot behavior remains available.
Anonymous support identities do not borrow a surrounding Guardian session.

This is the 2.11.1 native contract. Check the
[release qualification record](../../_work/private-chat-avatars-qualification.md)
and its external receipt before adopting a particular archive. Real native
browser delivery, cross-session replacement/removal and account-switch checks
are separate evidence from no-file React ownership tests; a version string or
API reference does not prove the exact archive's Linux/updater qualification.

### Conversation timeline

The Zero 2.15.0 timeline keeps
the existing application provider. [Group reuse](#starting-a-separate-group)
also requires the matching server and messaging realm migration 012.

- The managed timeline uses the reader's local calendar after hydration.
  Centered dividers show **Today**, **Yesterday** or a localized date. Labels
  refresh at local midnight and when the page becomes visible again. The
  initial server and browser render default to UTC. Standalone bubbles
  follow the viewer zone and accept an explicit `formatTime` override.
- The inbox uses the same day labels. Consecutive messages from the same
  author within five minutes share a heading. After four messages, the name
  and image repeat so the sender stays identifiable in a long exchange.
  A day change, author kind, visibility change, sequence gap or
  removal starts a new group. Each message keeps its author label for
  assistive technology, its own actions and its scroll anchor.
- Activate a time with a tap, click, Enter or Space to inspect the full
  date, time and zone. A touch or pen hold on message text also opens the
  details. Movement or scrolling cancels the hold. Escape dismisses the
  popover. **Saved by server** confirms acceptance only. A separate
  [read time](#sharing-read-times) can appear in direct chats.
- On narrow panels the header and composer take less space. The message
  field grows within a height limit on browsers with content sizing.
  Changes to transcript height keep the end in view for a reader already
  there and preserve the visible anchor for someone reading history. Typing
  stays scoped to the active conversation and respects reduced motion.

To enable avatar controls, pass `participantActions` to `MessagingWorkspace`.
The callback receives the displayed participant and current conversation ID
for the direct header and incoming groups from current participants. Return `null` for people
without actions. The default avatar has no action. Keep custom avatar images
noninteractive because the trigger is a button. The inbox row still opens
the conversation. Standalone headers and bubbles accept `avatarActions`.

```tsx
<MessagingWorkspace
  participantActions={(person, conversationId) =>
    person.kind === 'user' ? (
      <button type="button" onClick={() => openProfile(person.id, conversationId)}>
        View profile
      </button>
    ) : null
  }
/>
```

Here `openProfile` belongs to the application. Recheck current access in its
service before showing private information or applying changes. The renderer
can run many times and should only return controls. The avatar popover opens
on activation or hold. Closing it restores focus to the trigger. Neither the
popover nor the timeline stores an additional identity or permission record.

### Sharing read times

With the [required direct receipt policy](../../backend/messaging/configuration.md#direct-read-times),
the workspace hides the preference. A single check means accepted. A double
check appears on both copies of the same eligible message while a current
authorized page contains the recipient's acknowledgment. On incoming messages
the label is **Read by you**. Open details for its local time. An edit has
no revision-specific acknowledgment, so the double check clears.
The visible-end and manual cursor policies still control when to acknowledge.
Both full and floating chat use the same rules.

By default, each person can enable **Conversation options → Share read times** in a
direct chat. Both switches start off. When both people opt in, open the
time on one of your new messages to see when the server acknowledged the
recipient's read position. The workspace uses the existing visible-end
or manual read policy. It never estimates a time from presence, delivery
or an unread count. Older, changed or unavailable messages can have no
time. Either person can stop sharing. Turning it on again only covers new
messages. An open message detail can receive an acknowledgment while you
look at it. Blocking or withdrawing consent clears the displayed time.
Leaving the tab closes the watch and returning rechecks it.
See [server evidence and retention](../../backend/messaging/configuration.md#direct-read-times).

### App commands and rows after messages

Use a build that exports `MessagingWorkspaceExtensions` from
`@zero/framework/messaging`. These optional props share the same signed-in
direct and group composer on the full page and in the floating host.
An app action can consume a command before ordinary text is sent.

```tsx
import { MessagingHost, type MessagingWorkspaceExtensions } from '@zero/framework/messaging'

const extensions: MessagingWorkspaceExtensions = {
  async onPlainTextSubmit({ conversation, text, requestId, signal }) {
    if (!text.startsWith('/lookup ')) return 'pass'
    await submitLookup({ conversationId: conversation.id, text, requestId, signal })
    return 'handled'
  },
  renderAfterMessage({ conversation, message, prefill }) {
    return <AuthorizedResult conversationId={conversation.id} messageId={message.id}
      onUseAgain={() => prefill('/lookup ')} />
  },
}

<MessagingHost {...extensions}>{children}</MessagingHost>
```

Here `submitLookup` and `AuthorizedResult` belong to the application. Send the
command to an authenticated endpoint. Check current scope, membership and
permissions on the server and deduplicate with the supplied request ID.
Return `'handled'` only after acceptance. Return `'pass'` only for text meant
to enter the ordinary chat. A failure, cancellation, invalid decision or
retired conversation never automatically forwards the command. Keep an
unchanged failed draft for an explicit retry with the same request ID.
The draft stays plain text until cleared or resolved. Its mention and
attachment controls stay unavailable. Authorize result access separately.

Return null for unrelated messages. Render only authorized data, key any
local cache to the current account and conversation, and remove it on access
loss. A custom row is presentation. It does not create a durable message,
advance a cursor or grant access. The handler covers plain text only.
Selected mentions, files, voice, staff notes, assistant and support threads
are outside this interception path. Do not use it as a server-side filter.

`prefill(text)` uses the current empty editable draft. It returns false if
the selection changed or a draft is occupied. It never sends a request.
Inside the host, `useMessagingLauncher().prefill(text)` targets the
currently open conversation. For actions on a particular result use its
row callback so a stale action cannot edit a newly selected conversation.

### Finding messages and returning to the latest

**Conversation options → Search messages** uses the conversation's authorized
full-text search, including history outside the currently rendered page.
A search shows up to 12 matches and highlights a matching word when it
can identify a literal prefix. Select a match to see up to four earlier
and four later messages. **Back to results** restores focus to the match
if it still exists. Closing the popover returns to the original transcript
position. The visible results or context use one live message page. An edit
or deletion can remove a result even outside the loaded transcript. If the
selected match changes, retry the search to see current results.
Opening settings suspends automatic visible-end read confirmation. Search
responses from a previous admission or selection are discarded.

When a reader scrolls up, the down arrow returns to the latest message.
An arrival shows an alert near the top with a count of newly admitted
messages from others. A held page shows a generic alert when the count is
uncertain. The jump uses the existing `use-stick-to-bottom` spring and yields
to user input. Reduced motion uses an immediate jump. Changes to the visible
viewport and media dimensions preserve the current message anchor.

### Mobile keyboard

Opening a conversation leaves the keyboard closed until the reader taps
the message field. Give the workspace a bounded height and let the shell
handle safe areas. Avoid adding a second keyboard spacer or scrolling the
document to reveal the composer.

While the field is focused, the workspace measures how much of the chat
extends below the visual viewport. A host that already fits receives no
extra inset. The workspace follows browser panning and changes to its
container, and leaves pinch zoom under the reader's control. In short
landscape panes, multiline drafts scroll inside the field. If a typing
indicator or notice would cover the controls, only the footer scrolls.

Tapping **Send** from the field or pressing Enter keeps the caret in the
composer. During the request the pending draft stays locked against edits
and duplicate sends. An unconfirmed result still requires reconciliation.

### Sharing and voice notes

Use **Attach files** (the plus button) to choose photos and videos or other
files. Browsers exposing capture hints also offer **Take photo** and
**Record video**. The device controls the actual picker. Unsupported formats
are rejected. The existing private attachment limits and visibility apply.
Open an image, video or audio message to load its private bytes. Ordinary
files and unsupported playback retain a download action. No public media URL
or app storage permission is needed. In the inbox, a message containing
only files shows an attachment label or count without loading their names.

On supported secure contexts the empty composer and the plus menu offer
**Record voice message**. Only activation requests microphone permission.
A timer and input meter show capture in progress. Stop or reach the
five-minute limit to review a local recording. Delete discards it without
uploading. **Attach voice message** stages the file. **Send** publishes the
message after upload. Disabling typing publication leaves recording available.
A microphone interruption, pane or conversation change, loss of access, or
an oversized recording cancels capture. The capture format is negotiated
from WebM, MP4 and Ogg audio.

The player uses Zero's media controls. Where the browser can sample the
playing stream it displays the measured waveform. A duration or seek
position may appear only after the browser learns the media length.
Escape cancels a pending microphone request and returns focus to its
trigger. After recording, keyboard focus starts on Play. Hiding the tab
pauses an unsent local preview. Private playback releases its temporary
URL and requests authorized bytes again on the next play.
The standalone `MessagingComposer` accepts an optional `onRecord` callback
for an application-owned recording action. The managed workspace supplies
capture and review automatically.

### Starting a separate group

From a one-on-one conversation choose **Conversation options → Start a
group**. The two current participants are included. Choose at least one
additional user, optionally give a new group a name, and select **Open
group**. The original thread keeps its history, private files and draft.
An identical active ordinary group reopens with its existing title. Otherwise
a new group opens empty with its own inbox entry. Members can reopen it from
Messages. The normal group ownership, transfer and leave controls apply.
The shortcut is absent for direct-only policy, unavailable capacity,
archived conversations and portal or support threads.

Since 2.15.1 the shortcut requires `capabilities().reuseMatchingGroup === true`.
The shortcut calls [the group creation API](../../backend/messaging/configuration.md#matching-an-existing-group)
with `reuseMatchingGroup: true`. The ordinary **New conversation** path
continues to allow distinct groups. Deploy compatible client and server
versions together. The 2.14.1 server rejects the additional input field.

### Past groups

After leaving an ordinary group, choose **Past groups** in the Messages
header. Pick a departure to read or search the conversation through that
date and download retained private files. Each visit is read-only. If a
message changes after you leave, its content disappears from an open
historical page or search. This view receives no new group messages. If an
owner adds you back to the same group, new messages appear in your inbox.
Earlier visits remain in Past groups. Messages from the time you were away
stay hidden. If the owner removes you, earlier visits to that group are
revoked too. See [membership and file access](../../backend/messaging/configuration.md#voluntary-departures-and-readmission).

### Audio and video call integrations

Supply `MessagingWorkspace.calls` to opt in per direct or group conversation.
Return only actions the app supports. A missing callback leaves that icon
out. The integration must authorize each launch against current membership
and cancel outstanding work when its signal aborts. It owns transport,
device permission, call records and consistency across sessions.

```tsx
import { MessagingWorkspace, type MessagingCalls } from '@zero/framework/messaging';

export function Inbox({ callsById }: {
  callsById: ReadonlyMap<string, MessagingCalls>;
}) {
  return <MessagingWorkspace calls={conversation => callsById.get(conversation.id)} />;
}
```

Each entry may provide `audio(conversationId, signal)`,
`video(conversationId, signal)` and a reactive `current` value. For example,
`{ conversationId, kind: 'video', status: 'ended', durationSeconds: 87 }`
displays **Video call ended · 1:27**. Update the projection when the provider
reports a change. Omit unknown durations. Missed calls show no connected
duration. Ongoing calls and pending launches disable duplicate starts.
If the provider reports a call ending before the launch promise settles,
the header keeps the reported outcome. A resolved callback alone does not
prove connection. A launch failure without a new provider status shows
an unconfirmed outcome. Status belongs only to its matching conversation and
is independent of message text, typing and read state.

### Existing Workspace Behavior

- The [scrolling inbox](#browse-the-inbox) uses authorized keyset cursors.
  Headless clients retain single-page navigation through
  `moreConversations()` and `previousConversations()`.
- New conversation opens the current admitted directory, paged in batches of
  50 with bounded search. One selected user starts a direct conversation;
  several start a group. Named assistants are listed separately. Contact
  requests and incoming accept/decline controls use the native facade and live
  contact projection. The server, not a partly loaded contact page, decides
  whether initiation is permitted.
- Conversation options expose applicable rename/archive/restore, membership,
  ownership transfer and leave controls. Configured groups explain their
  Guardian-managed membership instead of offering misleading manual controls.
  Direct conversations cannot be silently expanded into groups. Staff support
  participants receive take-ownership/return-to-triage/assistant actions; these
  controls do not themselves grant staff membership.
- Messages retain stable keys and unchanged object identity as live snapshots
  arrive. An edit/reaction does not blank or restart the transcript. Older
  history prepends without moving the reader's anchor. A reader following the
  end follows new messages; an older reader gets a jump-to-latest affordance.
  Only newly appended rows receive a short opacity/translate entry using the
  shared `--zero-theme-duration-fast` and `--zero-theme-ease-enter` roles. Initial
  history and older backfill do not replay that entry; reduced motion disables it.
- Message options use the shared Popover for reactions and author-only editing;
  removal uses the shared modal manager and preserves the server's tombstone.
  Revision checks remain authoritative. Authored content is escaped plain text,
  not untrusted HTML. Provider/channel edits remain subject to backend capability
  checks; a web edit is not advertised as recalling a remote delivery.
- Real private uploads perform checksum → allocation → binary upload → ready
  acknowledgment → message attachment. Failed/unfinished files block send.
  Downloads resolve through the native conversation facade, never a public
  Storage URL or drive-wide grant. No synthetic percentage implies bytes were
  accepted.
- Human typing/uploading uses the existing canonical ephemeral channel, actual
  operation state, TTL and lifecycle fences. It never transmits draft text or
  queues activity offline. AI work is not inferred from a typing timer.
- Lists/headers bind fresh Guardian presence once through the provider. Human
  avatars use a shape-matched perimeter by default, including square/rounded
  avatars. A group, assistant or visitor is not assigned a fake human status.

Configured support adds “Talk to a person” and, when admitted, “Ask the support
assistant” to new conversations. A customer in an assistant-owned support chat
can request a human from its header. The same conversation/history is retained;
the waiting/assigned label reflects canonical ownership, not invented staff
presence or proof anyone read the request.

Admitted staff receive an “Open support queue” sidebar action. Its bounded live
pages filter waiting/AI/assigned requests and expose only content-free metadata.
An explicit claim joins the conversation; taking an already human-owned request
uses the shared confirmation manager. Unknown claims/handoffs retain the same
pending-command reconciliation UI as other management changes. The queue opens
one scoped stream while displayed and releases it on departure; it does not
subscribe once per request or expose private notes. The separate
[native website widget](../../backend/messaging/website-support.md) serves
visitors; neither surface is a priority/SLA queue. Requests are indexed oldest-first.

The current assigned human can resolve/reopen a support request from conversation
options. Retained messages remain and both transitions fence older AI work.
Eligible owners/staff get a live Review control with retained attempt details,
explicit dismiss/retry confirmations and original-key unknown-result recovery.
Customers do not receive the review count/drafts. Actual current job state drives
queued/thinking/responding assistant activity; no timer invents model progress.
Ordinary peer chats show Review only when the current sender has an unresolved
native-notification alert (or its review is open). That surface cannot inspect
another sender's work, read provider drafts or resend an uncertain effect.

## Optional Member Portal Panel

The [authenticated portal option](../../backend/messaging/portal.md), available
starting with qualified `2.9.0` and not in the `2.8.0` archive, adapts this
same organism using server capabilities. `capabilities.portal` means the current
member is support-only, not that the app should trust a client-side role test.
`supportInboxes` indicates named destinations are configured.

Members get an always-labeled **New message** action with approved team inboxes
and loading, empty, interrupted-change and retry states. No people search,
contacts, group creation, conversation-management or operator review controls
are exposed. Admitted operators retain the existing panel and receive a native
inbox Select in the staff queue. Each inbox/owner filter change resets keyset
pagination and cancels the previous subscription. The server still checks every
operation; hiding controls is not the access boundary.

An explicit queue retry reloads both the inbox choices and the live queue. If
the refreshed choices withdraw the selected inbox, the filter returns to **All
admitted inboxes** and resets pagination instead of leaving a blank Select.
Loading and destination failures remain visible and retryable. Access is still
checked server-side for every queue request and conversation operation.

After portal enablement, retained operator peer history can remain readable
even when its ordinary members are no longer peer-message recipients. A new
send into that thread is rejected with a clear team-inbox direction; the draft
is retained. This is a known rejection, not an uncertain send or permission to
retry automatically through another route.

Compose the workspace into the app's existing role-specific pages/AppShells.
Account invitations/registration, navigation and domain-specific relationship
rules remain in Guardian/the app, not a duplicated portal user model. Existing
files, live replies, presence, typing, sound suppression and scoped notifications
use their original native services and design-token components.

New-chat, member and message menus reuse Zero Popover, magnetic directory
highlight, ScrollArea/PopoverViewport, buttons, inputs, avatars and modal
confirmations. Overflow is bounded on narrow screens; a short member list does
not reserve an empty fixed-height panel. Color/surface/border/text roles inherit
the selected theme. This workspace introduces no parallel light/dark theme.

## Read Position Is Not Selection Or Presence

The default `readPolicy="visible-end"` acknowledges the latest **displayed**
sequence after the end sentinel is fully in the scroll pane and browser
viewport, the document is visible and focused, and a 750ms dwell completes.
Focus, visibility, scrolling, resizing, selection changes and unmount interrupt
or recheck that observation. Opening a list, fetching history, seeing presence
or receiving a server message never by itself advances the cursor.

A focus transition is rechecked on the next animation frame because browser
focus getters can lag the event. A later blur cancels that frame. Trusted
pointer/keyboard activity can recover a missed focus event, but only when actual
focus, visibility and viewport checks succeed and a fresh full dwell completes.
Synthetic input and idle timers cannot reopen a blur fence. Ordinary typing
after focus is admitted does not continually restart the dwell.

This is a defined presentation policy, **not proof a person comprehended a
message**. It does not assert the other participant read it. Own messages display
“Saved by server” after acceptance, never invented delivered/read ticks. Failed
read confirmation preserves native unread counts and offers explicit retry.

`readPolicy="manual"` disables automatic read acknowledgments. A custom view can
call `controller.markPresented(sequence, conversationId)` only when its own
presentation policy was actually satisfied. It is not an instruction to call
that method when a query resolves.

## Interrupted Operations And Private Drafts

The workspace pins the exact request ID, text, attachment IDs, visibility and
ownership epoch before sending. Unknown results retain that identity and lock
editing. “Check send result” reads the caller's receipt and authorized point
message. “Retry same message” is explicit and uses the **same** identity/intent;
there is no automatic mutation replay or new-key retry after a network failure.
Management commands have the same pending/check/same-key retry treatment and
remain visible even after their originating popover closes.

Public replies and private team notes have **separate draft banks**. Switching
mode or leaving/reentering a support conversation cannot reinterpret private
text as a public reply. File stages and typing lanes are visibility-bound too.
The backend still rechecks membership, staff role, ownership epoch and history
after asynchronous boundaries; UI state never replaces those checks.

Drafts and uncertain-operation identities are scoped **in-memory**, not stored
in localStorage/sessionStorage, a URL or a plaintext browser persistence layer.
They survive conversation selection, not a hard reload or workspace unmount.
Native `beforeunload` and, by default, Zero router leave admission warn about
unfinished work. The shared confirmation explicitly states that leaving does
not cancel an already accepted/unknown operation. `guardNavigation={false}` lets
a custom host own its leave policy; native browser departure warnings remain.
Scope retirement immediately masks retained state and aborts view subscriptions;
late callbacks cannot restore the previous user's data.

## Options And Headless Assembly

| Option | Meaning |
| --- | --- |
| `avatarShape` | `circle` (default), `rounded` or `square`; perimeter follows the same shape. |
| `readPolicy` | `visible-end` (default) or `manual`, as defined above. |
| `publishTyping` | Default true for the active pane; privacy control, not observation authority. |
| `layout` | `workspace` (default) or `conversation`; the latter omits the conversation sidebar. |
| `conversationId` | Select this conversation through ordinary canonical admission; it never confers access. |
| `conversationOptions` | Default true; false hides native management/review controls, not server authorization. |
| `nativeTyping`, `externalTyping` | Advanced activity adapter. Public `SupportChat` supplies its restricted visitor publisher instead of using any surrounding signed-in Guardian identity. |
| `maxMessages` | Default 500; integer 50–1000. Bounded retained transcript, not a server retention setting. |
| `participantFor(id)` | Optional admitted identity presentation override; cannot create membership or permission. |
| `participantActions(person, conversationId)` | Optional [avatar popover](#conversation-timeline) for current participants. Return controls or `null`. Available from 2.15.0. |
| `calls(conversation)` | Supply [audio and video actions and call status](#audio-and-video-call-integrations) for this conversation. Omit to hide the integration. |
| `sidebarAction` | Optional replacement for the default new-conversation control. |
| `headerActions(conversation, controller)` | Additional app-owned header controls. Native options remain supplied. |
| `className` | Layout integration without copying the component. |
| `guardNavigation` | Default true for Zero router leave admission; standalone hosts safely no-op. |
| `source`, `scopeKey`, `userId` | Advanced external facade. Supply all three; replace `scopeKey` on authority changes. The normal provider path needs none of them. |

`useMessagingWorkspace(options)` returns `{ controller, state }` for custom
assemblies. `MessagingWorkspaceController` is also exported for headless owners;
subscribe with `getSnapshot`/`subscribe`, call `start`, and **dispose** on owner or
scope retirement. Supply `isCurrent` for an external authority boundary. The
React hook owns this lifecycle correctly under StrictMode and SSR, including a
fresh controller after development cleanup. Do not reuse a disposed controller.

The controller exposes selection, older/latest history, page navigation,
per-lane edit/send/reconcile, private upload actions, presented-read confirmation,
new conversations, configured assistants, current membership/ownership actions
and message changes. Existing `client.messaging` remains the canonical command
facade; custom UI need not depend on internal workspace helper files.

## Bounded Resources And Failure Semantics

Latest history uses a moving 50-message authorized projection. Loaded older
ranges use **one** additional projection for the active historical viewport;
off-screen rows are retained cache and refresh when brought into that viewport.
Scrolling coalesces range changes over 120ms and reuses a covering window. A
large transcript does not open one SSE connection per retained page and starve
ordinary HTTP uploads/commands. There are at most two transcript projections
(latest plus active history), independently of the retained-message cap.
Conversation search uses a separate watch only while a query is open.
The mutual direct read-time watch runs only for an open, visible message detail.
Required receipts travel on the page streams with no per-row subscription.

The default maximum retains 500 messages. Loading earlier at the cap slides that
window toward older history with overlap for the scroll anchor and exposes a
jump back to latest. The memory cap does not make earlier server history
permanently unreachable. A reconnect gap is explicit, not falsely continuous.

Native history pages also carry `history: { from, revision, visibility }`, derived
from canonical membership and the conversation revision, not a client timestamp.
A changed lower bound or staff/public view discards previous cached history.
Older delayed grants cannot restore it. This covers removal/readmission that
coalesces between live snapshots without an intermediate denial. Update client
and server together for this guarantee; an older/custom source omitting the
metadata does not establish the same history-grant behavior.

There are at most 32 retained nonempty/pending drafts and 32 staged files, ten
files per conversation/visibility draft, at most 256 MiB retained file bytes and
the server's configured per-file limit. Validation/capacity errors are visible;
text is not silently truncated and old drafts are not silently evicted.

GET projections coalesce committed changes and reconnect on temporary transport
failure. Native permission invalidation, malformed frames and observer defects
are terminal for that view; they do not become retry storms. Terminal denial
removes retained transcript/people/upload presentation and requires an explicit
access recheck. The SSE reader bounds individual frames even when one network
chunk contains multiple snapshots, handles fragmented UTF-8/CRLF and reports
only safe typed errors (`MessagingLiveError`), never an error response body.

## Evidence And Remaining Boundaries

For timeline changes, run `bun run typecheck` and the focused tests with
Chromium available and `TMPDIR` set to approved project scratch.

```sh
bun --no-env-file test --timeout 120000 \
  src/components/messaging/workspace-timeline.test.ts \
  src/components/messaging/workspace-search.test.ts \
  src/components/messaging/workspace-calls.test.tsx \
  src/components/messaging/use-voice-recording.test.ts \
  src/components/messaging/voice-player.browser.test.ts \
  src/components/messaging/workspace-media.browser.test.ts \
  src/components/messaging/messaging-parts.test.tsx \
  src/components/messaging/workspace-lifecycle.test.ts \
  src/components/messaging/messaging-workspace-controller.test.ts \
  src/components/messaging/messaging.browser.test.ts \
  src/components/messaging/messaging-private-avatar.browser.test.ts \
  src/components/messaging/messaging-workspace.browser.test.ts
```

On Linux, the managed browser tests remove their synthetic screenshots with
the run unless `MESSAGING_SCREENSHOTS` points to a dedicated evidence directory.
The touch tests cover a paused reader, avatar and timestamp activation,
cancelled holds, narrow text and a delayed send. The keyboard regression
simulates a shrinking visual viewport, a second host resize, panning,
pinch zoom, a typing indicator, dismissal and rotation. It measures the
actual field and Send button inside the footer. On a physical phone,
repeat with the native keyboard, type several lines and send twice,
then dismiss the keyboard and check that the pane fills the space again.
To include both native-window
checks, set `ZERO_MESSAGING_HEADED=1` with Chromium and a working display
and window manager. The tests use real minimize and focus transitions.

The source browser harness runs the ordinary AppProvider, SDK, Guardian,
WebSockets/ephemeral transport, private Fabric and Storage against isolated
synthetic identities and files. It is distinct from the older presentation-only
fixture. The focused controller tests exercise uncertain results, exact retries,
retired callbacks, visibility-separated drafts, historical live updates and
bounded memory. The package consumer separately checks public aliases, SSR and
browser import cleanliness. See [current implementation evidence](../../_work/messaging-workspace-review.md).

The separate `SupportChat` widget supplies restricted public visitor admission
and reuses this same single-conversation transcript/composer. See
[website support](../../backend/messaging/website-support.md) for fixed entry
configuration, visitor sessions, typed browser API and lifecycle/resource bounds.
For embedded authenticated threads, use `layout="conversation"` and
`conversationId`; the ordinary default still provides the conversation sidebar.

Group-bot participation, global conversation search, general AI tools/RAG and
token streaming remain outside this baseline. Third-party messaging
connectors remain application-owned. A source browser pass is not installed
Linux/worker/deployment or stable-update qualification.
