---
id: zero.native-auth.framework-client
type: how-to
audience: [developer, agent]
owner: native-auth
status: draft
visibility: internal
system: native-auth-sdks
feature: public-typescript-client
maturity: supported
applies_to: ["2.1.1 framework source; independent SDK previews are not released", "2.14.0", "2.14.1"]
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

# Use The Framework Native Client

[Native SDK index](./index.md) · [Documentation index](../../index.md)

`@zero/framework/native` supplies the platform-neutral TypeScript client.
It owns OIDC/PKCE, session rotation, callback validation and same-origin
authenticated fetch. It does not supply an operating-system keychain,
browser session or deep-link/loopback listener for every host platform.

## Construct With Explicit Host Adapters

```ts
import {
  createZeroNativeAuth,
  type NativeSecureVault,
  type NativeSystemBrowser,
  type NativeCallbackAdapter,
} from '@zero/framework/native';

// Host assembly fragment: adapters are implemented and audited by the host.
export function createInstalledAuth(
  secureStorage: NativeSecureVault,
  browser: NativeSystemBrowser,
  callback: NativeCallbackAdapter,
) {
  return createZeroNativeAuth({
    serverUrl: 'https://app.example.test',
    clientId: 'example-desktop',
    secureStorage,
    browser,
    callback,
    redirectUri: 'cc.example.desktop:/auth/callback',
  });
}
```

Register that client/callback on the [Guardian provider](../guardian/native-provider.md).
`createZeroNativeAuth` derives the /auth issuer from serverUrl.
The lower-level `createNativeAuthClient` accepts issuer, vault, browser and
callbacks directly. No client secret is accepted as a credential contract.

## Adapter Responsibilities

| Adapter | Required contract |
| --- | --- |
| NativeSecureVault | Async get/set/delete of issuer/client-bound secret storage. |
| NativeSystemBrowser | Opens validated authorization in the external browser; optional close. |
| NativeCallbackAdapter | prepare() arms capture before browser opens and returns a session. |
| NativeCallbackSession | Concrete redirectUri, waitForCallback(signal), dispose(). |
| NativeCryptoAdapter | Secure randomBytes and async SHA-256; WebCrypto default. |
| NativeFetch | Standard async Request/fetch shape; global fetch default. |

Refresh credentials and pending PKCE state belong in a real host secure store.
localStorage/plain preferences are not an interchangeable secure-vault adapter.
Only the host can establish OS permissions, callback ownership and browser
lifecycle guarantees; TypeScript structural typing cannot certify them.

## Durable installation credentials

In 2.14.0 opt in with `createZeroNativeAuth({ ...options, durableRefresh: true,
refreshProofSigner, secureStorage })`. Use the [issuer setup](../guardian/native-provider.md#negotiated-installation-proof-in-2140)
first. Keep a stable, protected P-256 key. A transactional vault implements
the original methods for PKCE and these additional methods for session data.

```ts
interface SessionStorage {
  withSessionLock<T>(key: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T>
  readSession(key: string): Promise<{ revision: string, value: string | null }>
  compareAndSetSession(key: string, expectedRevision: string, value: string | null): Promise<boolean>
}
```

The host must provide a monotonic `performance.now()` clock in addition to the
trusted wall clock. Each local stage and lock admission has a five-second cap.
The token request including challenge has a ten-second cap. The overall
renewal deadline still wins if it comes first.

Coordinate all processes sharing that credential. Cancel queued lock admission
on abort, release ownership in a finally block and keep storage transactions
short. Re-read committed data after admission. Store the whole encrypted
envelope and its new revision atomically. Return true only after durable
commit, false on stale revision, and throw on unknown storage failure.
Advance the revision even when deleting an empty value. Never reuse a
revision or return an empty record on I/O failure. Migrate any existing
session, pending operation and installation key together. Test power loss,
blocked saves and sign-out racing a delayed writer on the target OS.

From 2.14.1, if the initial approval write loses its acknowledgement or
readback, the SDK reports `NATIVE_AUTHORIZATION_COMMIT_PENDING` with
outcome `pending`. Withhold access and retry `refresh()` on the same client
with backoff. It re-reads the committed grant under the installation lock
and validates a renewal. An unchanged revision remains pending. A different
grant supersedes this attempt. On cold start, use normal `initialize()`.
Never resubmit the authorization code or erase the vault on a timeout.
An explicit false CAS result still rejects the stale approval.

Keep the storage namespace unique to the issuer, edition and client ID.
If the SDK reports `NATIVE_VAULT_SCOPE_MISMATCH`, correct the namespace
before retrying. The SDK preserves the other client's stored credentials
and refuses to send them to the configured issuer.

A renewal persists an attempt before dispatch and validates identity before
committing the successor. One owner covers the queue, signing, challenge,
transport, validation and save under `networkTimeoutMs`. Timeout can leave
an unknown outcome. Retry from committed storage. Do not erase the session,
mint a replacement operation, or send a raw credential from an app retry loop.
Missing capability or storage fails closed. Keep v2 enabled for enrolled hosts.

Normal access checks start renewal roughly three minutes before a 15-minute
expiry, with jitter and allowance for slow commits. The SDK uses the earlier
wall or monotonic deadline. It does not start an unattended keepalive.
Check access on wake and foreground. A heartbeat may set
`useUnexpiredAccessToken: true` while an active renewal runs. Respect the
application's independent lease deadline.

Read `NativeAuthError.outcome` or `state.error?.outcome`. For `transient`,
`pending` or `storage_locked`, have one owner schedule a retry using
`nativeRefreshRetryDelayMs(consecutiveFailures, error.retryAfterMs)`.
The helper applies jitter and backs off to one minute, respecting a longer
issuer delay. The SDK handles the nonce retry itself. A remaining
`clock_challenge` or `invalid_proof` calls for transport and signer checks.
Use `NATIVE_STORAGE_LOCKED` for temporary host lockout and
`NATIVE_REFRESH_KEY_LOST` only for confirmed loss. From 2.14.1 a different
installation thumbprint also yields `key_lost`. The SDK stops using the
bearer and preserves the saved binding. Restore the original signer or
obtain fresh approval. On `key_lost`, `denied`
or `approval_required`, withhold access and follow the appropriate repair or
authorization flow. Never infer successful authentication from a cached user.

## Restore, Sign In And Register

Call initialize() once through the owning runtime; it loads the stored session
and refreshes/revalidates before exposing it as authenticated. States are
uninitialized, anonymous, authorizing, authenticated and error.

signIn({loginHint?,signal?}) runs the external browser flow.
signUp() sends registration intent through the same server ceremony.
completeAuthorization(callbackUrl,signal?) supports trusted callback routing
when the host delivers a URI. Callback values are secrets; do not forward
arbitrary URI strings from untrusted UI as proof.

The flow arms callback capture, durably stores pending proof, then opens the
browser. The SDK validates the returned callback, code/state/nonce/issuer and
ID token. Returning from browser launch alone is not authenticated success.

Guardian may require verification, password recovery, MFA or tenant selection
inside the browser. The native client does not show a separate password form
that bypasses those policies.

## Observe Safe State

state includes validated identity claims, optional activeTenant and sanitized
error. subscribe(listener) returns an unsubscribe function.
getUser() returns identity claims or null, not refresh credentials.

getAccessToken() is a trusted runtime API and may refresh before returning a
usable access token. Refresh tokens have no public accessor. Do not expose
getAccessToken indiscriminately to an untrusted webview merely because the
framework client has the method.

Clear domain caches when subject/tenant/authenticated status changes. A new
revision is not permission to keep previous-tenant rows in an app store.

## Make API Calls

```ts
import type { NativeAuthClient } from '@zero/framework/native';

export async function readAccount(auth: NativeAuthClient) {
  const response = await auth.fetch('/api/account');
  if (!response.ok) throw new Error('Account request was not accepted');
  return response.json() as Promise<unknown>;
}
```

Authenticated fetch only targets the issuer's origin, attaches the current
bearer, omits ambient cookies and uses manual redirect handling.
A 401 causes at most one serialized refresh/retry; it does not loop indefinitely.
Server permissions/resource policies still enforce the app operation.

Use replayable request bodies and idempotency for mutations that can be retried.
A generic 401 retry is not a transactional guarantee for an arbitrary external
side effect. Another origin is rejected before sending credentials.

## Tenant Sessions

listTenants() uses the owner-held client refresh proof and returns safe choices.
switchTenant(tenantId) replaces the native family, validates/persists the
replacement and publishes the new activeTenant. Discovery must advertise
supported zero_tenant_sessions v1; do not invent endpoint names against a peer
without the capability.

Tenant switching and refresh are coordinated; conflicting switches do not
race independent refresh owners. Retire application results/subscriptions
before exposing the new tenant. Current permissions remain server-derived.

## Logout And Failure

signOut() supersedes pending local work, clears session/pending vault state and
attempts bounded remote revocation. It can reject with a safe failure even when
the UI is anonymous; a local storage failure is not proof the physical vault
was successfully emptied. Check the failure and host adapter rather than
declaring all credential cleanup succeeded from the state label alone.

Errors are NativeAuthError with safe code/message/status. Do not log provider
response bodies, refresh tokens, verifier, callback URI or vault envelope.
See [configuration](./configuration.md) for timeout/clock/namespace bounds.

## Verification

Use deterministic adapters to test cold restore, expired credential, callback
state/nonce/client mismatch, replay, cancellation, timeout, refresh single-flight,
tenant replacement, sign-out failure and stale lifecycle completion.
Then verify the real OS adapters/package/cold-launch matrix before claiming
platform support.

## Related Guides And Next Steps

- [Broker/Sync](./broker-sync.md) coordinates multiple consumers and realtime.
- [Configuration](./configuration.md) lists exact options/defaults.
- [Guardian provider](../guardian/native-provider.md) registers public clients.
- [Rust/Tauri](./rust-tauri.md) keeps a Svelte shell outside credential ownership.
