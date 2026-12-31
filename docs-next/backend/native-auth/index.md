---
id: zero.native-auth.index
type: index
audience: [developer, agent]
owner: native-auth
status: draft
visibility: internal
system: native-auth-sdks
feature: overview
maturity: supported
applies_to: ["2.1.1 framework source; independent SDK previews are not released"]
modes: [native-client, multi-tenant-native, desktop, extension]
reviewed_against:
  package: "@zero/framework"
  version: "2.1.1"
  commit: "a3a5f726768dac890f241a3899c0a1acb66265d9"
  snapshot: clean
  date: "2026-10-05"
  evidence_level: source-observed
related_packages:
  - package: "zero-native-auth / tauri-plugin-zero-auth"
    version: "0.0.0"
    maturity: preview
  - package: "@zero/chrome-auth"
    version: "0.0.0"
    maturity: preview
---

# Native And Extension Authentication SDKs

[Backend systems](../index.md) · [Documentation index](../../index.md)

These clients authenticate against Guardian's existing native OIDC provider.
The public client ID is safe to distribute; the installed app never receives
a shared client secret or the server's signing/provider keys.

The server and clients are separate contracts. Register the client in
[Guardian's native provider](../guardian/native-provider.md), then choose the
runtime that should own credentials.

## Standalone native clients

Use [ZeroSwift](https://github.com/ccollier86/zero-swift) for Apple SwiftPM, [Zero Android](https://github.com/ccollier86/zero-android) for Kotlin with Gradle or [Zero Rust](https://github.com/ccollier86/zero-rust) for a Rust host with optional desktop and Tauri adapters. These private repositories have independent source pins. See [native SDK setup](../../cli/tooling/dispatch.md#native-sdks) for the Zero CLI commands. The historical `zero-native-auth` preview below has its own API and lifecycle.

### Native chat

Use `zero sdk list --json` to identify the exact client sources. Install and
verify those revisions before building. Upgrade both the Zero server and its
messaging actor to source containing `d7e3223d` for the combined options below.
The original 2.21.0 updater archive predates these options. Installing an SDK
alone does not change a server. See [messaging configuration](../messaging/configuration.md)
and the [upgrade guide](../../guides/upgrade.md) before changing flags.

| Client | Direct message receipt on a history snapshot | Typing handle | Private peer photo handle |
| --- | --- | --- | --- |
| Swift | `ZeroMessage.readAt` from `client.messaging.projections.messages(in:)` | `client.messaging.typing(in: id)` | `client.messaging.peerAvatar(for: userID, in: id)` |
| Kotlin | `ChatMessage.readAt` from `chat.watchMessages(id)` | `chat.typing(id)` | `chat.peerAvatar(id, userId)` |
| Rust | `Message.read_at` from `chat.watch_messages(id, Default::default())` | `chat.typing(id, Visibility::Conversation)` | `chat.peer_avatar(id, user_id)` |

Here `chat` is the session's messaging client. Rust uses the default `sync`
feature for typing and the optional `avatar` feature for photos. The optional
Tauri plugin exposes account commands. Keep chat in the authorized native host.

- **Reads.** Sharing defaults to mutual. In that mode only a sender can
  request read details and both people must have opted in. With
  `messaging.directReadReceipts: 'required'`, omit the user switch and observe
  one history page per active view. Replace the optional Unix millisecond value
  even when the message revision stays the same. For an eligible direct
  message, either participant can show two checks when the server returns a
  time. Clear it on omission, edits, disconnection or loss of access. Only
  advance the read cursor after presentation.
  [Clearing notifications](../messaging/notifications.md) is a separate opt-in.
- **Activity.** Keep one handle per composer. Observe `watch()`, call `set` on
  actual activity and `clear()` on send, blur or dismissal. Drop stale members
  on disconnect and cancel the subscription when leaving. Reading requires
  `messaging:read`, publishing also needs `messaging:write`. Reserve staff
  visibility for authorized private support notes.
- **Photos.** Enable private Guardian avatars and opt in with
  `messaging.nativePeerAvatars: true`. Require both `profile` and
  `messaging:read` and a positive server capability. Resolve the handle in
  the active conversation, then use Swift `client.avatarData(for:)`, Kotlin
  `session.messagingAvatarData(photo)` or Rust
  `session.peer_avatar_data(&photo, max_bytes)`. Show a placeholder on
  absence or denial. Discard handles and bytes on replacement, leaving the
  conversation, account change or access loss.

## Choose The Owner

| Client | Credential owner | Distribution status |
| --- | --- | --- |
| Framework TypeScript `@zero/framework/native` | Host-supplied secure vault/browser/callback runtime. | Framework public source surface. |
| Kotlin `dev.zero:zero-android` | One client per account, Android Keystore and browser callbacks | Private Gradle included build for API 26+ |
| Swift `ZeroSwift` | One verified actor per account and protected Apple storage | Private SwiftPM preview |
| Rust `zero-sdk` | One verified client per account, host-owned executor and optional desktop vault | Private Cargo preview with optional Tauri plugin |
| Rust `zero-native-auth` + Tauri plugin | One Rust controller; UI receives safe command results. | Independent private 0.0.0 preview; host OS adapters not bundled. |
| Chrome `@zero/chrome-auth` | One MV3 service worker with Chrome storage. | Independent private 0.0.0 preview; real framework peer/release gates outstanding. |

The two ignored `sdk/` child repositories are not included in the framework
package or Zero create/update payloads. Do not tell an app to install them from
a registry as if 0.0.0 were a public certified release.

## Feature Guides

- [Framework client](./framework-client.md): public methods, host adapters,
  restoration, callbacks, tenant switching and authenticated fetch.
- [Broker and Sync](./broker-sync.md): one credential owner, explicit IPC trust
  and authorized realtime lifecycle.
- [Rust/Tauri](./rust-tauri.md): Rust-native engine, narrow deny-by-default
  commands and Svelte/webview integration responsibilities.
- [Chrome](./chrome.md): worker initialization, exact callback registration,
  token-free message bridge and storage trust tradeoffs.
- [Configuration](./configuration.md): complete client option/default and
  preview-package boundary reference.
- [Roadmap](./roadmap.md): adapters, release/qualification and future transport
  work that is not currently promised.

## Shared Boundaries

Use the external system browser for human login/registration/verification/MFA.
PKCE, state, nonce, issuer, audience and exact callback validation belong to
the client engine. Host adapters must provide secure storage and correct
one-shot callback capture; a publishable client ID is not an OS vault.

Guardian owns current user/membership permissions and revocation.
A native identity profile or a UI role badge is not authorization for an API
or another tenant database. [Guardian sessions](../guardian/sessions.md) and
[tenant sessions](../guardian/tenancy.md) explain server authority.

The generic TypeScript broker can expose an access-token operation to trusted
consumers. Rust/Tauri and Chrome intentionally use narrower token-free UI
surfaces. Do not collapse these into an inaccurate promise that every generic
broker message is safe for an untrusted webview.
