---
id: zero.guardian.social-login
type: how-to
audience: [developer, operator, agent]
owner: guardian
status: verified
visibility: internal
system: guardian
feature: social-login
maturity: supported
applies_to: ["2.20.0", "2.20.3"]
modes: [single-simple, single-advanced, multi-simple, multi-advanced]
reviewed_against:
  package: "@zero/framework"
  version: "2.20.0"
  commit: "d209d15ed94980d60d73af69a757479191362e9f"
  snapshot: dirty
  date: "2026-12-18"
  evidence_level: source-observed
---

# Sign in with Google or GitHub

[Guardian](./index.md) · [Hosted forms](../../frontend/guardian/authentication-flows.md) · [Desktop and mobile](./native-provider.md)

**Available in Zero 2.20.0.** Follow the [upgrade guide](../../guides/upgrade.md#zero-2200-provider-sign-in) before enabling either provider. To print your callback URLs and server settings, run this in an updated application with your own origin.

```sh
bunx --bun zero plugins setup google github --origin https://app.example.com
```

This command only prints instructions. It leaves app files, credentials and account policy untouched.

## Enable one or both providers

Add the switches to your existing server configuration. Keep your current bootstrap, registration, tenant and MFA policies. Both adapters ship with Guardian and require no additional packages.

```ts
import { defineAuthConfig } from '@zero/framework/auth';

export const auth = defineAuthConfig({
  social: { google: true, github: true },
});
```

Pass that `auth` to `createApp` with `app.publicUrl` set to the exact external origin such as `https://app.example.com`. A standalone `createAuthPlugin` uses `webOrigin`. Include the scheme and any nonstandard port. Use HTTPS in production. Local development also accepts HTTP on localhost, 127.0.0.1 or [::1] where the provider allows it. Serve the forms and Guardian on the same origin.

1. Create a **Web application** OAuth client in [Google Auth Platform](https://developers.google.com/identity/openid-connect/openid-connect) or a [GitHub OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app). Configure consent and the intended test or production audience. For each environment use its own registrations and credentials.
2. Register the exact callback for each enabled provider and put its credentials in the server's secret environment. Every serving instance needs the same values.
3. Apply SYSTEM migration 056 with the normal migration runner, restart the app and complete [owner setup](./bootstrap.md) with Guardian. Open the ordinary login page. The enabled choices should appear alongside password login.

| Switch | Callback for the example origin | Server variables |
| --- | --- | --- |
| `google: true` | `https://app.example.com/auth/social/google/callback` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| `github: true` | `https://app.example.com/auth/social/github/callback` | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` |

Omit a provider or set it to `false` to leave it off. A server secret manager can supply `{ clientId, clientSecret }` in place of `true`. An enabled adapter with missing credentials stops startup. Keep raw configuration out of browser bundles, native apps, telemetry and serialized page props. Redact query strings on callback paths in reverse-proxy access logs.

## Decide who can sign in

- **Returning users** select their connected provider. Guardian uses Google's validated subject or GitHub's numeric user ID. A changed email or username never reassigns the account. Existing suspension, forced password change, email verification, MFA, required profile and tenant selection rules still apply.
- **Existing password users** sign in with their password first. In `UserProfileSettings` under **Account security**, choose **Connect**, confirm the current password and authorize the matching provider account. The verified address must match the Guardian account. Matching email alone never creates a link. The same web session must finish the operation. Each user can have one identity per provider.
- **New users** can register only after bootstrap when regular registration is public and `auth.social.registration` is enabled (the default). They confirm their account details and choose a local password once so they can recover access if the provider is disabled. Configure `social: { google: true, registration: false }` for existing accounts only. The first owner always uses normal bootstrap.
- **Disconnect** asks for the current password, removes that binding and revokes the user's sessions across devices. The user signs in again with the local password or another connected provider. Explicit changes produce `account.social-linked` and `account.social-unlinked` audit events.
- **Organizations** continue to use Guardian invitations, memberships and role assignments. Ordinary provider sign-in conveys no Workspace, domain, organization or administrator privileges. Use Guardian's [email verification](./email-verification.md) when current mailbox possession matters. [Google documents limits on third-party addresses](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).

## Desktop and mobile

Keep the native app's existing [Zero client](../native-auth/framework-client.md) and the [hosted login flow](../../frontend/guardian/native-ui.md). Register the native redirect **with Guardian**. Register only the web callback above with Google or GitHub. A minimal server example with both types of native clients follows.

```ts
export const auth = defineAuthConfig({
  social: { google: true, github: true },
  nativeApps: {
    issuer: 'https://app.example.com/auth',
    clients: [
      { clientId: 'desktop', name: 'Desktop', redirectUris: ['http://127.0.0.1/oauth/callback'] },
      { clientId: 'mobile', name: 'Mobile', redirectUris: ['com.example.mobile:/oauth/callback'] },
    ],
  },
});
```

Use the OS browser or system authentication session. A desktop loopback listener may choose a dynamic port. Mobile apps can also register an exact claimed HTTPS link and configure the matching OS handler. Use the same browser through sign-in and consent. Preserve the validated native `redirect` query when switching hosted pages. After Guardian finishes account and MFA checks, the user approves the original native request. The app validates its state, exchanges the Zero code with its own PKCE verifier and validates the issuer, signature, audience and nonce. It receives only Zero credentials. There is no provider-specific SDK or client secret in the app.

## Custom web forms

`GET /auth/config` adds `socialProviders` and `socialRegistration` only when enabled and past bootstrap. Leave `socialProviders` unset on `LoginForm` and `RegisterForm` to use discovery. Supplying your own array, including an empty one, overrides the packaged buttons. Mount `UserProfileSecurity` on a routable page for account management.

The browser SDK, `Client` and `useAuth()` expose the following operations. The hosted components handle the redirect and completion steps automatically.

| Operation | Behavior |
| --- | --- |
| `startSocialLogin(provider, returnTo)` | Pass the current root-relative path including query and fragment. Navigate the same tab to the returned `url`. |
| `finishSocialLogin(provider, attemptId)` | Once back, consume the single `zero_social` marker, remove it from history and call once. Handle normal login continuations or `{registrationRequired: true, provider, email, attemptId}`. |
| `registerSocial(provider, params)` | Send the returned attemptId, username, password and optional firstName, lastName, mfaEnrollment and nativeContinuation. Guardian supplies the verified email. Handle the normal registration response. |
| `listSocialLinks()` | Returns connected, enabled provider IDs for the signed-in web user. |
| `startSocialLink(provider, returnTo, password)` and `finishSocialLink(provider, attemptId)` | Navigate to the returned URL and complete on the same signed-in security page. |
| `unlinkSocialProvider(provider, password)` | Disconnect and clear the acknowledged session. |

With required Sync, use the [2.20.3 browser client or later](../../guides/upgrade.md#2203-sign-in-with-required-sync).
Earlier clients could interrupt a return after removing the marker if the server
rejected a signed-out socket. Keep normal auto-connect enabled for live apps.
Cancellation shows a specific message and leaves the form ready for a fresh attempt.
Never replay a consumed marker.

For custom forms, read exactly one `zero_social` query parameter. Split its `provider.attemptId` value at the dot. Accept only `google` or `github` and a 43-character base64url attempt ID. Strip the marker with `history.replaceState` before any asynchronous work. Keep the returned enrollment ID on the form that displayed that email. A later tab can replace the provider cookie, in which case the stale form must restart. This public ID alone confers no authority.

The SDK calls `POST /auth/social/{provider}/start`, `finish`, `register` and `unlink`, plus `GET /auth/social/links`. Guardian handles the provider's GET callback itself. Redirects use one short-lived HttpOnly cookie per provider. State and S256 PKCE bind the browser and provider, and Google also checks an OIDC nonce. [GitHub authorization](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) requests only `user:email` and requires a [verified primary email](https://docs.github.com/en/rest/users/emails). Google uses `openid email`. Guardian discards the upstream tokens.

## Upgrade, verify and disable

Migration 056 adds private SYSTEM tables for bindings and encrypted, ten-minute login attempts. It infers no links from old user records. The file-backed managed server with `migrate: false` requires the complete schema before activation. Deploy migration and compatible code together. Check your existing password login, registration policy, account linking, required MFA and a real device consent round trip in staging before rollout.

Source checks cover a Chromium Google connection and login, GitHub desktop loopback and mobile scheme authorization with consent and PKCE, and the managed app's provider discovery. All upstream responses were synthetic. Live provider registrations and physical devices remain unverified.

If a callback expires, the user changes browser, starts a second attempt for the same provider, or an operator rotates the secret mid-flow, restart from the login page. `SOCIAL_LINK_REQUIRED` directs an existing user to sign in locally and connect. `SOCIAL_SIGNUP_DISABLED` means new enrollment is closed. A rejected or cancelled provider flow never establishes a session.

To turn everything off set `auth.social: false` and restart. Keep migration 056 and the stored bindings. Previously issued Guardian sessions follow their ordinary lifetimes and revocation policy. Revoke affected sessions separately for incident response. Do not roll a migrated database back to an older registry without a supported restore path.
