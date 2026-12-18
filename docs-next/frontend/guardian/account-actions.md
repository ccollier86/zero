---
id: zero.frontend.guardian.account-actions
type: reference
audience: [developer, agent]
owner: guardian
status: verified
visibility: internal
system: guardian
feature: password-email-and-property-forms
maturity: supported
applies_to: ["2.10.0", "2.10.1"]
modes: [single-simple, single-advanced, multi-simple, multi-advanced]
reviewed_against:
  package: "@zero/framework"
  version: "2.10.1"
  commit: "6b1d103c307c5a4eb334dfc79404a01f1705781f"
  snapshot: dirty
  date: "2026-11-02"
  evidence_level: source-observed
---

# Password, Email And Account-Property Forms

[Guardian frontend index](./index.md) · [Documentation index](../../index.md)

These components use the public account SDK through
[auth hooks](./auth-hooks.md). They handle presentation and awaiting operations;
the backend owns action tokens, identity verification and property writers.
Import from `@zero/framework/components/auth`.

## ForgotPasswordForm

`ForgotPasswordFormProps` accepts:

- `onSubmit?(email, nativeContinuation?): Promise<void>`: optional custom
  request callback; otherwise the standard `forgotPassword` method is used.
- `onBack?()`, `loginHref` (default `'#login'`).
- `respectEmailPolicy` (true), `unavailable`, `className`.

The form checks public email/recovery policy, shows distinct pending/error/
unavailable states and waits for the request promise before showing received
confirmation. Its wording deliberately says “If an account exists…”; it must
not expose account enumeration or claim confirmed delivery. A custom callback
must preserve that privacy and handle its own approved transport.

After acknowledgment, the form displays a live “For security, wait another
5 minutes…” message (using the app's configured public cooldown) and disables
**Request another link** until it expires. Expiry enables an explicit resend;
it never sends automatically. Rapid submit is locked, retired client/link
callbacks are ignored, and a failed request does not claim receipt. The
public `accountEmails.passwordResetRequestCooldownMs` policy is identical for
every address; older servers use five-minute guidance. The countdown is local
to the mounted form, not an exact report of private backend suppression or a
promise that a future send will bypass other security limits.

```tsx
import { ForgotPasswordForm, PasswordActionForm } from '@zero/framework/components/auth';

export function RecoveryPages({ token }: { token?: string }) {
  return token
    ? <PasswordActionForm token={token} mode="reset" loginHref="/login" />
    : <ForgotPasswordForm loginHref="/login" />;
}
```

## PasswordActionForm

`PasswordActionFormProps`: `token?`, `mode?: 'auto' | 'reset' | 'setup'`
(auto), `loginHref` (`'#login'`), `forgotPasswordHref` (`'/forgot-password'`),
`onSuccess?`, `className?`.

The owning route reads the current `token` query parameter from the emailed
link and passes it as `token`. **The native password form no longer asks users
to find or paste an “Email token.”** Do not substitute a session cookie or
invent a token from an account identifier. Missing, invalid, expired, already
used and wrong-kind links have separate human-readable recovery states. Reset
recovery links to `forgotPasswordHref`; setup recovery tells the user to ask
their administrator for another setup email. Recovery navigation never sends
an email automatically. Supply the real app route hrefs when not using the
standard pages.

Auto mode follows a successfully inspected action; an explicitly mismatched
mode fails closed. A temporary service/network failure, a malformed response or
a 15-second stalled inspection offers **Retry link check**. It repeats only
the read, using the same proof; it does not consume the link or resend email.
Inspection is cancelled on retirement. Native SDK
`inspectActionToken(token, signal?)` also accepts optional caller cancellation.
Backend expiry, consume-once, current-account and password validation remain
authoritative at final submission.

The form checks password length/matching before dispatch and uses an immediate
duplicate-submit lock. It clears password inputs after completion or an
unresolved result. Only an explicit password-updated response for the inspected
account displays success. A lost/ambiguous write response gives sign-in/recovery
instructions without automatic replay or a misleading “safe to retry” button.
The exact native `AUTH_COMMIT_CONFLICT` 409 with `retryable: true` denotes a
verified rollback; it permits a manual read-check and another user-entered
save, not automatic resubmission. Generic retryable flags do not prove rollback.
A host `onSuccess` exception cannot undo the accepted password update. Token,
mode, client replacement and unmount retire old drafts and callbacks. An actual
auth continuation still uses the shared continuation component.

Resetting while already signed in still retires the old authorization scope.
A bounded, memory-only display receipt carries the exact acknowledged
client/link/action result across that required AppProvider remount, so the new
form shows success rather than rechecking an already-consumed link. It contains
no password, is not serialized into auth storage/logs, matches the SDK's exact
current completion, and cannot confirm another link/account/client. If a
managed hydrated document must be replaced, AppProvider instead performs a
full navigation to its configured `loginPath` after the core acknowledges
both the password update and current anonymous page-session cleanup. It does
not reload the consumed proof URL or retain the old private loader subtree.
Configure `AppProvider.loginPath` for a nonstandard sign-in route; a form's
`loginHref` controls its inline continuation, not this document security boundary.
An independent hard refresh of the old link still revalidates it normally.
This is UI continuity, not
new authentication authority, a durable audit receipt or permission to replay.
The remounted confirmation does not rerun an old view's `onSuccess` callback.

Named `username`, `newPassword` and `confirmPassword` fields carry standard
`username`/`new-password` autocomplete semantics. The account field is read-only
and visually hidden; passwords remain sensitive inputs. These semantics help
password managers identify the account but cannot guarantee a particular
extension's vault-update behavior. The form uses POST semantics, and native
proof requests/recovery links suppress token-bearing referrers. Action requests
are not cached. Form diagnostics contain action/error codes, not raw errors,
passwords, tokens or full email links. Keep the owning auth page private/no-store
and exclude its secret query string from analytics and infrastructure logs.

The default five-minute resend cooldown and enumeration-resistant public
responses are **unchanged**. A consumed link does not reset that request window.
The request confirmation explains the waiting period with a countdown; a
200 response is not proof that another email was sent. Read
[password recovery](../../backend/guardian/password-recovery.md).

## EmailVerificationForm

`EmailVerificationFormProps`: `token?`, `email?`, `loginHref`
(`'#login'`), `onSuccess?`, `className?`.

It supports explicit/manual tokens, inspection, email-verification type checks,
verification and a resend email form. Inspection can supply the account email
as a hint. Invalid/expired/used links show the mapped safe lifecycle message;
success may still require MFA/tenant continuation. The component does not grant
access merely because a token-looking string appears in a URL.
See [canonical email verification](../../backend/guardian/email-verification.md).

## ChangePasswordForm

`ChangePasswordFormProps` contains `onSuccess?` and `className?`.
It asks for current/new/confirmation passwords, checks length/match, and awaits
`changePassword(current, next)`. On acceptance it clears all password fields,
shows feedback and invokes success. It is an authenticated current-user
operation, not an administrator reset UI; use the adaptable administration
control plane for administrator-issued reset/setup actions.

The unreleased structured-modal integration also accepts
`modalContext?: ModalContext<void>` and `formId?: string`. When context is
supplied, the manager owns the title, close control, footer and safe error
presentation; the form omits its duplicate header and submit button. Associate
the footer's `submit: true` action with `formId`, using an `onClick: () => false`
fallback. The existing native form owns validation and the single Guardian
operation, and accepts the exact context only after `changePassword` resolves
and all password fields are cleared. Do not close it from `onSuccess`.

Managed mode aggregates dirty/pending state and locks the frame while the
operation is admitted. Length/mismatch errors and rejected acknowledgments keep
the draft open; retired lifetimes cannot surface late errors or accept another
dialog. The profile security section uses this managed composition. A failing
success notification does not undo or replay an accepted password rotation.
See [modal forms](../modals/forms.md) for the shared native-submit and lifecycle
contract. Password verification and credential rotation remain Guardian-owned;
these presentation inputs do not add a transport or cancellation guarantee to
the underlying account operation.

## UserPropertiesForm

`UserPropertiesFormProps` accepts `title` (Account settings),
`description` (settings this app lets you control), `emptyState` (null),
`onSuccess(properties: Record<string, string>)`, `className`, and
`disableSaveWhenUnchanged` (default **true** in the 2.10 candidate).

The form renders the public self-editable property descriptors rather than all
stored properties. Boolean/string/number/select presentation follows the
descriptor. Without a user it renders null; public-config failure shows
loading/error; no fields renders the configured empty state.

```tsx
import { UserPropertiesForm } from '@zero/framework/components/auth';

export function ProfessionalSettings() {
  return <UserPropertiesForm title="Professional profile" disableSaveWhenUnchanged />;
}
```

The 2.10 candidate compares only currently self-editable fields with their
accepted typed baselines. Save starts disabled and disables again when edits
are reverted. Enter and `requestSubmit()` cannot write unchanged fields either.
Setting `disableSaveWhenUnchanged={false}` changes the button presentation only:
it does **not** authorize empty writes. An absent optional property remains
absent; a displayed default is not silently persisted. A cleared number must
be corrected rather than being coerced into an implicit zero.

Only changed fields are submitted, sequentially, using the existing native
`setProperty` SDK. This is **not** an atomic bulk transaction. Each acknowledged
field advances its own baseline. A later rejection preserves the remaining
draft and reports partial acceptance; pressing Save again does not resend
already accepted unchanged fields. A normal save needs no follow-up GET whose
failure could falsely turn accepted writes into failures. `onSuccess` receives
the current properties plus acknowledged writes after the submitted fields
are accepted. A failing notification callback does not undo or replay them.

Inputs remain usable during a pending save. Newer typing, including an explicit
revert, is preserved. Unrelated personal-profile/auth snapshots or replacement
config objects do not clear professional drafts. Removed/restricted fields
cannot continue through an earlier queued submission. Account/client or
authorization replacement and unmount retire old callbacks. The professional
form does not submit, discard or accept the personal-profile form's draft.
Old fields are masked while the authorization boundary is unready. A temporary
config refresh failure blocks saves but retains the exact account's draft for
an explicit successful Retry; it does not turn unknown policy into permission.

An uncertain response blocks further writes, including when a concurrent field
policy refresh or temporary config outage has retired the remaining queued
fields. Recovering that same account's configuration does not clear uncertainty.
**Check saved settings** performs
a guarded read only; it never retries the mutation or claims the original
request was confirmed. The current state can be reviewed before another
explicit Save. A changed value after a read is not an operation receipt.
An older SDK property read crossing a local write is rejected with
`AUTH_PROPERTIES_READ_SUPERSEDED` instead of rolling the accepted cache back.
Request a fresh read when appropriate; do not replay a mutation in response.
Backend writer policy still forbids user edits to trusted/admin/system fields.
Use a dedicated server operation for application work that truly requires an
atomic multi-field transaction.

These changes require the qualified 2.10 archive, not an application-side
replacement of the native writer. See [upgrade checks](../../guides/upgrade.md)
and [native audit coverage](../../backend/logging/events-and-coverage.md).

## Auth Error Helpers

The auth barrel exports `getAuthErrorCode(error)`,
`getAuthDisplayMessage(error, fallback)` and `reportAuthUiError(action, error)`.
The code helper reads the structured SDK/domain code. The display helper gives
specific wording for password-change-required, suspension, registration/
bootstrap/recovery/email configuration and action-token lifecycle failures.
Generic Error messages remain user-facing; application callbacks should provide
safe messages. The report helper uses Zero's auth frontend observability
boundary, not console logging with credentials.

## Current Profile Composition And Capability Boundaries

Zero 2.6 includes the packaged [UserProfileSettings](./profile-settings.md)
organism and whitelisted ordinary account writers described below. Older
installed packages need an actual framework upgrade before these capabilities
are available.

| Account concern | Actual contract |
| --- | --- |
| Username/email | Guardian stores both. RegisterForm still defaults an omitted username to email. Own-profile policy optionally enables a separate username; email mode forbids that editor without changing old login identifiers. Verified email change is its own ceremony. |
| First/last name and expanded profile | Whitelisted `/auth/profile` GET/PATCH with expected revision, enabled/editable/required policy and accepted snapshots. Do not use privileged admin-user PATCH as a substitute. See [own profiles](../../backend/guardian/user-profiles.md). |
| Profile photo/avatar | Opt-in `userProfile.avatars`, private managed Storage receipts, browse/drop/crop/remove UI and shared profile revision. See [avatars](../../backend/guardian/avatars.md). |
| Editable additional properties | Configured string, enum, boolean and number descriptors; only user-editable definitions are projected to `UserPropertiesForm`. Trusted admin/system properties remain read-only to the user. |
| Password | Authenticated change with current-password proof; configured email-based forgot/reset/setup flows have separate action-token contracts. |
| Email/phone possession | Separate typed contact revision, truthful possession/attestation states, mailbox change with current password and optional trusted phone-verifier adapter. See [contacts](../../backend/guardian/contacts.md). |
| MFA | Email OTP and TOTP with configured policy/readiness and login-time enrollment. No SMS, passkeys, recovery codes or remembered-device implementation. See [MFA controls](./mfa-controls.md). |
| Personal API keys | Opt-in self-service list/issue/rotate/revoke, still constrained by current server capabilities and credential ceilings. See [API key controls](./api-key-controls.md). |
| Regional preferences and drafts | Typed global locale/timezone/time format/week start with inherited defaults. `usePreference`/`useFormDraft` remain separate app-owned State Sync helpers; notification preferences still need the app's real service. |
| Availability | Opt-in scoped Guardian presence, inactivity/manual status, live leases and Fabric SQL projection; never permission proof. See [presence](../../backend/guardian/presence.md). |
| Sessions and account lifecycle | Current logout/refresh exist. A current-user device list, revoke-others screen and self-delete flow remain outside this surface. The [social sign-in source preview](../../backend/guardian/social-login.md) adds linking to Account security. Administrative lifecycle actions are separate privileged controls. |

UI props can narrow these actual backend capabilities; they cannot make
missing migration/provider storage ready or grant administration authority.

The [phone input](../components/phone-input.md) remains an app-schema/form
primitive. Guardian's explicitly enabled contacts feature composes it; formatting
alone never proves number ownership or turns on SMS authentication.

## Verification And Related Guides

Check missing/invalid/expired/consumed tokens, explicit action-kind mismatch,
resend privacy, mismatched passwords and property writer rejection. Do not use
real account links or codes for component tests.

- [Authentication flows](./authentication-flows.md) own incomplete-session routing.
- [User-property backend](../../backend/guardian/user-properties.md) owns writers/defaults.
- [Password recovery backend](../../backend/guardian/password-recovery.md) owns tokens/rotation.
