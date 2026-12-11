---
id: zero.frontend.calendar.booking
type: reference
audience: [developer, agent]
owner: calendar
status: draft
visibility: internal
system: calendar
feature: self-booking
maturity: experimental
---

# Visitor booking and staff review

[Calendar UI](./index.md) · [Server policy, issuance and limits](../../backend/calendar/self-booking.md)

Configure a real intake and use the same calendar
theme and token setup as the [connected workspace](./connected-workspace.md).
The synthetic `BookingPreview` does not call this service or change its policy.

## Visitor surface

For a signed-in member, use `client.calendar.selfBooking` after the current
capability reports `selfBooking: true`. Mount `CalendarSelfBookingForm` with
that facade and the public intake alias. It does not require resource list,
details, free/busy, staff permissions or a participant directory read.

For an invitation, the application owns private delivery and its public page.
Mount a separate proof-bound client once per invitation:

```tsx
import { createCalendarPublicBookingClient } from '@zero/framework';
import { CalendarSelfBookingForm } from '@zero/framework/calendar';
import { useMemo } from 'react';

function BookingPage({ token, ownerKey }: { token: string; ownerKey: string }) {
  const booking = useMemo(() => createCalendarPublicBookingClient(token), [token]);
  return <CalendarSelfBookingForm
    booking={booking} scopeKey={ownerKey} intakeId="consult"
  />;
}
```

`ownerKey` must rotate with the current authorization scope, login or invitation.
It is a non-secret lifecycle key, **not** the token. Hold the bearer only in
memory. Do not relay it through a URL, analytics, logging or authenticated SDK
middleware. Serve the page from the configured HTTPS origin with
`Referrer-Policy: no-referrer`. The public client uses relative same-origin
requests, omits credentials, rejects redirects and does not expose staff actions.

Search shows server-accepted slots in the intake timezone with UTC offsets
to distinguish repeated local times. The optional `from`
prop selects the initial UTC instant. Later times advances the bounded search
even if the last window had no offers. Selecting a slot does not hold it.
Confirmation requires consent. Expired selections require a fresh offer.
Pending responses explicitly distinguish a temporary hold from an unreserved
request. After the review deadline, use **Check status** to obtain the server's
decision: a browser clock is not proof of either confirmation or expiry.
Only a confirmed receipt is success.

To recover across navigation, use `onRequest(requestId)` to save just the
request key against this exact owner before dispatch. Restore the same key with
`resumeRequestId` on a fresh mount. `onAccepted` observes a successful command;
the result can be pending. A lost acknowledgment checks the original
`status` instead of creating another request. Missing status, revoked access
or expired proof are not rollback evidence: ask staff to reconcile. Do not
store a bearer or private slot to implement recovery.

A separate participant RSVP uses `booking.rsvp({ intakeId, answer:
'accepted' }, { idempotencyKey })` or `'declined'` with a manager-issued
**RSVP** proof. It cannot be used to reserve a time or view the calendar.

## Staff review

Open **Manage → Booking requests** in the connected workspace. This tab is
limited to current scope managers with the feature enabled. A standalone
`CalendarBookingReviewPanel` accepts the scoped `booking` facade, an optional
display `timeZone` and `pending` to block actions while another command is
unsettled. Key the panel by current authority scope. Reload for fresh requests;
the first 50 outstanding reviews are sorted by expiry. The panel retains an
unsettled decision and retries that decision with its original key, never the
opposite action. Expired or stale offers need fresh review.

The isolated Chromium regression `self-booking.managed.browser.test.ts` uses
the application SDK, persisted Guardian and a real Calendar file actor. It
covers a narrow member viewport, the connected staff workspace and a
recipient suspended between submission and review. Still verify the selected
application's theme, authentication replacement and deployed build.
