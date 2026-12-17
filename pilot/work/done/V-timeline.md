<!-- pilot:v1 -->
# V-timeline · Conversation and voice notes

done

- [x] Compose the view with the agreed controls
- [x] Test each state and retain browser regression tests
- [x] Review screenshots and resolve findings

## Test results

- Touch, keyboard and media behavior with real Chromium and the private messaging service. 16 passed. Two native window checks skipped. — pass · src/components/messaging/messaging-workspace.browser.test.ts
- Voice denial, canceled late grants, limits and finalization — pass · src/components/messaging/use-voice-recording.test.ts

## Progress

- Local source in the timeline branch. Continue B-chat-continuity for the cross-conversation and privacy work. Physical device and release gates remain.
- CHANGELOG.md covers the revised timeline and private media.
- Closed the server and browser fixtures. The synthetic build tree is shared with the ongoing follow-up checks. Selected review delivered privately in Downloads.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":9,"action":{"name":"pilot_work","input":{"action":"start","id":"V-timeline"}}},{"sequence":12,"action":{"name":"pilot_work","input":{"action":"finish","id":"V-timeline","completed":[1,2,3],"tests":[{"check":"Touch, keyboard and media behavior with real Chromium and the private messaging service. 16 passed. Two native window checks skipped.","passed":true,"ref":"src/components/messaging/messaging-workspace.browser.test.ts"},{"check":"Voice denial, canceled late grants, limits and finalization","passed":true,"ref":"src/components/messaging/use-voice-recording.test.ts"}],"changelog":"CHANGELOG.md covers the revised timeline and private media.","cleanup":"Closed the server and browser fixtures. The synthetic build tree is shared with the ongoing follow-up checks. Selected review delivered privately in Downloads.","handoff":"Local source in the timeline branch. Continue B-chat-continuity for the cross-conversation and privacy work. Physical device and release gates remain."}}}]
~~~
</details>
