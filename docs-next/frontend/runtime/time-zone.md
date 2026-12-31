---
id: zero.frontend.runtime.time-zone
type: how-to
status: draft
owner: frontend-runtime
audience: [developer, agent]
visibility: internal
---

# Viewer time zones

[Frontend runtime](./index.md)

Available in `@zero/framework` 2.20.2. A viewer's time zone determines how Zero displays an instant, interprets a wall-clock entry and evaluates notification quiet hours. Guardian stores the preference on the user's private profile across workspaces. Application code that handles custom dates can use the same public APIs.

## Enable and consume

Enable the regional `timeZone` field in [Guardian profile configuration](../../backend/guardian/user-profiles.md). Apps already using `AppProvider` and that field automatically use it. Resolution checks the app override, current user's saved IANA zone, enabled regional default, device, then UTC. Invalid zones fall through. Signed-out users and apps with disabled or older profile capabilities can still use the device or a valid override. A saved preference stays in effect while travelling. Device fallback is rechecked on focus, page restoration and visibility changes.

```tsx
import { AppProvider, UserProfileSettings } from '@zero/framework/react';
import { TimeZoneProvider, useUserTimeZone } from '@zero/framework/react/time-zone';

function SentAt({ epochMs }: { epochMs: number }) {
  const timeZone = useUserTimeZone();
  const label = new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
  return <time dateTime={new Date(epochMs).toISOString()}>{label.format(epochMs)}</time>;
}

// Product-specific list. Include whichever US zones your product serves.
<UserProfileSettings timeZoneOptions={['America/New_York', 'America/Chicago', 'America/Denver',
  'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu']} />
```

Omit the list to offer the global catalog. Inheritance and previously saved zones outside the list remain valid. This prop controls the selector only. For a fixed display zone use `<AppProvider timeZone="Europe/Paris">` or wrap a component in `<TimeZoneProvider timeZone="Europe/Paris">`. For per-request SSR use the same authorized override and locale on server and first client render. Without an override the hook returns UTC on the server and first hydration render, then resolves in the browser. No server process or global browser storage holds a viewer's preference.

## Filter, schedule and export

```ts
import { resolveProfileTimeZone, civilDateRange, parseWallTime, wallTimeCandidates } from '@zero/framework/time-zone';

const profile = await client.userProfile.get(); // current authorized user's SDK
const zone = resolveProfileTimeZone(profile, { device: deviceZone });
const { start, end } = civilDateRange('2026-11-01', zone); // start <= epochMs < end
const at = parseWallTime('2026-11-02T09:30', zone); // UTC ISO instant for a one-off reminder
const timing = { kind: 'cron', pattern: '30 9 * * *', timezone: zone } as const;
```

Pass the timing to your existing authorized durable-job creation path. Capture the zone when the user authors a schedule. A changed profile updates presentation immediately after refresh. An app that promises to move existing schedules with future preference changes must explicitly update those schedules through its authorized backend. A browser notification is not a durable trigger for background work. Configure a zone explicitly for process-level scheduler definitions that should run independently of the host.

- **Instant and wall time.** `wallTimeDraft(epochMs, zone)` keeps milliseconds. `parseWallTime(draft, zone)` rejects missing and repeated times. For an explicit fold choice use `wallTimeCandidates('2026-11-01', 90, 'America/New_York')`, show both instants with their offsets, and store the chosen ISO instant. Durable cron retains its existing DST policy. A spring-gap cron shifts forward and a repeated occurrence is not fired twice.
- **Filtering and grouping.** `civilDayRange(epochMs, zone)` returns the containing civil day's epoch-millisecond bounds. `civilDateRange(day, zone)` accepts a date-only filter directly. A skipped day has zero width. A DST day can span 23 or 25 hours. Custom server table adapters should translate a date-only filter into these bounds. For APIs documented in epoch seconds, convert bounds to seconds at that API boundary.
- **Native surfaces.** Messaging, notification grouping and sounds, appointment display, instant-valued pickers, Data Studio, local table filters, logging, job history, mail, storage and administration use the resolved zone. Explicit event, resource and booking zones continue to govern their records. Date-only selections, recurrence dates and all-day events keep their calendar fields. Authoring uses an unambiguous instant before a write.
- **Exports and elapsed time.** Machine exports, exact UTC chart axes, signed records, audit data, wire payloads, expiry, TTL, retry intervals, durations and presence ages keep their original units and semantics. Format a separate label for a human report and retain the underlying instant. Date-keyed heatmaps represent civil dates directly.
- **Privacy and changes.** `subscribeProfileUpdates(callback)` from `@zero/framework/react/time-zone` returns an unsubscribe function. A validated successful core profile PATCH signals same-tab and same-origin tab listeners. The signal has no payload, identifies no account, and grants no authority. Each observer rereads its own authorized snapshot. GETs and rejected saves do not signal. Restricted browser storage can limit delivery to the current tab. Guardian's provider also revalidates on focus and page restore. Mounted views clear the old profile at an auth or policy boundary. For application-owned state, unsubscribe and discard old results on account changes.
- **Updating.** No new migration, permission, background job or consumer deployment is required by this framework change. Rebuild client bundles after updating the installed package. Source-copied controls are app-owned and need their normal reviewed source update to gain these changes. Existing saved jobs and notification settings keep their wire formats.
