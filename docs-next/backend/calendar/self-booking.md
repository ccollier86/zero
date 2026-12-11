---
id: zero.backend.calendar.self-booking
type: reference
audience: [developer, agent, maintainer]
owner: calendar
status: draft
visibility: internal
system: calendar
feature: self-booking
maturity: experimental
---

# Self-booking and invitations

[Calendar](./index.md) · [Participants](./participants.md) · [Visitor and staff UI](../../frontend/calendar/booking.md)

Omission and `false` leave
self-booking disabled. Enabling it selects the managed file-backed Calendar
profile with Jobs, workflows, Guardian, an explicit scheduling timezone and a
participant eligibility rule. A configured profile is not itself a public page.
Create the real resources and type first, then bind their accepted IDs and type
revision to an explicitly published intake. Do not use sample demo IDs.

```ts
calendar: {
  timezone: 'America/New_York',
  participants: { userEligibility: 'user' },
  selfBooking: {
    kind: 'calendar-self-booking-v1',
    publicOrigin: 'https://appointments.example.org',
    intakes: [{
      id: 'consult', revision: 1, label: 'Initial consultation',
      appointmentType: { id: visitType.id, revision: visitType.revision },
      providers: [
        { alias: 'north', label: 'North office', resourceId: north.id },
        { alias: 'south', label: 'South office', resourceId: south.id },
      ],
      requiredResourceIds: [room.id],
      stepMinutes: 30, noticeMinutes: 60, horizonDays: 30,
      identities: ['member', 'invitation', 'approved-guest'],
      mode: 'review-reserved', reviewSeconds: 600,
    }],
  },
},
jobs: true, workflows: {},
```

Each intake has a globally unique public alias. In multi-tenant mode set its
`tenantId` in **server configuration**; in single mode omit it. Sessions must
match the selected scope. Public submissions cannot supply a tenant, actor,
resource ID, busy search, target user, duration, appointment title or exception.
Treat labels and aliases as public. A member-only installation should omit
`publicOrigin` and list only `member`. No capability issues are sent automatically.

## Authority and delivery

- Member admission uses the current Guardian web session, scope and native
  participant policy. It grants no calendar discovery or details.
- A current scope manager may issue an invitation for one eligible
  `{ kind: 'guardian-user', userId }` or for an explicitly approved guest
  `{ kind: 'approved-guest', reference }`. The latter is a private 64-character
  lowercase hex handle generated from 32 random bytes by the trusted application;
  never use a raw address, patient ID or an unkeyed contact hash. A guest has
  no Guardian participant binding; the issuer is the accountable sponsor. Do
  not use the guest mode if the deployment requires a live registered account.
- Issuance requires a manager's `verifiedContact: true` attestation. The
  application verifies the contact and separately delivers the bearer over
  its approved private channel. **Possession of the bearer is the visitor proof.**
  This is not independent email/SMS verification or a second factor. Do not
  expose a token in query strings, server logs, analytics, browser storage or
  support tickets. Visitor consent to submit is not marketing consent.
- The trusted parent mints a random single-use token and returns it only after
  the writer acknowledges issuance. Stored tokens are digests; bindings include
  the owner, recipient, intake policy, type revision, resource set and purpose.
  A new issue supersedes an open invitation to that recipient for that intake.
  Lifetime is 60 seconds–7 days. Reissue requires a **new** request identity.
  Replaying issuance with its original key returns the invitation ID with
  `token: null`; revoke and reissue if delivery was lost.
- RSVP is separate. Issue with `appointment: { id, revision }` to a current
  Guardian participant. This token cannot book. The visitor may respond once
  with `accepted` or `declined`; managers inspect `responses({ appointmentId })`
  for the current revision. A changed appointment invalidates old invitations.
  Responding does not grant read rights or cancel a reservation.

```ts
const api = zero.calendar.selfBooking!;
const issue = await api.issue({
  intakeId: 'consult', recipient: { kind: 'guardian-user', userId },
  verifiedContact: true, ttlSeconds: 3600,
}, { idempotencyKey: originalIssueKey });
// Deliver issue.token only when non-null. To withdraw an open invitation:
await api.revoke({ invitationId: issue.invitationId }, { idempotencyKey: revokeKey });
```

## Offers, confirmation and review

`offers({ intakeId, from, provider? })` uses an inclusive UTC instant, a fixed
UTC step and an optional provider alias. It checks active person resources,
required resources, current type duration and buffers, hours including
exceptions, location policy, recurrence coverage, blocks, holds and other
appointments. Offers do not reserve capacity. A bounded page returns at most
12 slots; follow `nextFrom` even after an empty page. When a sparse future
recurrence still needs evaluation, the cursor stays at the first unverified
slot. Published single-occurrence moves and cancellations change the effective
occupied time, including buffers. Slots are authenticated,
recipient-bound and expire after at most five minutes. Any-provider selection
checks every configured candidate again in the writer; the response identifies
the provider actually selected by public alias and label. No provider login,
resource ID or private booking detail is returned.

`confirm({ intakeId, slot, consent: true }, { idempotencyKey })` returns one of:

- `instant`: a canonical confirmed appointment with tracked reservations.
- `review-reserved`: pending, with an expiring real hold for 60–900 seconds.
- `review-unreserved`: pending, without capacity for 60 seconds–7 days.

Review expires no later than the notice boundary. Managers call `pending()`
(first 50 live requests in expiry order) and `decide({ reviewId, decision:
'approve' | 'reject' }, { idempotencyKey })`. Approval rechecks the recipient,
current policy, type, complete resources and availability; rejection releases
a live hold. A review reservation consumes the same live hold budget as an
ordinary hold, but only a review decision can release it. Resource management
alone does not let someone settle a booking request. Expired holds cease
blocking without idle writes. An unreserved
request can lose its time. Only canonical confirmed appointments enter the
normal appointment/effect path.

Preserve the original key across uncertain writes. Read `status({ intakeId,
requestId })` with that same identity or retry the **identical** request with
the same key. Missing status is not rollback proof. A consumed invitation
permits only its matching receipt/status, not new offers or bookings. Expiry,
supersession or lost eligibility can require staff reconciliation. Status
describes initial intake acceptance, not subsequent appointment lifecycle.

## Limits and deployment

The native public JSON POST routes live under `/api/calendar-public/booking`
only for an explicit HTTPS origin. They require matching Origin and
`X-Zero-Booking: v1`, no cookies or Authorization, and no query parameters.
Use the same-origin public SDK. Authenticated routes retain normal web session,
mutation and audit admission. Protect both with normal TLS, request-size,
network-level abuse controls and redacted diagnostics. The in-process gate
allows 600 public attempts/minute and 30 attempts per booking subject/minute;
the durable limit is eight accepted requests per recipient per rolling day.
A scope retains at most 20,000 invitation records and 100,000 booking receipts.
Capacity exhaustion is explicit, never automatic deletion of accepted evidence.

The additive private 031 tables hold invitation state, receipts, requests and
participant responses alongside canonical appointments. The submitted bearer
does not cross the actor boundary. No external account provisioning, outbound
contact provider, hosted page, private artwork or clinical identity proof is
included in this feature.
