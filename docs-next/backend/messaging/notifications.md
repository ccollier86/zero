---
id: zero.messaging.notifications
type: reference
audience: [developer, agent, maintainer]
owner: messaging
status: draft
visibility: internal
system: messaging
feature: native-notifications
maturity: experimental
applies_to: ["2.11.1", "2.16.0", "2.16.1"]
---

# Native Messaging Notifications

[Messaging](./index.md) · [Durable review](./review.md) · [Implementation and qualification](../../_work/messaging-backend-implementation.md)

Accepted messages can use Zero's native notification service. It is not external
email, a Messenger delivery receipt or proof of human attention. Older archives
may lack this capability; verify installed commit/archive identity. The 2.11.1
application-relationship and external delivery-fence additions use the
[release qualification record](../../_work/private-chat-avatars-qualification.md)
and its external receipt for exact archive and updater evidence.

## Enable The Native Effect

Enable Guardian and Torrent, then opt in to messaging notifications.

```ts
const config = {
  auth: { bootstrap: 'public' },
  workflows: {},
  messaging: {
    notifications: { path: '/app/messages' },
  },
};
```

`notifications: true` uses `/messages`; `false` leaves new notifications off.
The path must be local, start with one `/`, have no query, fragment, backslash
or control characters, and be at most 400 characters. The effect appends
`?conversation=<encoded-id>`. Mount an authorized conversation UI at that path;
this setting does not itself create a managed workspace or public portal.
Disabling generation does not discard retained jobs or receipts.

A trusted application may supply `notifications.onAccepted(notice, delivery)`
to deliver a generic alert through its own channel. It receives the IDs admitted
by the fresh native receipt after the messaging job completes. The callback
receives no transcript. Use `delivery.signal` for cancellation and call
`delivery.isCurrentRecipient(userId)` immediately before sending. Notice
replays do not invoke the hook again. The callback is best effort and a
delivery failure cannot change the accepted native notice. For messages with
selected recipients, the app can receive one callback per eligible recipient.
Callbacks share a ten-second cancellation budget and at most four run at once
per job. Use each supplied notification ID and recipient list for delivery.

Only accepted public messages queue these effects. Staff notes never create a
public-message notification. The sender is excluded, external contacts are not
invented as native user accounts, and global staff authority does not broadcast
a conversation to all staff. Native unread/seen/read receipts remain distinct
from messaging's conversation read cursor.

## Acknowledge covered alerts

This opt-in requires a matching server and messaging actor with migration
018. The original 2.21.0 release predates it. Keep Guardian, the native
notification service and Torrent enabled. Preserve the existing notification
path and any delivery callback.

```ts
const messaging = {
  notifications: { path: '/app/messages', markReadOnCursor: true },
}
```

When a user advances a chat cursor, Zero records work in the same private
transaction. A bounded worker marks that user's matching native message
and mention notices read in SYSTEM. It verifies the native publication
receipt, scope, current recipient and message. Client-supplied IDs or a
lookalike alert never authorize a change. Later messages, other conversations
and other recipients keep their own state. Completion of a racing publication
also checks the cursor, including mentions admitted during the grace period.

The cursor response confirms the chat commit. Notification synchronization
is asynchronous. An interrupted worker resumes persisted work. Subscribe
to native notifications for the resulting badge state. This option does
not call the app's delivery callback again, cancel a device push or clear
unrelated alerts. A bell action alone never advances a chat cursor or
discloses a peer timestamp. The [direct receipt policy](./configuration.md#direct-read-times)
is independent. Leaving this option off preserves separate read states.

### Recheck existing notices at launch

Enabling the option leaves historical bell state intact. To clear retained
alerts for messages the user already read, pass the unread notification IDs
from a visible page to a signed-in, write-authorized
[managed endpoint](../runtime/server-services.md). On the server, use the
request's `zero.messaging` service. Supply at most 12 IDs per call.

```ts
const reconcile = zero.messaging?.reconcileNotificationReads
if (reconcile) {
  await reconcile(visibleUnreadIds, { signal: request.signal })
}
```

This optional server method is available with `markReadOnCursor`. Native
sessions need both `messaging:read` and `messaging:write`. Zero provides no
new public HTTP route. Use the app's existing authenticated launch or
sync action and keep the request alive until the promise settles.

Zero checks each notice against the current user's target, active membership,
message sequence, private send-time audience and exact retained native effect.
An unknown ID, a copied chat label or a later message cannot authorize a read.
The call returns no per-ID results. A successful call commits eligible bell
receipts without advancing a conversation cursor or changing peer read evidence.
A retry preserves existing timestamps. Process only visible batches as needed
and refresh the badge from the notification projection. No background
history scan runs at startup.

## Mention notices

In Zero 2.16.0, a direct or group message with an explicit
[participant selection](./configuration.md#participant-mentions) can alert
the selected people separately. For example, if a sender selects Jo twice
and leaves Sam unselected, Jo is eligible for one mention notice. Sam is
eligible for one ordinary chat notice if the message is still unread.
Plain `@Jo` text alone never selects Jo.

The HTTP and Sync notification records include a `target_value` field. For a
message with at least one selected recipient in its fixed audience, **each**
recipient receives a separate notice targeted only to them. This keeps other
selections private, including from ordinary recipients who could otherwise
compare a list of targets with the conversation roster. Scope managers cannot
set the chat mention flag through `POST /notifications`.

At send time the private messaging worker records the fixed audience,
including a membership fingerprint for each selected person. Before
publication the worker checks current membership and history. A changed
membership, block in either direction or edit withdraws a pending mention.
The user stays out of the ordinary audience for that message. A deletion
or archived conversation makes the message unavailable for both audiences.
These checks cannot recall a notice already published.

When a visible conversation acknowledges a message before its notification
job runs, a selected person can still receive the mention during the first
ten seconds after send. A retry or restart never resets that window. The
normal eligibility checks still apply to unread mentions. See the
[active conversation policy](../../frontend/notifications/sounds.md) for
what the browser shows and plays.

## What Commits Where

| Boundary | Recorded fact |
| --- | --- |
| Private messaging Fabric commit | Accepted message, durable job, fixed candidate audience and notification path. |
| Current eligibility checks | Active canonical membership, history boundary, unread position, current user/organization and staff role/property policy narrow that audience. |
| SYSTEM transaction | Each effect gets a permanent receipt with a generic notice or a recorded empty result. All results for a message commit together. |
| Private job completion | The worker reconciled the native receipts. This says nothing about human attention or external delivery. |

The notice contains `New message` and an opaque conversation link. Its
`metadata.zero` contains `{ version: 1, kind: 'chat', conversationId, messageId }`.
From 2.16.1 only a selected recipient gets `metadata.zeroMention: true`.
Keeping this outside the v1 tuple lets older tabs recognize a chat and
suppress a toast in a focused transcript. The internal presentation still
uses `mention: true`. The reader also accepts the earlier 2.16.0 nested
flag. The HTTP manager route reserves both representations.
New human direct and group notices also use the native `sender_id` field
for per-person preferences. Message text, display names, selection ranges
and file names stay out of the notice. Opening the conversation always
reauthorizes against canonical private membership.

The two files are **not** one distributed transaction. The final current-account
policy runs in the destination SYSTEM transaction, but a concurrent membership
change in the private conversation file can still race a generic notice. The
notice cannot confer transcript or attachment access. Do not describe this as
atomic cross-database membership revocation.

## Recovery And Idempotency

The source audience/path is fixed when its message is accepted. Recovery cannot
replace it with today's membership, expand it to newly added people, or change
the destination path after a configuration update. The first native publication
can only narrow candidates. Receipt replay does not reevaluate that policy into
a new notice. Deleting or expiring the visible notice does not delete its
permanent effect receipt or grant permission to resend it.

Messages without selected recipients retain the key `zero.messaging:<jobId>`.
Individual effects use `zero.messaging.recipient:<digest>`, with a stable
digest of the job and candidate IDs. The same key binds the original mention
flag and recipient across retries, even if a later edit or a read disqualifies
that candidate. The messaging job stores one representative notice ID. Each
permanent SYSTEM receipt records its own result. Pre-upgrade audiences keep
their original sender-free identity and
ordinary delivery semantics. Historical text can never produce a new
mention during recovery.

The typed presentation tuple is part of new permanent effect fingerprints.
Legacy receipts without a tuple can reconcile against their exact original
payload; this returns the original receipt without rewriting the notice,
changing its audience, resurrecting a deleted row or adding a second alert.
Unknown metadata, accessors and content-bearing cue fields remain rejected.

Only this native destination has the receiver guarantee that permits automatic
reconciliation after an interrupted call. A failed native Torrent generation can
be redispatched under the original effect identity, for at most three automatic
dispatch generations. Previous attempts/workflows remain separate facts. An
empty eligible audience is accepted as a native effect without broadcasting an
empty notice.

Known receipt schema/input conflicts go directly to review. Cancelled or missing
workflows, legacy jobs without a fixed audience, uncertain AI calls and external
channel sends do not inherit this native replay permission. A saved AI result
and a provider call with unknown outcome are different recovery cases.

## Schema And Deployment Boundary

Private migration `005` adds the fixed audience; earlier private migrations are
unchanged. SYSTEM migration `051` owns immutable native effect receipts. Startup
and receiver admission inspect that schema read-only, including immutable
receipt controls; missing or drifted controls reject admission instead of
silently repairing a ledger. Do not insert/delete receipts manually or backfill
old experimental jobs using current membership.

The [2.16.0 private realm upgrade](./configuration.md#messaging-realm-upgrade-after-2141)
adds message selections with migration `015`. New peer jobs store the
sender and audience in a versioned object in the existing private audience
column. The worker continues to read existing arrays. No manual SYSTEM
schema change or notification backfill is required.

The native notification provider is prepared before messaging and Torrent
recovery, using the same idempotent initializer used by normal Elysia startup.
Failure/stop retires its exact runtime registration and owned cleanup schedule;
it must not unregister another callback installed under the same schedule name.

## Qualification And Remaining Work

Synthetic native tests cover actual HTTP/SDK sends, current recipients, private
content absence, independent read receipts, membership removal, notice deletion,
exact command replay and restart. A deliberate error after a real destination
commit proves one notice survives reconciliation while the failed workflow is
retained. Separate source/receiver tests exercise scope separation, empty
audiences, conflicting effects, rollback and missing immutable schema controls.

Ordinary peer conversations also have sender-only review/discovery through the
same [review facade](./review.md) and native workspace. Only the current original
sender can inspect/dismiss their native-notification alert, within current
membership/history. Even a group owner cannot inspect someone else's work.
Dismissal never resends a notice or changes its earlier outcome. Support and
internal assistants retain their separate staff/current-owner review admission.

The [qualification record](../../_work/messaging-workspace-review.md) records real
browser, fresh package and Linux/amd64 source-to-bundle/worker recovery evidence
separately. Native [website support](./website-support.md) is implemented;
Messenger ingress/outbox/media and email bridging are not requirements or
framework connectors. A source test does not select an updater archive.
