# Guardian sign-in with Google and GitHub

This plan covers ordinary accounts on the web and the hosted browser step for Zero desktop and mobile clients. Organization directory import, domain admission and enterprise SSO remain separate projects.

## Product and configuration

- Bundle two optional server adapters. Enable either or both under `auth.social` with a boolean and standard environment credentials or an explicit server-only credential pair. Derive callbacks from the pinned app public URL. Require HTTPS outside loopback. Reject incomplete configuration before serving.
- Advertise only enabled provider names and effective signup availability through Guardian discovery. Hide both during initial owner setup. Preserve password flows and existing custom button overrides.
- After provider consent, resume the page that initiated login. Existing bindings pass through normal Guardian account checks, MFA, profile, tenant and session completion. New users on open installations choose a local username and recovery password once. Respect local email verification and registration policy. Allow operators to disable social registration separately.
- Existing owners can connect a matching verified identity from Security with a fresh password and their current session. Never auto-link by email. Disconnect with a fresh password, remove the binding and revoke sessions. Preserve password access on disable.

## Implementation and trust boundaries

1. Add an additive SYSTEM migration for unique provider subject bindings and bounded, expiring browser transactions. Keep both private. Bind a new account in its provisioning transaction and cascade on rollback.
2. Use fixed OAuth endpoints, authorization code plus S256 PKCE, browser-bound state and provider-specific callbacks. For Google verify signed OIDC ID tokens including issuer, audience, expiry, nonce and verified email. For GitHub read the stable numeric ID and verified primary email. Discard upstream tokens after verification.
3. Bind each callback to a random HttpOnly cookie and a one-use server record. Encrypt temporary data, check expiration and claim before network work. Require same-origin POST completion. Keep upstream credentials, codes, tokens and errors out of the page URL, persistence and logs. Limit return targets to local paths.
4. Preserve Zero native authorization continuation through the hosted browser, including enrollment. Keep the separate Zero consent, exact redirect, state, nonce, PKCE, code exchange and native session policies. Register each native app with Guardian. Only Guardian talks to upstream identity providers.
5. Connect the SDK and existing Zero forms and security panel. Use normal completion and session replacement. Document operator setup, rollback, SDK and device behavior.

## Acceptance and rollout

- Exercise disabled and mixed configurations, bootstrap, closed registration, account collisions, both provider protocols with synthetic fixtures, missing or substituted proofs, duplicate and expired callbacks, parallel consumption, stale sessions, revocation and MFA.
- Exercise a populated schema upgrade, managed server wiring and the Zero native browser round trip with desktop loopback and mobile callbacks. Verify client forms, SDK and no-emit types. Review for secret exposure and backwards compatibility.
- Publish source documentation with qualification limits. An updater archive, real provider registration, live device qualification and consumer rollout are separate operations.
