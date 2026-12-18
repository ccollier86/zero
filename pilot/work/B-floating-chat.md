<!-- pilot:v1 -->
# B-floating-chat · Floating inbox and minimized chats

active

- [x] Qualify the private projection and older-server fallback.
- [x] Prove single controller, scope retirement and minimized read behavior.
- [x] Integrate floating and full-page hosts with Zero UI.
- [x] Run browser, upgrade, device and package checks and document adoption.

## Test results

- float-host.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-inbox.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-inbox.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-heads.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-heads.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-continuity.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-attention.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-privacy.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-privacy.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-host.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-attention.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-mobile.1 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-mobile.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts
- float-continuity.2 — pass · src/components/messaging/messaging-workspace.browser.test.ts

## Progress

- Adopt the opt-in host using docs-next/frontend/messaging/workspace.md and docs-next/guides/upgrade.md. Existing workspace remains supported. Physical iOS and Android keyboards still require device qualification. No app deployment.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":19,"action":{"name":"pilot_work","input":{"id":"B-floating-chat","action":"start"}}},{"sequence":20,"action":{"name":"pilot_work","input":{"id":"B-floating-chat","action":"update","completed":[1,2,3],"tests":[{"check":"float-host.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-inbox.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-inbox.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-heads.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-heads.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-continuity.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-attention.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-privacy.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-privacy.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"}]}}},{"sequence":21,"action":{"name":"pilot_work","input":{"id":"B-floating-chat","action":"update","completed":[1,2,3],"tests":[{"check":"float-host.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-attention.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-mobile.1","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-mobile.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"float-continuity.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"}]}}},{"sequence":22,"action":{"name":"pilot_work","input":{"id":"B-floating-chat","action":"update","completed":[1,2,3,4],"tests":[{"check":"float-continuity.2","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"}],"handoff":"Adopt the opt-in host using docs-next/frontend/messaging/workspace.md and docs-next/guides/upgrade.md. Existing workspace remains supported. Physical iOS and Android keyboards still require device qualification. No app deployment."}}}]
~~~
</details>
