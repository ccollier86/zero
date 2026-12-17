<!-- pilot:v1 -->
# chat-continuity · Private conversations across devices and membership changes

Share media, find missed messages and move a private discussion into a separate group while preserving each person’s admitted history.

## Start and outcome

- A signed-in member is in a current direct or ordinary group conversation.
- A reader can continue from the right message on a phone or desktop without losing their place, draft or privacy.

## Main path · 3 steps available

- Open the relevant conversation or one of its actions.
- Select a recipient, attachment, search match or call action, or inspect earlier messages.
- Confirm the action or close the panel and return to the same conversation.

## Defaults

- Use Zero components, tokens and icons wherever present. No external call service. Phone capture depends on available devices. Read times are off by default.

## Out of scope

- Operating a calling service, deploying a consumer app or publishing a package.

## Failure cases

- A phone gesture or keyboard movement loses the reading position. → mobile.1
- A former member learns activity outside an admitted interval. → periods.1
- An unauthorized or stale attachment or call survives a switch. → media.1

## Requirements

- mobile · Keep native round images, grouping, day dividers, typing, sent details and the composer readable through touch, keyboard and viewport changes. · verified
- mobile.1 — When A panel opens at a narrow edge, keyboard height changes, or focus returns, then Keep the panel and controls inside the visible conversation, return focus, retain the anchor and support reduced motion.
- mobile.2 — When A reader is away from the latest message, then Show a visible count for known arrivals or a generic alert for held pages. Jump using Zero’s installed scroll library, allow interruption and preserve read policy.
- media · Keep the plus menu, photo library, supported camera hints, files, images, video and voice notes on the private attachment service. · verified
- media.1 — When Microphone access is denied, delayed or canceled, a user changes scope, or a file is oversized, then Release capture resources and preserve the draft. No upload until Attach, no message until Send.
- media.2 — When An authorized user records, reviews, sends or opens a file, then Show real waveform and time where available. Use private on-demand media controls and retry or download fallback. Revoke temporary access on scope change.
- search · Use authorized full-text search for the selected conversation, with paged results, match context and return navigation. · verified
- search.1 — When A match is older than the visible page or a request completes after losing access, then Return only admitted matches with context, cancel stale results, keep the reader's position and send no read confirmation while searching.
- calls · Provide opt-in audio and video actions and app-supplied call information in direct and group headers. · verified
- calls.1 — When An action is absent, already pending, ongoing, archived or from another conversation, then Omit or disable it and ignore foreign status. Do not infer that a call connected.
- calls.2 — When The integration reports ongoing, missed or ended, then Show the reported kind and state with valid connected duration only when applicable. Abort pending launch on exit.
- group · Open a dedicated conversation from direct settings using both participants and selected additional people. · verified
- group.1 — When The exact active ordinary group exists, even on another inbox page or under concurrent starts, then Reopen it deterministically, preserving title, history and ID. Exclude other scopes, archived, managed and different rosters.
- group.2 — When No exact group exists, then Create a fresh empty group, keep the original private messages, files and draft isolated, and allow members to return through the inbox or leave after any required transfer.
- periods · Keep voluntary leave history read-only for the prior period. Hide all gaps on explicit readmission and revoke access on owner removal. · verified
- periods.1 — When A member leaves, rejoins twice, or an owner removes access, then Enforce each admission period on the server, including search, files, edits, reactions, streams, summaries and notices. Keep ordinary live membership checks. Grant no legacy access by inference.
- periods.2 — When A returning member opens an earlier thread, then Separate the admitted periods visually. Keep historical reads free of live actions, typing, unread updates and gap data.
- receipts · Show read times in direct message details only with both people’s consent and acknowledged server evidence. · verified
- receipts.1 — When Either party did not opt in, withdrew, changed scope or lacks an actual recorded read, then Hide read time, keep the sent time and do not infer activity from a cursor, typing or delivery.
- receipts.2 — When Both opted in and a visible read was acknowledged, then Show the actual server time for that event, honoring manual reading and membership scope.

## Implementation

- Verify existing APIs, baseline package, read grants and overlays against the source. Plan additive migration and populated upgrade checks.
- Implement exact roster resolution and independently test populated groups, concurrent calls, authorization and membership windows.
- Compose Zero components for search, jump, voice, previews, call status, new group and read-only history. Preserve existing active membership and draft isolation.
- Exercise keyboard, touch, browser and file-backed service regressions including revocation, permission failure, stale responses and both read policies. Verify updater boundaries and clean scratch.

## Research

- [chat-foundations](../research/chat-foundations.md) · Extend the managed workspace

## Permissions

- Guardian and the current server grants govern all reads, writes, private files and history. Leave active membership checks intact. Only ordinary voluntary exits qualify for past history.
- App integrations authorize calls. Require both direct peers to opt in to read times. No support, staff or managed group disclosure.

## Gaps

- Historical visibility without gaps and actual mutual read times · MessagingWorkspace, MessageHistoryQuery, conversations.markRead, messaging_members.history_from, WorkspaceManage · The existing single lower bound and read cursor cannot prove separate periods of membership or exact read time. → Use explicit server grants and timestamps. Enforce privacy on the server before enabling presentation. Keep old migration identities.

[Implementation](../work/done/B-chat-continuity.md) · [Plan](../plan.md)

- Depends on [conversation](conversation.md)

## Review

- approve · The owner approved proceeding with the full plan on 2026-12-17 and explicitly said “i approve big dog no more questions jsut execute”. This applies to the scope described in the owner’s requests and my updates, including the separate membership periods and mutual read-time policy. No claim of a separate line-by-line review, release or deployment approval.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":10,"action":{"name":"pilot_feature","input":{"id":"chat-continuity","request":"Plan and implement all owner follow-ups for phone chat, attachments and voice, search, calls, groups, read-only departures, safe returns and mutual read times.","feature":{"title":"Private conversations across devices and membership changes","job":"Share media, find missed messages and move a private discussion into a separate group while preserving each person’s admitted history.","startsAt":"A signed-in member is in a current direct or ordinary group conversation.","outcome":"A reader can continue from the right message on a phone or desktop without losing their place, draft or privacy.","steps":["Open the relevant conversation or one of its actions.","Select a recipient, attachment, search match or call action, or inspect earlier messages.","Confirm the action or close the panel and return to the same conversation."],"budget":3,"dependsOn":["conversation"],"researchIds":["chat-foundations"],"requirements":[{"id":"mobile","statement":"Keep native round images, grouping, day dividers, typing, sent details and the composer readable through touch, keyboard and viewport changes.","checks":[{"when":"A panel opens at a narrow edge, keyboard height changes, or focus returns","then":"Keep the panel and controls inside the visible conversation, return focus, retain the anchor and support reduced motion."},{"when":"A reader is away from the latest message","then":"Show a visible count for known arrivals or a generic alert for held pages. Jump using Zero’s installed scroll library, allow interruption and preserve read policy."}]},{"id":"media","statement":"Keep the plus menu, photo library, supported camera hints, files, images, video and voice notes on the private attachment service.","checks":[{"when":"Microphone access is denied, delayed or canceled, a user changes scope, or a file is oversized","then":"Release capture resources and preserve the draft. No upload until Attach, no message until Send."},{"when":"An authorized user records, reviews, sends or opens a file","then":"Show real waveform and time where available. Use private on-demand media controls and retry or download fallback. Revoke temporary access on scope change."}]},{"id":"search","statement":"Use authorized full-text search for the selected conversation, with paged results, match context and return navigation.","checks":[{"when":"A match is older than the visible page or a request completes after losing access","then":"Return only admitted matches with context, cancel stale results, keep the reader's position and send no read confirmation while searching."}]},{"id":"calls","statement":"Provide opt-in audio and video actions and app-supplied call information in direct and group headers.","checks":[{"when":"An action is absent, already pending, ongoing, archived or from another conversation","then":"Omit or disable it and ignore foreign status. Do not infer that a call connected."},{"when":"The integration reports ongoing, missed or ended","then":"Show the reported kind and state with valid connected duration only when applicable. Abort pending launch on exit."}]},{"id":"group","statement":"Open a dedicated conversation from direct settings using both participants and selected additional people.","checks":[{"when":"The exact active ordinary group exists, even on another inbox page or under concurrent starts","then":"Reopen it deterministically, preserving title, history and ID. Exclude other scopes, archived, managed and different rosters."},{"when":"No exact group exists","then":"Create a fresh empty group, keep the original private messages, files and draft isolated, and allow members to return through the inbox or leave after any required transfer."}]},{"id":"periods","statement":"Keep voluntary leave history read-only for the prior period. Hide all gaps on explicit readmission and revoke access on owner removal.","checks":[{"when":"A member leaves, rejoins twice, or an owner removes access","then":"Enforce each admission period on the server, including search, files, edits, reactions, streams, summaries and notices. Keep ordinary live membership checks. Grant no legacy access by inference."},{"when":"A returning member opens an earlier thread","then":"Separate the admitted periods visually. Keep historical reads free of live actions, typing, unread updates and gap data."}]},{"id":"receipts","statement":"Show read times in direct message details only with both people’s consent and acknowledged server evidence.","checks":[{"when":"Either party did not opt in, withdrew, changed scope or lacks an actual recorded read","then":"Hide read time, keep the sent time and do not infer activity from a cursor, typing or delivery."},{"when":"Both opted in and a visible read was acknowledged","then":"Show the actual server time for that event, honoring manual reading and membership scope."}]}],"permissions":["Guardian and the current server grants govern all reads, writes, private files and history. Leave active membership checks intact. Only ordinary voluntary exits qualify for past history.","App integrations authorize calls. Require both direct peers to opt in to read times. No support, staff or managed group disclosure."],"defaults":["Use Zero components, tokens and icons wherever present. No external call service. Phone capture depends on available devices. Read times are off by default."],"failures":["A phone gesture or keyboard movement loses the reading position.","A former member learns activity outside an admitted interval.","An unauthorized or stale attachment or call survives a switch."],"failureChecks":["mobile.1","periods.1","media.1"],"implementation":["Verify existing APIs, baseline package, read grants and overlays against the source. Plan additive migration and populated upgrade checks.","Implement exact roster resolution and independently test populated groups, concurrent calls, authorization and membership windows.","Compose Zero components for search, jump, voice, previews, call status, new group and read-only history. Preserve existing active membership and draft isolation.","Exercise keyboard, touch, browser and file-backed service regressions including revocation, permission failure, stale responses and both read policies. Verify updater boundaries and clean scratch."],"gaps":[{"need":"Historical visibility without gaps and actual mutual read times","checked":["MessagingWorkspace","MessageHistoryQuery","conversations.markRead","messaging_members.history_from","WorkspaceManage"],"reason":"The existing single lower bound and read cursor cannot prove separate periods of membership or exact read time.","decision":"Use explicit server grants and timestamps. Enforce privacy on the server before enabling presentation. Keep old migration identities."}],"excludes":["Operating a calling service, deploying a consumer app or publishing a package."]}}},"review":{"decision":"approve","evidence":"The owner approved proceeding with the full plan on 2026-12-17 and explicitly said “i approve big dog no more questions jsut execute”. This applies to the scope described in the owner’s requests and my updates, including the separate membership periods and mutual read-time policy. No claim of a separate line-by-line review, release or deployment approval."}}]
~~~
</details>
