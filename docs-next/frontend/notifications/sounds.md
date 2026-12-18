---
id: zero.frontend.notifications.sounds
type: reference
audience: [developer, agent, operator]
owner: notifications
status: verified
visibility: internal
system: notifications
feature: sound-and-interruption-policy
maturity: supported
applies_to: ["2.16.0", "2.16.1"]
---

# Sounds and quiet conversations

[Notification index](./index.md) · [Chat setup and upgrade](../../guides/chat-alerts.md) · [Native messaging effects](../../backend/messaging/notifications.md)

Sounds default to off. Add `notificationSounds` to the existing
`AppProvider` to enable all three categories and personal preferences.
Use a single `NotificationProvider` for automatic toasts. Keep one `Toaster`.
The [message notification service](../../backend/messaging/notifications.md)
must already be sending authorized notices.

| New live notice | Default sound | Toast with the native provider |
| --- | --- | --- |
| General notification | Glass | Yes |
| Message in another conversation | Pop | Yes |
| Ordinary message in the visible, focused conversation | Silent | No |
| Selected mention in the visible, focused conversation | Duet | No |
| Selected mention elsewhere | Duet | Yes |

A visible transcript must intersect the viewport and belong to a focused,
visible document. Hidden, inert and background panes do not count. Scrolling
up to read earlier messages leaves the pane active. The workspace registers
this automatically. A custom transcript can pair `useNotificationConversation`
with `isConversationSurfaceActive` from `@zero/framework/react`.

Use the [mixed client checklist](../../guides/chat-alerts.md#mixed-client-versions)
for older open tabs. A mention requires a [server-accepted selection](../../backend/messaging/configuration.md#participant-mentions).
Typing a name alone never triggers Duet. The recipient gets a single cue,
even if the message includes several selections. Notices already read
before publication can be skipped. Selected mentions have a short
[delivery grace period](../../backend/messaging/notifications.md#mention-notices).

## Personal controls

`UserProfileSettings` includes **Sounds and alerts** whenever a sound category
is enabled. Use `sounds={false}` to omit that section or render
`NotificationSoundSettings` separately from `@zero/framework/react`. Changes
take effect immediately, independently of the profile Save button.

- **Do not disturb** and **Quiet hours** pause sounds and pop-ups for all
  categories, including mentions. Quiet hours use each device’s local wall
  clock. The start is inclusive and the end exclusive. Crossing midnight
  works. Equal endpoints disable the interval.
- **Play sounds**, volume, a Silent tone and **Silence sounds by status**
  affect audio only. Status rules use a fresh, confirmed Guardian observation.
  Busy and Away do not silence anything by default. Do not disturb is private
  and does not change the availability other people see.
- In **Conversation options**, mute the conversation or mute a participant
  across direct and group chats. Each list holds up to 100 IDs. Toggle the
  same switch to undo it or clear a whole list in the profile. Person mutes
  require a sender ID, so they cannot match anonymous or older senderless
  notices. Conversation mutes still work for identified conversations.
- Preview buttons play a deliberate sample even during quiet hours. Turning
  sounds off or setting the volume to zero disables preview.

None of these choices changes who can send, notification delivery, unread
counts, badges, receipts or the workspace read policy. Custom desktop
notifications and push integrations are separate. Use the function returned
by `useNotificationInterruption()` before showing a custom browser alert.
A raw arrival callback alone does not apply the native interruption policy.

## Application options and hooks

```tsx
<AppProvider url={origin} tables={tables} auth
  notificationSounds={{
    chat: true, mentions: true, notifications: true, volume: 0.5,
    tones: { warning: 'mention', success: 'off' },
  }}>
  <NotificationProvider>{children}<Toaster /></NotificationProvider>
</AppProvider>
```

The boolean shorthand enables all categories. With the object form,
`chat` and `notifications` default to false. `mentions` follows `chat`
unless set explicitly. Set `mentions: false` for silent mentions. A disabled
category cannot be enabled by a personal preference. Application
`muted: true` disables all playback. Volume is an initial value from 0 to 1.

Tone keys are `chat`, `mention`, `notification` and the general notification
types `info`, `success`, `warning`, `error`, `system`. Values are `chat` (Pop),
`mention` (Duet), `notification` (Glass) and `off`. Type overrides fall back
to the general tone. A silent general category silences all its subtypes.

`useNotificationSounds()` exposes `enabled`, `options`, `ready`, `settings`,
`storage`, `update(partial)`, `muted`, `setMuted(boolean)`, `unlock()`,
`preview(tone)` and `status`. Replace nested maps or lists as a unit.
Wait for `ready` before editing. With [State Sync](../../backend/sync/user-state.md),
preferences follow the account and scope across devices. Writes are optimistic.
Otherwise they use local storage scoped to the account and tenant, with
session-only fallback when storage is unavailable. Enabling State Sync
later starts with the account settings. It does not upload local preferences.

## Browser delivery

The first trusted click, key or preview can unlock playback. Media status
can be `disabled`, `loading`, `locked`, `ready`, `blocked` or `unsupported`.
Play a preview from a user gesture to retry blocked media. Browsers and the
operating system retain control of audio. No old cue is replayed after unlock,
unmute, focus change, session restoration, catch-up or reconnect.

A 750 ms interval coalesces bursts in one mounted application. One mention
may interrupt an ordinary cue during that interval. Adjacent mentions also
coalesce. Different tabs and devices have independent audio owners.
Keep the three hashed, same-origin MP3s with the browser build and permit
them in the media policy. The short cues combine synthesized tones with
[Robin Lamb’s CC0 UI samples](https://opengameart.org/content/ui-sound-effects-button-clicks-user-feedback-notifications).
No external sound provider or runtime download service is required.
