<!-- pilot:v1 -->
# B-conversation · Conversation timeline and participant actions

done

- [x] Add deterministic day and message grouping helpers and regression checks.
- [x] Extend existing message and participant controls for optional actions, time details and compact typing.
- [x] Verify the workspace in touch, keyboard, desktop and reduced motion modes, then document the changes.

## Test results

- day.1 — pass · src/components/messaging/workspace-timeline.test.ts
- day.2 — pass · src/components/messaging/workspace-timeline.test.ts
- details.1 — pass · src/components/messaging/messaging-private-avatar.browser.test.ts
- details.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- details.3 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- phone.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- phone.2 — pass · src/components/messaging/messaging.browser.test.ts

## Progress

- Local feature branch only. No migration or package selection. Walk the seven states on the managed workspace. Physical phone keyboards and headed window focus remain unverified.
- CHANGELOG.md documents the unreleased grouped timeline, local dates, sent details, optional participant actions and phone composer.
- Local synthetic browser and file fixtures close after each suite. All remaining temporary tools and evidence are isolated to the active walkthrough scratch directory for removal after review.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":4,"action":{"name":"pilot_work","input":{"id":"B-conversation","action":"start","tasks":["Add deterministic day and message grouping helpers and regression checks.","Extend existing message and participant controls for optional actions, time details and compact typing.","Verify the workspace in touch, keyboard, desktop and reduced motion modes, then document the changes."]}}},{"sequence":5,"action":{"name":"pilot_work","input":{"id":"B-conversation","action":"update","completed":[1],"tests":[{"check":"day.1","passed":true,"ref":"src/components/messaging/workspace-timeline.test.ts"},{"check":"day.2","passed":true,"ref":"src/components/messaging/workspace-timeline.test.ts"}]}}},{"sequence":6,"action":{"name":"pilot_work","input":{"id":"B-conversation","action":"update","completed":[1,2,3],"tests":[{"check":"day.1","passed":true,"ref":"src/components/messaging/workspace-timeline.test.ts"},{"check":"day.2","passed":true,"ref":"src/components/messaging/workspace-timeline.test.ts"},{"check":"details.1","passed":true,"ref":"src/components/messaging/messaging-private-avatar.browser.test.ts"},{"check":"details.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"details.3","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"phone.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"phone.2","passed":true,"ref":"src/components/messaging/messaging.browser.test.ts"}]}}},{"sequence":7,"action":{"name":"pilot_work","input":{"id":"B-conversation","action":"finish","cleanup":"Local synthetic browser and file fixtures close after each suite. All remaining temporary tools and evidence are isolated to the active walkthrough scratch directory for removal after review.","changelog":"CHANGELOG.md documents the unreleased grouped timeline, local dates, sent details, optional participant actions and phone composer.","handoff":"Local feature branch only. No migration or package selection. Walk the seven states on the managed workspace. Physical phone keyboards and headed window focus remain unverified."}}}]
~~~
</details>
