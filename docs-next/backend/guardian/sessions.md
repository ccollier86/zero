---
id: zero.guardian.sessions
type: architecture
audience: [developer, agent]
owner: guardian
status: verified
visibility: internal
system: guardian
feature: page-access-and-refresh-sessions
maturity: supported
applies_to: ["2.6.0", "2.14.0"]
modes: [single-simple, single-advanced, multi-simple, multi-advanced]
reviewed_against:
  package: "@zero/framework"
  version: "2.6.0"
  commit: "b2a65aee5f103826afd484f77471a28d41fe4a86"
  snapshot: dirty
  date: "2026-10-19"
  evidence_level: source-observed
---

# Page, Access And Refresh Sessions

[Guardian index](./index.md) · [Documentation index](../../index.md)

Guardian stores durable session authority in the system database and signs
different credentials for API access and safe page navigation. The live
session is authoritative; a JWT's embedded role or tenant snapshot is not a
permanent permission grant.

## Credential Responsibilities

| Credential | Accepted use | Lifetime and authority |
| --- | --- | --- |
| Access JWT | API bearer authentication | Short lifetime; current user/auth generation and bound session are rechecked. |
| Refresh token | Session rotation | One-time use; stored by hash, bound to a durable parent session. |
| Page JWT cookie | Safe page navigation | HttpOnly view of the refresh/session family; never API bearer authentication. |
| MFA transition/setup token | MFA ceremony | Limited purpose, not a completed API session. |
| Tenant-selection credential | Multi-mode selection | Chooses a server-owned membership, not unrestricted app access. |

Access TTL defaults to `15m`, refresh TTL to `7d`. At managed app level,
`auth.accessTokenTTL` and `auth.refreshTokenTTL` override
`ACCESS_TOKEN_TTL` and `REFRESH_TOKEN_TTL`, which override those defaults.
These are startup inputs; changing the configuration is not a retroactive
extension of an already-issued session's expiry.

## Resolve Live Authority, Not Just A Signature

`TokenService.verifyAccessToken()` verifies the signed token.
`TokenService.resolveAuthContext()` additionally resolves current Guardian
authority: active account, auth generation, current runtime profile, session
status/generation, membership, tenant and MFA assurance.

Applications should normally receive this resolved context through
[managed endpoint admission](../runtime/endpoints.md), not manually decode a
JWT and trust its `role` field. A valid JWT can cease to authorize work before
its expiry because the account, session, membership or policy changed.

Browser sessions have a durable parent and refresh children. Tenant switches
replace the parent so old access/page/refresh credentials cannot retain the
previous scope. Native sessions use their own client-bound durable authority,
described in [native clients](./native-provider.md).

## Page Cookie Behavior

The page-cookie name is application-owned: `__zero_page_session_` followed by
32 hexadecimal characters derived from Guardian's persisted application ID.
It is stable across a restart of the same SYSTEM database, not derived from a
display name, browser-supplied host or client ID. Cookies do not distinguish
ports, so application ownership prevents two Zero apps on the same hostname
from replacing or clearing each other's page credentials. This is separate
from the browser SDK's own credential-storage namespace.

The cookie has `Path=/`, `HttpOnly`, `SameSite=Lax`, expiry/max-age bounded by
its backing refresh/session authority, and `Secure` for secure requests.
Guardian does not expose it to JavaScript. Apps should let Guardian issue and
clear the cookie rather than hard-code a deletion header or a cookie name.

File-router page-cookie admission is limited to GET and HEAD. An explicit
`Authorization` header takes precedence; invalid explicit credentials never
silently fall back to a valid ambient cookie. A present application cookie is
authoritative even if empty or malformed; it never falls back to another
credential. An invalid application cookie on a safe page request is rejected,
but that read-only response does not delete the cookie. A browser cannot
conditionally apply `Set-Cookie` only if its value still matches the request:
a delayed rejected document could otherwise erase a newer login or refresh.
Explicit Guardian logout and authentication-completion operations own cookie
replacement and clearing.
Unsafe methods and API routes do not gain cookie-based authentication through
this page mechanism. Native consent POST separately uses the same validated
cookie resolver under its existing native origin/consent protections; it is
not general cookie-authenticated API access. See
[native clients](./native-provider.md).

Older releases used the host-wide name `__zero_page_session`. When the new
application cookie is absent, Guardian accepts that legacy cookie only after
its own TokenService validates the live local session. A successful session
completion migrates the credential to the application-owned name. Refresh and
logout capture verified legacy ownership before retiring the old proof, so
they can clear the proven local legacy cookie afterward. An invalid or
foreign legacy cookie is not erased merely because it was presented to a
different app. This compatibility path does not admit arbitrary JWTs or skip
live session checks.

At a reverse proxy, preserve the request's HTTPS scheme correctly and configure
trusted ingress. Cookie security does not make untrusted forwarded headers
into an authentication authority.

### Stable Page Proof During Refresh

New page credentials are explicitly versioned and bind to the durable web
session, its generation and the user's security generation. A normal refresh
rotates the one-use refresh child without retiring that parent. An already
issued page cookie therefore remains usable during concurrent page navigation
and token rotation, up to its own signed expiry and the current parent's expiry.
Refresh may replace the cookie to renew its lifetime; it must not revoke the
same parent merely because the cookie token changed.

Every page request still resolves live account, session, membership, tenant and
MFA authority. Parent revocation, tenant switching, security-generation changes
and expiry invalidate the page proof. It is not a stateless permission grant
and remains unacceptable as API bearer authentication.

Older child-bound page credentials retain their exact live-refresh-row checks.
The narrow legacy format may omit its historical user-generation claim only
while that exact child remains live; security changes retire the row. New
parent proofs require both generations, and unknown versions cannot fall back
to legacy admission. Normal authentication completion issues the new format;
applications do not need a configuration change, database migration or custom
cookie-repair implementation.

## Rotate And Log Out

`POST /auth/refresh` accepts `{ refreshToken }` and returns a new access/refresh
pair, plus the active tenant in multi mode. Rotation consumes the old child
once. Never resend a bearer-only rotation after an ambiguous response.

As of 2.12, `auth.refreshReplayPolicy` defaults to `'family'`. A spent child
denies access and retires its proven browser parent, including the current
head of a recorded tenant-switch chain. This invalidates that browser's
bearer, page cookie and Sync authority. It does not revoke an unrelated
browser, bump the user generation or unpair a TV. Guardian records
`session.revoked` with reason `refresh-replay`. Repeating a decided proof
does not keep invalidating newer logins. Logout and already-closed parents
are not links to a new login.

Choose `'account'` to apply the stricter account-wide response for a live
family. Unlinked legacy evidence or an unprovable historical replacement
also triggers the account-wide response. Password changes, administrative
resets, account disablement and global sign-out retain their security reach
under both policies. A genuinely revoked session needs fresh sign-in.

From 2.14.0, Guardian records `session.user-scope-revoked` for each managed
user security generation change. Metadata includes the new `generation` and
the number of browser parents closed in `count`, including zero. The audit
write and generation change commit together.

The updated SDK uses a separate, cookie-neutral `POST /auth/refresh/v2`
when Web Crypto and IndexedDB are available. The first exchange binds an
operation to its signing key; this does **not** convert all browser tokens
into device-bound credentials. A new signature for the same operation,
endpoint and predecessor may recover exactly the same result for up to
120 seconds, never beyond credential expiry. A duplicate signature cannot.
The original operation, encrypted reply and rotation commit atomically.
Guardian rechecks live account, parent, tenant and successor authority.
Outside that window ordinary replay rules apply. After saving the result,
the SDK renews the page cookie through `POST /auth/refresh/page`; a conflicting
live parent returns 409 without clearing or revoking it. Keep `app.publicUrl`
equal to the external browser origin behind a proxy. Standalone auth plugins
can set `webOrigin`; otherwise the incoming request URL is used.

See [bounded browser recovery](../../frontend/runtime/scope-transitions.md#bounded-recovery)
for the cross-tab send budget and explicit recovery behavior, and
[the upgrade checklist](../../guides/stupify-auth-recovery.md) for deployment order.

In the supported browser SDK, cookie-changing credential exchanges share a
per-server cross-tab critical section covering HTTP, response consumption and
credential commit. Locking only the result commit is insufficient: a new login
response could otherwise set a cookie while an older logout response is still
pending. Operation-owned completion runs inside the admitted lock without
reacquiring it. Queued intents from a retired account/family fail before HTTP;
retry only as a fresh current-scope intent. These guarantees do not apply to
custom concurrent requests which bypass the supported SDK.

`POST /auth/logout` accepts an optional `refreshToken`, revokes that credential's
family when supplied, revokes a valid page-session family from the request,
clears the page cookie, and returns `{ ok: true }`.

Use the client refresh/logout operations instead of clearing localStorage alone.
Dropping browser state without server revocation leaves server-owned credentials
alive. Conversely, a logout success should retire protected client caches and
subscriptions, not merely redirect while retaining rows.

Invalid refresh returns `INVALID_REFRESH_TOKEN` (401) without setting or
clearing the ambient cookie. A cookie still present is not proof of access.
Multi refresh with no longer available active membership fails closed.

## Fabric Commit Admission

In a managed Fabric runtime, asynchronous web-session issuance, refresh rotation,
tenant-session replacement and page-session revocation reserve a fair exclusive
authority turn before their narrow synchronous persistence step. The same entry
is used by registration, password changes/recovery, managed administrative
user/MFA/property/role/tenant changes, API-key management and membership grants.
Native code exchange, refresh-family rotation and managed revocation/consent
also use it. Admission waits
at most five seconds; password verification and token signing stay outside that
turn; email/provider I/O does not hold it either. No SQLite transaction or write
lock is held while waiting. Already admitted
actor work can finish, but later shared work cannot continually overtake queued
authentication.

Read-only automation status/count requests do not occupy shared commit leases
while awaiting their actor response. They retain current-authority checks
before and after the read. Mutating source operations keep their commit leases
until their SQL phase is proven settled; without that proof, indeterminate
writes retain them until the actor's settlement is known. A request-bound
SQL-finished message does not acknowledge its hot snapshot or resolve the write.
See [the separate SQL/durability boundaries](../fabric/concurrency.md#guardian-authority-coordination).

Admission is not a permission grant. Account eligibility, security generations,
session/revocation state, tenant authority and configured completion gates are
still validated at persistence. Refresh consumption uses the current commit-time
clock, not the pre-wait timestamp. The final authority-revision and cross-process
file fences remain in force. Direct synchronous control-plane callers retain
their nonwaiting, fail-closed commit behavior.

Framework stores join the gate through their existing opaque transaction-domain
identity; no raw database, new application facade or ambient async permit is
exposed. Domain services keep their own synchronous transaction/rollback
semantics. Custom server code must not hold an SQL transaction across an await,
or wrap hashing/email work inside a commit permit.

The admitted **queue turn** is distinct from a local exclusive **commit lease**.
Actual local shared/exclusive leases remain scoped to each SQLite commit/rollback.
The synchronous turn also lets a committed Guardian mutation finish its pinned
identity-projection callbacks before the next queued authority operation starts.
It does not keep an exclusive commit lease across those application writes,
and asynchronous work cannot inherit the turn. This distinction prevents
first-user/admin creation from conflicting with its own anchor delivery while
preserving FIFO admission and all final revision/file fences. See the
[regression report](../../../docs/auth/commit-admission-projection-regression.md).

File-backed deployments also wait for the OS-backed cross-process fence before
starting that synchronous operation, sharing the same five-second total budget
with the local queue wait. A source actor in another process must not turn a
healthy session rotation into an immediate conflict after local admission.
The file fence stays exclusively owned for the narrow synchronous turn; final
Guardian guards and settled in-process projection guards borrow that same
runtime's ownership in sequence. They still check file identity, authority
revision and the operation's current authorization. Foreign processes remain
excluded. The borrowing privilege cannot be forged, nested, reused or carried
across an await; unsettled guards produce an unknown, non-replayable outcome.
This is admission-lock acquisition, not automatic retry of authentication or a
committed write. It does not promise a latency bound independent of storage
capacity, existing actor work or host load.

An exhausted queue/deadline or a genuine unresolved final-fence conflict can
still return HTTP 409 `AUTH_COMMIT_CONFLICT` with a not-committed outcome. This
is not a bad-password result. Do not bypass final checks or hide persistent
contention behind unbounded login retries. See [error handling](./errors.md)
and [Fabric concurrency](../fabric/concurrency.md).

This correction needs no database migration, password reset, data rewrite or
placement change. Hot placement remains supported. Update the framework archive
and redeploy; identify same-version `2.6.0` archives by their source commit and
archive hash, as described in the [upgrade guide](../../guides/upgrade.md).

## Restore Without Showing A Previous Scope

Frontend auth restoration and data readiness are distinct. Wait for the auth
client's restoring state and authorization scope transition before showing
protected collections, pending mutations or tenant-sensitive panels.
A completed unauthenticated state must show public login/bootstrap pages;
a revision increment after anonymous sync reset is not an ongoing restoration.

Normal refresh, startup restore and browser session replacement use bounded
credential-lock and response-body operations. Transient network/server errors
retain recoverable proof while protected data remains hidden; definite
credential rejection retires the session. A rebuild alone should not invalidate
a session whose SYSTEM authority and signing material remain intact. If the
authority really changed, recovery must settle to a usable signed-out state,
not require manual cookie deletion. See
[bounded browser recovery](../../frontend/runtime/scope-transitions.md#bounded-recovery)
for the SSR/browser reconciliation flow and its explicit Retry/Sign out paths.

Startup restoration serializes refresh rotation and current-user hydration in
one browser credential-lock operation. A second tab cannot legitimately rotate
the same family in the gap before that identity lookup is committed. Stale
results are still rejected after logout, family replacement or disposal; the
fix does not weaken credential-revision checks.

A tenant/user/authority change retires rows, selection, queued edits and stale
request completions. Do not copy protected data into an unscoped application
store that survives those changes. See [reactivity](../../concepts/reactivity.md).

## Signing Keys And Public Keys

`AUTH_SIGNING_KEY`, when configured, is a private JWK represented as JSON or
base64 JWK; PEM is not the accepted input. Otherwise managed Guardian persists
a generated ES256 key pair in system SQL. This is token signing material, not
a service API key or HMAC secret.

`GET /auth/jwks` exposes the public JWK Set. External signature verification
alone does not reproduce Zero's current-session, generation, tenant or
permission checks. Never embed the private key in a frontend/native SDK.

## Background Work And Revocation

For trusted background execution, capture a non-credential authority reference
through the supported server service boundary and re-resolve it at admission
and commit. Do not persist raw bearer or refresh tokens in workflow memory.
An authority reference is not a permission bypass: it must fail when its
account/session/membership authority is no longer current.

The service-lifecycle and exact callback fencing rules are in
[service boundaries](../../concepts/service-boundaries.md). Local user mirrors
are not authentication records.

## Related Guides And Next Steps

- [Configuration](./configuration.md) gives exact startup inputs and interactions.
- [Login](./login.md) covers password and account gates.
- [Tenancy](./tenancy.md) covers selection and scope replacement.
- [Identity projection](./identity-projection.md) separates canonical users from FK anchors.
- [API keys](./api-keys.md) provides non-session app credentials with explicit admission.
- [Upgrade guide](../../guides/upgrade.md) separates source availability from an installed release.
