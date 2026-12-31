---
id: zero.guides.chat-alerts
type: how-to
audience: [developer, agent, operator]
owner: messaging
status: verified
visibility: internal
system: messaging
feature: presence-and-alerts
maturity: supported
applies_to: ["2.16.0", "2.16.1", "2.17.0", "2.18.0"]
---

# Enable presence, mentions and chat alerts

[Guides](./index.md)

[Upgrade guide](./upgrade.md) · [Chat workspace](../frontend/messaging/workspace.md) · [Sound policy](../frontend/notifications/sounds.md)

For an existing Zero messenger, reuse the app’s Guardian accounts, workflow
executor, private messaging configuration, header bell and profile. These
steps add no new app components, data tables, polling or package dependencies.

## Upgrade first

1. Check `zero-release --status`, compare the branch, full commit and SHA-256
   with the intended release, run `zero-update . --dry-run`,
   then install and run checks with `zero-update . --check` in the target app. Verify the
   matching `zero-release.json` and installed framework version.
2. Take a restorable backup and rehearse the
   [private messaging upgrade](../backend/messaging/configuration.md#messaging-realm-upgrade-after-2141)
   on a populated copy. Version 2.16.0 adds **015** after 014, a nullable
   selection column. Existing messages stay plain text. Older notices
   keep their original recipient and sender behavior. The updater installs
   code only. Start the upgraded server and confirm readiness for each
   private realm before serving the matching SDK, styles and browser bundle.
3. Rebuild and retain the three emitted MP3 assets. Confirm the app’s normal
   same-origin media and authenticated Sync routes work. Avoid mixed server
   versions writing to one private store. Rehearse restoring the matching
   backup and application build together before rollout.

In 2.17.0, [upgrade the private indexes](./upgrade.md#zero-2170-chat-inbox)
through 017. The native inbox and conversation settings share the existing
conversation mute. With messaging notifications and AppProvider sound
preferences enabled, both controls follow the same account setting. Verify
that muted conversations remain available in the inbox and active mentions
still respect the mute. No extra sound provider or per-chat handler is needed.

## Mixed client versions

Use **2.16.1 or later** on the server to preserve active-chat suppression
in 2.15.2 tabs during a rolling browser upgrade. The 2.15.2 client reads
selected names as ordinary message text and treats a selected notice as
a chat notice. Its existing chat sound setting still applies. A 2.16.1
client against 2.15.2 omits the picker and sends ordinary text. Both
directions support ordinary sends and live arrivals. Serve matching
2.16.1 assets for mention-specific audio and highlighting.

A server already on 2.16.0 uses the same private schema as 2.16.1.
No further migration is needed. This client compatibility does not permit
running old and new database writers together.

## Turn on the features you want

Merge these options into the existing server configuration. Keep the app’s
directory, group policy, storage paths, public URL and access controls.
Use the real chat page path so the bell can open the conversation.

```ts
{
  auth: { ...accounts, presence: { enabled: true } },
  messaging: { ...messaging, notifications: { path: '/' } },
  workflows: {},
  stateSync: true,
}
```

- [Guardian presence](../backend/guardian/presence.md) drives the rings,
  automatic availability, status submenu and optional status-based silence.
  The existing authenticated AppProvider discovers it from the server.
- [Messaging notifications](../backend/messaging/notifications.md) use the
  native workflow executor. Preserve an existing configured executor.
  [Selected mentions](../backend/messaging/configuration.md#participant-mentions)
  also work in the transcript without notifications.
- `stateSync: true` is optional. Enable it for account settings shared between
  signed-in devices. Without it, settings stay on the current device.
  This switch affects the app's State Sync service as a whole.

## Alerts with a floating inbox

With Zero 2.18.0, keep one authenticated provider and put the
[MessagingHost](../frontend/messaging/workspace.md#floating-chat) inside
your existing notification provider. The host uses the same presence,
mention, mute and sound policies as the page. No second alert listener
or status tracker is needed. Give the bell a real app destination. If the
app has no Messages page, use a persistent shell route and pass its
`conversation` query parameter to the host. Clear the hint after handling
navigation or open a target explicitly from a descendant with
`useMessagingLauncher().openConversation(id)`.

Check an ordinary message and a mention in a focused chat, then while
minimized. Muted chats still have an unread indicator. Check that Busy,
Do not disturb and the user's own sound settings remain effective.

## Use one client

The following shows placement. Keep the app’s current origin, tables, shell,
theme, router and toast host. Add the sound prop and, for automatic toasts,
wrap the authenticated content once. Avoid duplicating a provider, toast
host or custom arrival callback.

```tsx
import { AppProvider, NotificationProvider, Toaster } from '@zero/framework/react';

<AppProvider url={origin} tables={tables} auth notificationSounds>
  <NotificationProvider>
    {children}
    <Toaster />
  </NotificationProvider>
</AppProvider>
```

Keep the existing `NotificationCenter` and `useNotifications()` receipt
actions. The sound provider lives in AppProvider even when the app omits
automatic toasts. In [AppShell](../frontend/app-shell/header-and-account.md#guardian-status-in-the-footer)
pass the signed-in account as `user`. Include `userId: user.userId` for
explicit identity matching. A mismatched account never borrows another
person’s status. The connected `MessagingWorkspace` and
`UserProfileSettings` pick up supported controls automatically.

## Verify with two test accounts

1. Open the footer account menu on desktop and mobile. Choose Busy, check
   the other user’s ring, then return to Available. With the default policy
   an inactive connected account moves to Idle at five minutes and Away at
   fifteen. Check the direct chat’s elapsed label after another minute.
2. In a direct chat or group type `@`, filter by name and tap a current
   participant. Also try arrow keys, Enter and Escape. An unselected name
   stays ordinary text. Confirm a removed participant cannot be selected.
3. After unlocking audio, send an ordinary message and then a selected
   mention. Expect no toast for either in the active chat. Only the selected
   user hears Duet. A different thread plays Pop and a general notice plays
   Glass. Confirm badge counts and the configured read behavior separately.
4. Try Do not disturb, overnight quiet hours, a muted participant and a muted
   conversation. Check that notices still reach the bell. Choose Busy under
   **Silence sounds by status** and verify the toast still appears outside
   an active chat. Reload and switch accounts to check isolation.
5. Confirm optional controls disappear cleanly when disabled. Check ordinary
   sending, uploads, search, group history, read sharing and app-specific
   call integrations on the target build. Test a physical phone for media
   permissions, keyboard transitions and operating-system sound restrictions.
