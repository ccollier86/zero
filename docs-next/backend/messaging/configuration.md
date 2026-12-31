---
id: zero.messaging.configuration
type: reference
audience: [developer, agent, operator]
owner: messaging
status: draft
visibility: internal
system: messaging
feature: configurable-messaging
maturity: experimental
applies_to: ["2.15.0", "2.15.1", "2.15.2", "2.16.0", "2.17.0", "2.18.0"]
---

# Configurable Messaging

[Messaging index](./index.md) · [Members message the team](./portal.md) · [Review](./review.md) · [Notifications](./notifications.md) · [Presence](../guardian/presence.md) · [UI parts](../../frontend/messaging/index.md)

One optional subsystem supports peer conversations, configured organizational
groups, internal assistants and support conversations. These can coexist; AI is
not synonymous with customer support. Facebook Messenger and other external
provider connectors are app-owned, not Zero configuration or release gates.

This is the native API reference. These APIs are not available in every older
archive with the same `2.6.0` version string; verify the selected commit/hash.
Public visitor admission and the [self-wired workspace](../../frontend/messaging/workspace.md)
use this facade. Source, browser, installed-package and deployment qualification
are recorded separately in the [review](../../_work/messaging-workspace-review.md).

## Directory And Tenancy

```ts
// Everyone in the admitted application/organization directory can initiate
// conversations. No artificial accepted-contact rows are created.
const messaging = { directory: 'everyone' as const };

// Alternatively, accepted contact requests are required for ordinary new chats.
const contactsMessaging = { directory: 'contacts' as const };
```

`everyone` is the default. `contacts.request/respond/block/unblock` and direct or
group conversations use the same canonical service. Blocks do not become browser
filters. In multi tenancy, the current Guardian organization selects the private
messaging database and directory. No query/header/body tenant selector is trusted,
and a platform administrator does not automatically gain private membership.

The admitted directory excludes unfinished provisioning, suspended/disabled and
other Guardian token-ineligible accounts. Exact display resolution is bounded
and uses current eligible scope membership; it exposes names and optional
published avatar URLs, never contact fields or a private avatar delivery grant.
`conversations.people(id)` returns the current admitted participant display page;
direct conversation pages may also contain optional `name`/`avatarUrl` on their
canonical participant entries. These are presentation, not authority.
`messages.get(conversationId, messageId)` supplies an authorized indexed point
read, including for exact accepted-receipt reconciliation. Leaving/rejoining
history policy and revocation still apply.

Native `messages.list`/live pages include the current authorized
`history: { from, revision, visibility }` boundary. The revision orders delayed
snapshots; changing the lower bound or staff/public timeline invalidates the
workspace's old cached view even if a remove/rejoin was coalesced. This is
metadata over existing canonical membership, not a new migration or grant.

### Floating inbox

Zero 2.18.0 returns `floatingInbox: true` in the native messaging capabilities
for eligible signed-in users outside the restricted portal. It needs no new
server switch or schema migration from 2.17.0. An app opts into the
[launcher](../../frontend/messaging/workspace.md#floating-chat) in React.

- Start a fresh conversation query for each of `filter: 'groups'`,
  `filter: 'unread'` and the unfiltered list. Filters apply before the
  cursor and limit. Use the ordinary archived list separately.
- `client.messaging.inboxSummary?.(ids)` and `watchInboxSummary?.(ids, listener)`
  accept up to eight unique conversation IDs. Read the capability first.
  `unreadCount` counts authorized active chats with unread messages, capped
  at 100 for a **99+** badge. Muting affects interruptions only.
- One projection returns admitted shortcuts in request order. A blocked
  direct or withdrawn membership loses its shortcut. An authorized archived
  shortcut can return its requested ID in `archivedIds` so archiving does
  not discard a pending recording. No transcript or participant roster
  travels on the summary. Opening always checks access again.
- Counting seeks into the viewer's membership index and checks unread
  existence from the current history and read bounds. It can visit the
  viewer's entire active membership list when fewer than 100 qualify.
  The projection reuses private realm authorization and commit notifications.
  Each minimized chat needs no separate transcript stream.

### Inbox and shared items

In 2.17.0, test the current user's capabilities before issuing new requests.
Leave optional fields out on older servers.

- With `reuseMatchingDirect === true`, a direct create may include
  `reuseMatchingDirect: true` and one peer ID. The tracked command checks
  the active relationship, membership, blocks and contact policy. Either
  participant order can match. The most recently active eligible unarchived
  direct wins, with ID as tie-breaker. Existing duplicates stay separate.
  Omitting the flag keeps the original create behavior. Reuse the same
  request ID on uncertain outcomes.
- With `sharedItems === true`, `messages.list` and `watchMessages` accept
  a `MessageHistoryQuery.shared` value of `attachments`, `links` or `emails`.
  Query one conversation and one kind at a time. These are indexed candidate
  messages inside the caller's current visible history. Exclude deleted
  messages and private notes. The workspace filters file kinds and validates
  links and email tokens locally. A range can contain no displayable results.
  Attachment metadata and bytes still require their own authorization.
  Portal and anonymous clients have no shared-items projection.
- Messaging live reads use coalesced authorized snapshots from the private
  realm. Quiet streams send an SSE comment every five seconds when writable.
  It contains no data and triggers no database read. The normal 20-second
  renewal keeps the existing authorization cycle. Forward streaming responses
  without buffering. On a transient failure the browser retries the GET
  after one second, doubling to a ceiling of 16 seconds. Going online wakes
  a pending retry. Keep SDK connection diagnostics separate from user-facing
  notices. A denied stream closes. Writes never replay on reconnect.

### Private Profile Photos

Zero 2.11.1 adds an optional
`privateAvatar` to directory entries, admitted people, contacts and conversation
participants. It is `{ revision, asset }` or null; `asset: null` records a photo
removal, while null withdraws unavailable/denied private presentation. The
descriptor is not a delivery capability or a new membership grant.

Enable private Guardian avatars as usual. Applications with restricted photo
audiences must also supply the runtime-only
[`auth.userAvatarReadPolicy`](../guardian/avatars.md#viewer-to-subject-private-read-policy)
to narrow both Guardian directory and byte reads. Messaging admission is checked
before projecting a person's photo, but it is not a replacement for that policy:
without it, Guardian retains its legacy peer-read rules. A permitted group
housemate need not be a permitted DM target, and a staff roster must have its
own explicit photo audience.

The native client supplies `watchDirectory(listener, { query, signal,
onError, onConnection })` and `watchPeople(conversationId, listener, options)`.
Their full admitted snapshots carry current photo revisions independently of
conversation revision. The managed workspace uses these to replace/remove
mounted photos after live avatar or relationship changes. A native projection
does not expose private SYSTEM tables or let the browser supply authority.
Owned subscriptions must stop on departure and authorization retirement;
custom/anonymous facades may omit these additive watchers.

These additions are available in 2.11.1, not a 2.11.0 archive. Update client and
server from the same qualified committed archive. Verify its exact identity and
actual installed-package, Linux and updater results in the external release
receipt referenced by the
[private-photo qualification record](../../_work/private-chat-avatars-qualification.md)
before application cutover; do not infer those results from this API reference.

The browser facade adds `watchContacts(listener, options)` alongside conversation
and message watches. It uses the same native, current-scope no-store projection,
bounded keyset page and owned cancellation; apps need not invent contact row
events or poll private tables. `MessagingLiveError` distinguishes retryable
transport failure from terminal permission/protocol invalidation. GET reconnect
never retries a mutation.

Single tenancy owns one private messaging Fabric database. Multi tenancy owns
one per admitted organization. SYSTEM retains ownership receipts, Storage owns
private bytes, and the existing logging subsystem owns its separate audit files
and workers. Disabling messaging does not delete retained files or outcomes.

### Native app peer photos

Check the exact server source. Zero 2.20.2, 2.20.3, the original 2.21.0
archive and source 281324fc all keep native app sessions self-only.
Do not pass the new configuration key to those builds. Upgrade the server
to a build containing the feature first. No new migration or OAuth scope is
required. Leave the setting omitted to keep current behavior.

```ts
// Merge into existing configuration. Retain all existing audience restrictions.
auth: { userProfile: { avatars: { enabled: true } } },
messaging: { nativePeerAvatars: true },
```

This enables current native grants with both `profile` and `messaging:read`,
including read-only clients. Check `GET /api/messaging/config` for
`nativePeerAvatars === true`. A missing flag means use a placeholder.
Keep private Storage and avatar normalization configured. Public consent
is independent. Configure `auth.userAvatarReadPolicy` for narrower audiences.

Under `/api/messaging/conversations/{conversationId}/people/{userId}` use
`GET /avatar` for `{conversationId,userId,revision,asset}`. An admitted
absence has `asset: null`. Otherwise the private asset contains only `id`,
`width`, `height`, `mimeType` and `byteLength`. Request
`GET /avatar/{revision}/{asset.id}` on the same server. Use the exact
profile revision even if the asset ID stayed the same. Both calls require
a current grant and active same-scope participants. Bytes are bounded
private WebP with `Cache-Control: private, no-store`.

Only active direct and group conversations are eligible. A viewer block
in either direction anywhere in the group conservatively hides all peers
for that viewer. Closed periods, archived rooms, support notes and visitors
grant no access. Each request checks current relationship policy, managed
membership and Guardian's avatar policy. Delivery repeats the roster check
after storage finishes. Clear displayed bytes on access loss, account change,
replacement and leaving a conversation. Re-read metadata when opening or
refreshing the view. Existing live roster payloads do not stream native peer
descriptors. Keep generic profile and directory routes self-only.

Remove the switch before rolling back to an older host. Older clients can
continue using their existing routes while the option is enabled.

### Optional Restricted Portal

Starting with the qualified `2.9.0` source/local release, `portal: true` makes non-operator members
support-only. It enables the existing protected support inbox if omitted;
explicit `support: false` is invalid. Default `portal: false` leaves existing
everyone/contact behavior unchanged. See the [portal guide](./portal.md) for
current staff requirements, named `support.inboxes`, `defaultInbox`, Guardian
configuration, native UI and retained-state enablement. These additions are
not present in the `2.8.0` archive; verify the selected commit/hash and update
client/server together before configuring them.

`support.inboxes()` lists only destinations the current user can open or handle,
with safe capability descriptors rather than private policy/staff identities.
`support.open({ inboxId, mode }, options)` selects one authenticated destination;
`support.queue({ inboxId, owner, limit })` and its live watch filter staff
discovery. Inbox `staff` narrows global `support.staff`; `access` governs current
customer eligibility. Neither caller-selected tenant IDs nor public visitor
entry names become authenticated destinations. Queue cursors bind both inbox
and owner; changing either requires resetting the cursor.

## Ordinary And Configured Groups

Database-backed administrative group/settings editing and a single native
management view are [planned](../../_work/messaging-administration-plan.md), not
part of the current facade. The proposed administration UI preserves these
ordinary/configured group contracts; existing groups are not silently adopted
or made editable by enabling an unrelated screen.

Users create ordinary groups with `client.messaging.conversations.create` and
`kind: 'group'`. Their owner can add/remove participants, rename/archive, and
call `transferOwnership(id, expectedRevision, userId, mutationOptions)`. The old
owner becomes a member and can then leave with `removeParticipant`; the last
owner cannot be removed accidentally. Each mutation needs the current revision
and stable request identity.

A direct conversation remains private to its two participants. Use a new group
conversation to include additional people; `addParticipant` rejects expansion of
a direct conversation instead of silently exposing its prior private history.

Configured groups are optional and independent of contact requests:

```ts
const messaging = {
  directory: 'everyone' as const,
  groups: {
    team: { name: 'Everyone' },
    clinical: {
      name: 'Clinical team',
      members: { properties: { department: 'clinical' } },
      history: 'since-join' as const,
    },
  },
};
```

Declare `department` in Guardian with `editableBy: 'admin'` and
`useInPolicies: true`. The same Guardian requirements support roles, permissions
and trusted properties; this is not a second policy language. Omitted `members`
means all active eligible directory users in that scope. Ordinary groups remain
manually managed; configured groups are governed by configuration/Guardian and
reject manual membership/name edits.
Trusted user properties retain Guardian's existing account-level semantics.
Organization-specific rules can use current scope roles and permissions; this
feature does not invent a separate per-organization user-property store.

Configured groups appear in `conversations.list`, with `managedGroupId` set.
Membership, message sequences and read positions are canonical private Fabric
records. A current Guardian policy check is also required on every read/write,
typing admission, file operation and live projection: a delayed maintenance pass
cannot retain a withdrawn grant. Notifications narrow their fixed candidate
audience against current group eligibility.

Maintenance uses Guardian's durable authority revision, not invented row-change
events for its private composite-key property tables. It is cached, coalesces
committed wake hints, pages directory IDs in batches of 50, and yields between
pages outside SQL/auth leases. Unrelated ordinary direct messages do not wait
for a group reconciliation. There are at most 32 configured groups, each bounded
by `maxParticipants` (default/max 100); the current directory reconciliation
budget is 10,000 candidates. Exceeding a bound reports capacity, never silently
omits members. Large-directory optimization/qualification is not claimed.
An unchanged membership/configuration fingerprint does not create another
private write, receipt, audit transaction or live invalidation just because a
login/session advanced the shared Guardian authority clock.

`history: 'all'` allows eligible history; `since-join` excludes earlier messages
on first join and each rejoin. A revoked user cannot read while removed, and a
past read cursor/receipt is not renewed permission. Joining never records human
attention or advances the read cursor to the latest message.

### Matching an existing group

Zero 2.15.0 adds an optional boolean `reuseMatchingGroup` on group
creation. Use the same authorized messaging client that opens a new
conversation. Supply the other members only.

From 2.15.1, `await messaging.capabilities()` advertises
`reuseMatchingGroup: true` for users who can start ordinary groups with
at least three participants. A custom client should hide the direct-chat
shortcut if that field is absent. The server still checks the caller,
contacts, blocks, membership and capacity on the request.

```ts
const group = await messaging.conversations.create(
  { kind: 'group', userIds: [peerId, additionalUserId], reuseMatchingGroup: true },
  { requestId: crypto.randomUUID() },
);
```

Keep that request ID and identical intent for an explicit retry after a lost
response. The service checks normal contact, block, scope and participant
rules before reuse. Inside the tracked write, an indexed roster lookup
includes the actor and compares the exact active membership of an unarchived
ordinary group. Configured groups are excluded. Among existing duplicates
the oldest creation time wins with conversation ID as the tie breaker.
Reopening preserves the existing name and history. A different membership
starts a separate conversation. This command never adds a person to the
source direct thread. Omitting the flag keeps the prior creation behavior.

### Voluntary departures and readmission

Leaving an ordinary group ends live membership immediately. The other
members keep their thread. A voluntary exit records the member's existing
lower history bound, the last visible public sequence, the title and the
departure time. On explicit readmission the live thread starts with the
next message, even with `history: 'all'`. A returning member can read each
earlier period separately. Messages sent during an absence stay hidden.
The original public sequence numbers can reveal how many messages intervened.
An owner removing an active member also revokes that member's earlier
periods for this group. First admission and admission without a recorded
voluntary departure still use the configured history policy.

Use `messaging.historyPeriods.list({ after, limit })` and
`messaging.historyPeriods.messages(periodId, { before, limit, search })`.
Page with the returned cursor even if a page has no surviving grants.
For a retained file, pass `{ historyPeriodId: periodId }` as the third
argument to `attachments.get`, `open` or `download`. The server checks the
current caller, scope, period and message bounds, including during streaming.
Deleted messages and messages edited after departure lose their content
and files in that period. Search excludes them. Past groups grant no live
roster, reactions, writes or read advancement. Managed groups, portal
participants and app-controlled relationships do not use this mechanism.
An open past page watches only its authorized message IDs for edits and
deletions. The server rechecks the period before updating the view. It
never adds a former member to the current group's recipient list.

### Direct read times

The installation default is `directReadReceipts: 'mutual'`. A server and
matching actor build containing the required-receipt change can opt in for
internal one-to-one conversations. Check the source revision and capabilities
before using this option. The original 2.21.0 archive predates it.

```ts
const messaging = { directReadReceipts: 'required' } as const
```

Under this policy both participants see the same server acknowledgment for
each eligible direct message, including when either previously opted out. Inform
users of the installation policy. The per-user switch disappears and the
server denies preference writes with HTTP 403. Saved choices survive a return
to mutual mode. A policy change never timestamps a historical cursor.
A previously unread message becomes eligible on an actual advance that
covers it. Required-only evidence stays private after a return to mutual.
Existing voluntary evidence still depends on both original and current grants.

Read `capabilities().directReadReceipts` before presenting controls. Missing
means the older mutual policy. In required mode `readSharing` is false in
capabilities because preferences cannot be edited. The read-sharing query
returns effective flags and `policy: 'required'`. The message page, live
replacement, point result and either party’s conversation preview can carry
`readAt` in Unix milliseconds. Replace this field even at the same message
revision. Clear it on missing/null values, disconnection or lost authority.
The recipient sees their own acknowledgment. The sender sees that same time.
Groups, support, portal, assistant, staff notes and removals have no inline
read time. Edits keep the original sequence. Its cursor has no revision
information, so the original acknowledgment stays in the bounded ledger but
is never applied to revised text, even after a later cursor advance. Send a
new message to obtain a distinct acknowledgment.
Blocks in either direction prevent new evidence and suppress disclosure.
Do not infer a read from delivery, presence, selection or a notification.
Use one active history stream per page. Send `markRead` only after genuine
presentation. The server records a client acknowledgment, not proof of attention.

#### Mutual sharing and read details

In mutual mode, sharing starts off for both people. Read your own `enabled` flag,
`revision` and the current `mutual` state with
`messaging.conversations.readSharing(id)`. Use
`setReadSharing(id, enabled, revision, { requestId })` on that same client
to save a deliberate choice. After an uncertain response, reload the
preference before changing it again.

`conversations.readTime(id, messageId)` returns `{ readAt }` in epoch
milliseconds for an eligible direct message. In mutual mode only the sender
can query it. In required mode both participants can. The time comes
from the first advancing read acknowledgment that covers the message.
Under mutual policy both people must have opted in before the message was sent and still
share at lookup. Withdrawing and opting in again starts a new interval.
Missing evidence, edited or deleted content and messages outside the
shared interval yield `null`. The service retains up to 1,024 acknowledgment
ranges per reader per conversation. A missing time says nothing about
whether the recipient saw the message.

The browser SDK also exposes `messaging.watchReadTime(id, messageId,
listener, { signal })` for an authorized message detail. The same authorization
and consent checks apply to every snapshot. Replace the prior timestamp
when `readAt` becomes null, clear it on disconnection, and unsubscribe
when the detail closes. Custom clients without this watch can use the
one-time `readTime` query.

### Participant mentions

Zero 2.16.0 adds explicit participant selection to direct chats and groups.
The native workspace uses it when `messaging.capabilities()` returns
`mentions: true`. There is no extra app table or picker endpoint. The
selection works with [native notifications](./notifications.md#mention-notices)
disabled. A notification requires the app's existing opt-in.

For a custom composer, use `messaging.conversations.people(id)` and the
browser's `messaging.watchPeople(id, listener)` while the conversation is
open. Offer only current user participants marked `mentionable: true`.
Narrow the list locally as the person types. Bind a selection to the
participant ID even when several people have the same display name. A
typed or pasted name on its own always remains ordinary text.

For example, after the user chooses a participant with ID `selectedId`,
this sends a single selection at the end of a short greeting.

```ts
const { items } = await messaging.conversations.people(id);
const person = items.find(row => row.id === selectedId && row.mentionable);
if (!person) throw new Error("Choose a current participant.");
const prefix = "Hi ";
const label = "@" + person.name.trim();
const text = prefix + label + "!";
const mentions = [{ userId: person.id, start: prefix.length, length: label.length }];
await messaging.messages.send(id, { text, mentions }, { requestId });
```

- `mentions?: readonly MessagingMention[]` on the send input and
  `DurableMessage` uses `{ userId: string, start: number, length: number }`.
  Both offsets count JavaScript UTF-16 code units in the final text.
  `start` is zero-based and `length` includes the leading `@`. Send up to
  ten nonoverlapping selections in text order, including repeated names.
- Each span must match the exact current trimmed display name with its
  leading `@`. Use a separate word, for example `Hi @Jo Lin!`. Adjacent
  identifiers and fragments of email addresses fail validation. If an edit
  changes the selected text or its boundaries, clear that selection. Recompute
  later offsets after editing any earlier text.
- The server rechecks Guardian identity, organization, conversation
  membership, block state and the applicable group or relationship policy.
  A configured group may include a person who cannot receive a direct
  message from the sender. A group mention gives no direct-message access.
  Archived chats, restricted portal users, read-only native sessions, guests,
  staff notes, support conversations, assistants and self-mentions are excluded.
- Keep the same request ID, text and selections on a retry. If the outcome
  is uncertain, reconcile with `messaging.receipt(requestId)` and an
  authorized `messages.get` before retrying. A recipient or name change
  can invalidate a draft. Refresh the people list before a new submission.

Authorized message reads, live pages and search return the selected IDs
and ranges with the original text. Conversation previews and Past groups
omit the ranges and IDs. An edit clears selections even when the name is
still present. Editing never creates another alert. Deleting a message
also removes its selections from subsequent reads.

### Messaging realm upgrade after 2.14.1

**For an existing 2.14.1 chat app, upgrade the server before serving the
2.15.x browser bundle.** The package updater changes the dependency. The
managed runtime upgrades the private messaging databases from realm 11
to 14. These three migrations preserve the earlier migration identities.
They require no new application table or manual SYSTEM schema change.
Versions 2.15.1 and 2.15.2 use the same private migrations as 2.15.0.

**Upgrading from 2.15.x to 2.16.0** advances private realm 14 to 15.
Upgrade the server and matching actors first using the rollout below.
An app upgrading from 2.14.1 goes through all four steps automatically.

- 012 sorts and indexes retained ordinary group rosters. Membership grants,
  titles and messages keep their identities.
- 013 adds voluntary departures and edit boundaries. No historical access
  is inferred for previously inactive members.
- 014 creates empty read preferences and acknowledgment ranges. Existing
  read cursors grant no consent and supply no timestamps.
- 015 adds nullable `messaging_messages.mentions_json` in the private
  messaging database. Historical text is never scanned or backfilled.
  Existing messages, intent hashes for ordinary sends and notification
  receipts retain their identities. A message without selections and a
  message with `mentions: []` have the same ordinary intent.
  Across an upgrade, retry with the original public request ID. Zero scopes
  the internal transport key to the installed realm and checks the durable
  user intent under current authority. An identical admitted send returns
  the same message. Changing the text or adding a selection to the same
  request ID is a conflict.

**Upgrading from 2.16.x to 2.17.0** advances private realm 15 to 17.

- 016 adds a partial index for eligible direct pairs in the current relationship.
- 017 adds six sparse indexes on shared attachment, link and email candidates
  across public and staff sequence orderings. Only conversation-visible,
  undeleted messages qualify. Allow time and disk space to read retained rows
  and construct the indexes. Neither migration rewrites messages, merges
  conversations or changes existing grants, receipts or read state.

#### Rollout for retained chat data

1. Rehearse on isolated, populated test data. Compare `zero-release --status`
   with `zero-update ./my-app --dry-run`. On the trusted app checkout,
   `zero-update ./my-app --check` installs the package and runs the app's
   available checks. Verify the version, commit and SHA-256 in
   `zero-release.json` and the installed framework version. Rebuild the
   [server and actors](./index.md#acceptance-and-deployment) and the browser
   assets from the same dependency.
2. Stop old writers and take a consistent recovery copy of SYSTEM, the
   app and tenant databases, private messaging files and attachment Storage.
   Preserve the configured messaging root, owner identities and prior build.
   Do not run old and new actors against the same files.
3. Start one matching server with managed migrations enabled under the app's
   migration policy. For persistent databases `migrate` defaults to `true`.
   If normal startup uses `migrate: false`, plan an explicit migration-enabled
   startup first. A retained owner with the old realm fingerprint blocks
   migration-disabled startup. The app schema CLI alone cannot update it.
4. Verify every retained application or tenant scope. The runtime validates
   the owner catalog at startup and records the new fingerprint in SYSTEM
   when each private database binds. Background recovery can still be in
   progress after startup. Exercise authorized chat reads in each scope,
   including an existing conversation and a private attachment where present.
   Restart with the normal migration policy before reopening traffic.
5. Serve the matching client and refresh cached app assets. Run the
   [workspace checks](../../frontend/messaging/workspace.md#upgrading-an-existing-chat-app).
   The 2.14.1 server rejects `reuseMatchingGroup`. Check the installed
   build and the server's capabilities before offering the new controls.
   Older servers reject the `mentions` field, even an empty array. Omit it
   until the server advertises support. Verify one historical `@name`
   remains plain text and one new selection survives an authorized reload.

If startup or a scope fails, keep traffic paused. Check the configured root,
actor build and migration error. Preserve the failed state for diagnosis.
Correct the deployment or restore the matching backup and prior build
together. Never clear a private database, edit its migration ledger or
overwrite an ownership fingerprint to force startup.

### Application relationship policy

An installed server that exports `MESSAGING_RELATIONSHIPS_VERSION` supports a
synchronous `messaging.relationships(context)` policy in single-tenant
applications. The policy reads current app records through `context.db` and
current Guardian permissions through `context.allows` and `context.users`.
The policy returns unordered direct pairs and the groups managed by the app.

```ts
import type { MessagingRelationshipPolicy } from '@zero/framework/messaging/server';

const relationships: MessagingRelationshipPolicy = ({ db, allows }) => {
  const assignments = db.query('active_assignments')
    .filter(row => row.staff_id && allows(String(row.staff_id), { permission: 'housing:read' }));
  return {
    direct: assignments.map(row => ({
      users: [String(row.resident_id), String(row.staff_id)],
      epoch: String(row.id),
    })),
    groups: [],
  };
};
```

Each group supplies a stable lowercase ID, a name and current members with
opaque relationship epochs. The app changes the member epoch on a new
admission or assignment. A changed group epoch starts since-join history even
if the private worker never observed an intermediate removal. A changed
direct-pair epoch closes access to the previous conversation and admits a fresh
thread. Keep the epoch stable during an uninterrupted relationship. The native
directory filters to current pairs, and native conversations, live snapshots,
typing, files and notifications enforce the same policy. App commits wake
current live views. Reads also evaluate current policy on demand.

This policy owns the directory and group catalog. Use it with the everyone
directory and without portal team routing, assistants or configured static
groups. The snapshot supports at most 10,000 unique pairs and 32 groups.
Each group obeys the configured participant limit. A relationship-controlled
conversation is hidden if this policy is retired.

## Internal Assistants Without Support

```ts
const messaging = {
  support: false as const,
  assistants: {
    knowledge: {
      name: 'Knowledge assistant',
      description: 'Internal questions for the clinical team',
      access: { properties: { department: 'clinical' } },
      model: 'smart',
      instructions: 'Answer from the available conversation. State uncertainty.',
    },
    writing: { name: 'Writing assistant', model: 'fast' },
  },
  jobs: { concurrency: 'max' as const },
};
```

The configured Zero AI service and Torrent must be enabled. Omitted access still
requires a currently admitted authenticated user in the current scope; it never
enables public access. At most 32 lowercase assistant IDs are supported. The
public directory exposes only ID/name/description, not model instructions,
credentials, policy internals or other users' conversations.

```ts
const bots = await client.messaging.assistants.list();
const openRequest = { requestId: crypto.randomUUID() };
const conversation = await client.messaging.assistants.open('writing', {}, openRequest);
const sendRequest = { requestId: crypto.randomUUID() };
await client.messaging.messages.send(conversation.id, { text: 'Help rewrite this heading.' }, sendRequest);
```

Retain the original request IDs while reconciling interrupted operations; do not
generate a new ID just because the connection failed. Request-scoped backend
`zero.messaging` exposes the same commands. A bot has its own participant identity,
such as `assistant:writing`, and is not a fabricated Guardian account. Its human
participant is an owner, not a customer. Multiple assistants have independent
identities, models and Guardian policies. Bot participation in ordinary group
conversations is not implemented by this slice.

Assistant identity/policy, public context revision, latest human turn and owner
epoch fence the durable job. Current user/organization/bot admission is checked
before generation and publication. Removing access during an actual provider
call prevents its reply from being published. Provider calls execute in the
existing concurrent Torrent work pool (default/max 100), not on SQLite/source
automation queues. No SQL/auth lease spans provider or audit network I/O.

The current assistant context is the bounded recent public text window (20
messages, at most 128 KiB). It excludes private staff notes and does not read
attachment contents or perform RAG. The only optional built-in tool is the
bounded support `requestHuman` tool enabled by `humanHandoff: true`. General tools
require deliberate AI integration; a file upload is not evidence a model read it.

## Support Compatibility And Review

### Website/Portal Handling Modes

Authenticated portal users can start support with the configured assistant or
ask for a person directly. [Public anonymous admission](./website-support.md)
uses a restricted cookie transport; these examples use the authenticated SDK.
Email-to-conversation bridging is not part of this feature.

```ts
const chat = await client.messaging.support.open(
  { mode: 'human' }, // 'assistant' explicitly requests the admitted support bot
  { requestId: crypto.randomUUID() },
);
// An existing customer conversation can request a human without changing IDs.
await client.messaging.support.requestHuman(chat.id, chat.ownerEpoch, {
  requestId: crypto.randomUUID(),
});
```

Keep each mutation's original request ID when checking an interrupted result;
the fresh IDs above represent separate deliberate actions, not retry code.
Omitting `mode` uses the admitted support assistant if configured, otherwise
triage. Human-first admission never dispatches an AI call. Asking for a person
moves assistant ownership to triage and fences old work; it cannot select a
staff ID or displace an already assigned person. A stale epoch is a conflict,
not permission to retry with guessed current ownership.

Staff use `support.queue({ owner: 'triage', limit: 25 })` or
`watchSupportQueue(listener, { query: { owner: 'triage', limit: 25 } })`.
Filters are `triage`, `assistant`, `human`, or omitted for all. The queue contains
only IDs, owner state/epoch and creation time. It is scoped and paged, not global
transcript access. Ordering is indexed oldest-first (creation time then ID), not
a priority/SLA guarantee; cursors are bound to the owner filter. Staff explicitly call
`support.claim(id, ownerEpoch, mutationOptions)` to become a member. Current
Guardian staff policy still applies at every read, commit and stream release.
The live queue uses a dedicated committed, content-free hint: ordinary messages
and private-note activity do not fan out to unjoined queue observers.

The assigned human may resolve/reopen using
`conversations.archive(id, revision, archived, mutationOptions)`. Both transitions
advance the owner epoch and revision; reopen cannot resurrect stale AI work. A
former owner cannot hand back another person's chat. Native review controls and
actual job activity are described in the [workspace guide](../../frontend/messaging/workspace.md).

The native workspace exposes this queue to admitted staff and customer support
actions through the existing components. `capabilities.support` indicates that
support is configured; `supportAssistant` indicates an admitted support-bot
configuration. Neither is a provider-health or human-online claim. Old capability
projections may omit those optional fields.

The existing `assistant: { model, instructions, ... }` configuration is retained
as the named `default` assistant. It no longer requires support. When support is
enabled, it remains the compatibility support assistant. Alternatively choose a
named bot explicitly with `support: { staff: requirement, assistant: 'help' }`.
`assistant: false` inside support disables support automation without disabling
the independent internal bot registry.

Support claim/handback/private-note/ownership protections remain intact. An
uncertain support generation goes to triage. An internal bot's failed/unknown
job is inspectable/resolvable only by that conversation's currently admitted
human owner, without requiring support staff authority. A new explicit human
turn can proceed; an uncertain old call is never automatically retried. Explicit
retry requires its current epoch/context and possible-duplicate acknowledgment;
old job/attempt outcomes are retained. Ordinary peer chats expose only the current
sender's native-notification alerts, which can be inspected/dismissed without
granting group-owner visibility into another sender's work or any resend power.
See [review](./review.md).

## Presence And Presentation

Use the existing [Guardian availability service](../guardian/presence.md):
`auth.presence.enabled`, `client.presence`, `useGuardianPresence`,
`useAvatarPresence`, and `UserPresenceSettings`. It already supports automatic
Available/Idle/Away/Offline, manual Busy, optional On call/custom statuses and
tokenized avatar rings/dots/badges. One SDK tracker owns activity; each avatar
must not start another lease. Unknown/stale status must not look online.

The native conversation lists/headers observe this existing feed by default
under the normal SDK provider. Rings follow circular/rounded/square avatar shape;
explicit dots/badges remain optional. Only Guardian user participants are mapped,
never assistant/visitor/group display IDs. Use `useMessagingPresence()` for custom
assemblies, or `livePresence={false}` for controlled-only presentation. See the
[frontend contract](../../frontend/messaging/index.md#guardian-presence-and-avatar-shape).
This does not add a second presence tracker or make same-scope directory presence
proof of contact/conversation access. Stale/retired feeds are omitted.

The [managed workspace/controller](../../frontend/messaging/workspace.md)
wires canonical typing, private uploads/downloads, per-visibility drafts,
read-visibility policy and retained live/backfilled history. See its
[evidence and limits](../../_work/messaging-workspace-review.md). Source browser
integration is not a substitute for final installed Linux/worker/deployment
qualification. The [public visitor implementation](./website-support.md) is
separate from authenticated SDK admission. Email bridging is not a requirement.

## Migration And Qualification

Private migrations 006/007 add assistant identity and configured-group metadata;
008/009 add indexed queue order and restricted native visitor state. The existing
001–007 definitions and prior outcomes remain unchanged by the visitor pass.
Use the reviewed managed migration
boundary for retained development files, never reset/replace a private database
to bypass fingerprint or owner checks.

Native source integration covers distinct assistants without support, concurrent
real loopback calls and property revocation; automatic groups without contacts,
remove/rejoin history, and manual owner transfer. These join existing actual
Guardian/Fabric/Storage/Logging/Torrent/Sync tests. For 2.11.1,
they do not replace its exact final multi-profile, browser, installed
Linux/archive and full release qualification; record those results in the
[patch qualification](../../_work/private-chat-avatars-qualification.md).
