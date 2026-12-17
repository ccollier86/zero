<!-- pilot:v1 -->
# B-chat-continuity · Private conversations across devices and membership changes

done

- [x] Verify existing APIs, baseline package, read grants and overlays against the source. Plan additive migration and populated upgrade checks.
- [x] Implement exact roster resolution and independently test populated groups, concurrent calls, authorization and membership windows.
- [x] Compose Zero components for search, jump, voice, previews, call status, new group and read-only history. Preserve existing active membership and draft isolation.
- [x] Exercise keyboard, touch, browser and file-backed service regressions including revocation, permission failure, stale responses and both read policies. Verify updater boundaries and clean scratch.

## Test results

- mobile.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- mobile.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- media.1 — pass · src/components/messaging/use-voice-recording.test.ts
- media.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- search.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- calls.1 — pass · src/components/messaging/workspace-calls.test.tsx
- calls.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- group.1 — pass · src/messaging/realm.integration.test.ts
- group.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- periods.1 — pass · src/messaging/membership-history.test.ts
- periods.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- receipts.1 — pass · src/messaging/read-sharing.test.ts
- receipts.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts

## Progress

- All 20 workspace browser checks passed including two headed checks with a Linux window manager. The native service, SDK, privacy and upgrade suite passed 53 tests. Public sequence gaps can reveal counts. No package selected or app deployed. Physical microphone, camera and keyboard checks and an app call provider remain external.
- CHANGELOG.md and the messaging guides document the unreleased workspace, privacy rules and upgrade through private realm 014.
- All chat servers, capture sessions, window browsers and file fixtures closed. The remaining shared scratch tree belongs to mobile verification and will be removed at completion. Two sanitized reviews in Workspace expire automatically.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":13,"action":{"name":"pilot_work","input":{"action":"start","id":"B-chat-continuity"}}},{"sequence":15,"action":{"name":"pilot_work","input":{"action":"finish","id":"B-chat-continuity","completed":[1,2,3,4],"tests":[{"check":"mobile.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"mobile.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"media.1","passed":true,"ref":"src/components/messaging/use-voice-recording.test.ts"},{"check":"media.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"search.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"calls.1","passed":true,"ref":"src/components/messaging/workspace-calls.test.tsx"},{"check":"calls.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"group.1","passed":true,"ref":"src/messaging/realm.integration.test.ts"},{"check":"group.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"periods.1","passed":true,"ref":"src/messaging/membership-history.test.ts"},{"check":"periods.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"receipts.1","passed":true,"ref":"src/messaging/read-sharing.test.ts"},{"check":"receipts.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"}],"changelog":"CHANGELOG.md and the messaging guides document the unreleased workspace, privacy rules and upgrade through private realm 014.","cleanup":"All chat servers, capture sessions, window browsers and file fixtures closed. The remaining shared scratch tree belongs to mobile verification and will be removed at completion. Two sanitized reviews in Workspace expire automatically.","handoff":"All 20 workspace browser checks passed including two headed checks with a Linux window manager. The native service, SDK, privacy and upgrade suite passed 53 tests. Public sequence gaps can reveal counts. No package selected or app deployed. Physical microphone, camera and keyboard checks and an app call provider remain external."}}}]
~~~
</details>
