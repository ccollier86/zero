<!-- pilot:v1 -->
# Conversation and voice notes

Read a conversation or share a file or short voice note, inspect details and return to the same message.

[conversation](../../features/conversation.md) · [timeline](../../work/done/V-timeline.md)

## Research

- [chat-foundations](../../research/chat-foundations.md) · Extend the managed workspace

## Steps

- Open a message or the plus menu.
- Inspect details or prepare a file or voice note.
- Dismiss details or confirm the prepared message.

## Pattern and components

- detail
- MessagingWorkspace
- ConversationSeparator
- MessageBubble
- ConversationTypingIndicator
- MessagingComposer
- Popover

## Interactions

- Round photos by default, compact grouped bubbles and local dates. Respect reduced motion.
- Open avatar or time details by tap, hold or keyboard. Fit the visible pane and restore focus.
- Use Plus for files, photos, videos and camera capture where supported.
- Start the microphone explicitly. Show a live waveform, time, stop and delete.
- Review locally and discard or attach before sending. Play a private voice note on demand.
- Handle denial, missing devices, oversized media and permission loss without leaking a draft.

## Fields

- Message · MessagingComposer

## Evidence

- first-use · screens/walk-first-use.png · src/components/messaging/messaging-workspace.browser.test.ts · The empty selection invites opening a conversation in the Messages list.
- loading · screens/walk-loading.png · src/components/messaging/messaging-workspace.browser.test.ts · A held message request displays Loading messages without showing a previous conversation.
- records · screens/walk-records.png · src/components/messaging/messaging-workspace.browser.test.ts · The keyboard sent text and the live timeline grouped replies. Time details opened with Enter and Escape restored focus.
- empty-search · screens/walk-empty-search.png · src/components/messaging/messaging-workspace.browser.test.ts · An unmatched conversation filter produces a scoped empty message.
- errors · screens/walk-errors.png · src/components/messaging/messaging-workspace.browser.test.ts · The injected 503 produced retry controls. Retry loaded the transcript.
- no-permission · screens/walk-no-permission.png · src/components/messaging/messaging-workspace.browser.test.ts · Removing membership withdrew the active private transcript and retired the open details.
- phone · screens/walk-phone.png · src/components/messaging/messaging-workspace.browser.test.ts · At 320 pixels the composer fits, touch holds open avatar and time details, and the clock remains reachable.

## Review

- approve · 2026-12-17 owner reviewed the revised screen scope and chose “Approve this screen and continue the full plan” after delivery of Zero-Chat-Review.html in Downloads.
- approve · Owner chose “Approve this screen and continue the full plan” after the private screen delivery and then approved execution without more questions. Applied to this same timeline and voice-note walkthrough. Browser observations are agent evidence, not an independent device certification by the owner.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":8,"action":{"name":"pilot_view","input":{"feature":"conversation","id":"timeline","request":"Revise the rejected chat screen around circular photos, mobile popover bounds, the plus menu and private voice notes.","researchIds":["chat-foundations"],"view":{"title":"Conversation and voice notes","job":"Read a conversation or share a file or short voice note, inspect details and return to the same message.","pattern":"detail","components":["MessagingWorkspace","ConversationSeparator","MessageBubble","ConversationTypingIndicator","MessagingComposer","Popover"],"words":[{"concept":"recent day","label":"Yesterday"},{"concept":"timestamp","label":"Sent"},{"concept":"internal staff message","label":"Private team note"}],"fields":[{"label":"Message","control":"MessagingComposer","required":false}],"interactions":["Round photos by default, compact grouped bubbles and local dates. Respect reduced motion.","Open avatar or time details by tap, hold or keyboard. Fit the visible pane and restore focus.","Use Plus for files, photos, videos and camera capture where supported.","Start the microphone explicitly. Show a live waveform, time, stop and delete.","Review locally and discard or attach before sending. Play a private voice note on demand.","Handle denial, missing devices, oversized media and permission loss without leaking a draft."],"steps":["Open a message or the plus menu.","Inspect details or prepare a file or voice note.","Dismiss details or confirm the prepared message."],"screenshots":"Capture circular avatars, narrow popovers, live recording controls, sent audio, and desktop and mobile layouts.","testData":"Use an isolated Zero browser fixture with synthetic participants, messages, long text, an empty inbox query and revoked access. Close contexts and clear disposable output."}}},"review":{"decision":"approve","evidence":"2026-12-17 owner reviewed the revised screen scope and chose “Approve this screen and continue the full plan” after delivery of Zero-Chat-Review.html in Downloads."}},{"sequence":11,"action":{"name":"pilot_walk","input":{"view":"timeline","evidence":{"stepCount":3,"observations":[{"state":"first-use","review":"The empty selection invites opening a conversation in the Messages list.","passed":true,"screenshotRef":"screens/walk-first-use.png","testRef":"src/components/messaging/messaging-workspace.browser.test.ts"},{"state":"loading","review":"A held message request displays Loading messages without showing a previous conversation.","passed":true,"screenshotRef":"screens/walk-loading.png","testRef":"src/components/messaging/messaging-workspace.browser.test.ts"},{"state":"records","review":"The keyboard sent text and the live timeline grouped replies. Time details opened with Enter and Escape restored focus.","passed":true,"screenshotRef":"screens/walk-records.png","testRef":"src/components/messaging/messaging-workspace.browser.test.ts"},{"state":"empty-search","review":"An unmatched conversation filter produces a scoped empty message.","passed":true,"screenshotRef":"screens/walk-empty-search.png","testRef":"src/components/messaging/messaging-workspace.browser.test.ts"},{"state":"errors","review":"The injected 503 produced retry controls. Retry loaded the transcript.","passed":true,"screenshotRef":"screens/walk-errors.png","testRef":"src/components/messaging/messaging-workspace.browser.test.ts"},{"state":"no-permission","review":"Removing membership withdrew the active private transcript and retired the open details.","passed":true,"screenshotRef":"screens/walk-no-permission.png","testRef":"src/components/messaging/messaging-workspace.browser.test.ts"},{"state":"phone","review":"At 320 pixels the composer fits, touch holds open avatar and time details, and the clock remains reachable.","passed":true,"screenshotRef":"screens/walk-phone.png","testRef":"src/components/messaging/messaging-workspace.browser.test.ts"}],"axe":[],"console":[],"keyboard":[],"requests":[],"findings":[],"freshEyes":"Owner reviewed the revised scope. Separate component checks identified overflow and activation issues. Fixed popover boundaries and the call header. The walkthrough injected one intended 503 and the reduced-motion diagnostic. No unexpected console errors or failed requests. Screenshots are from disposable Chromium runs and a selected review was delivered privately. Physical device qualification remains separate."}}},"review":{"decision":"approve","evidence":"Owner chose “Approve this screen and continue the full plan” after the private screen delivery and then approved execution without more questions. Applied to this same timeline and voice-note walkthrough. Browser observations are agent evidence, not an independent device certification by the owner."}}]
~~~
</details>
