<!-- pilot:v1 -->
# conversation · Conversation timeline and participant actions

Catch up in an open conversation and inspect the time or participant without losing the reading position.

## Start and outcome

- An admitted conversation is open on a phone or desktop.
- The reader can tell who spoke and when, see live typing, and dismiss details back to the same message.

## Main path · 3 steps available

- Read the grouped timeline.
- Open an avatar action or message time.
- Dismiss the details and resume reading.

## Defaults

- Actions are optional. No new server fields or network calls for details.

## Out of scope

- Private file previews and read times are separate roadmap steps. Keyboard anchoring, animated latest alert and conversation search are follow-ups.

## Failure cases

- Day grouping hides identity or mislabels time. → day.1
- An image or action outlives its access. → details.3
- Phone layout clips text or obscures controls. → phone.1

## Requirements

- day · Use quiet centered local day dividers and compact consecutive messages. · verified
- day.1 — When Two messages cross local midnight or a daylight saving boundary, then Show Today, Yesterday or a localized date once per local day, with stable initial markup.
- day.2 — When The author, visibility or day changes, or more than five minutes elapse, then Start a fresh group and retain each message anchor, author, note label and controls.
- details · Show admitted images with fallback and accessible optional participant actions and sent details. · verified
- details.1 — When An avatar is missing, fails or is cleared, then Show initials without requesting a stale fallback image.
- details.2 — When A reader clicks, taps, uses a keyboard or holds an enabled avatar or message, then Open scoped actions or local sent details. Scrolling cancels a hold. Closing returns focus. Never infer a peer read time.
- details.3 — When The conversation changes or access is lost, then Clear the prior details and actions.
- phone · Keep text, typing and touch targets readable across narrow panels and wide screens. · verified
- phone.1 — When Long text, multiple typists or staff notes appear on a narrow phone, then Text wraps without horizontal overflow, touch controls remain usable and private indicators stay scoped.
- phone.2 — When Reduced motion is active, then Remove decorative motion and keep the typing label.

## Implementation

- Add deterministic day and message grouping helpers and regression checks.
- Extend existing message and participant controls for optional actions, time details and compact typing.
- Verify the workspace in touch, keyboard, desktop and reduced motion modes, then document the changes.

## Research

- [chat-foundations](../research/chat-foundations.md) · Extend the managed workspace

## Permissions

- Use only the active conversation projection. Keep existing Guardian, public and staff boundaries and visible-end or manual read policy.

## Transitions

- Dismiss transient controls on loss of the active conversation.

## Gaps

- Optional avatar controls and trustworthy message details in the shared workspace. · MessagingWorkspace, MessageBubble, Popover, ContextMenu, ConversationTypingIndicator · The workspace exposes image presentation but no participant action slot. Its read cursor cannot prove a peer read time. → Compose the existing controls, expose an optional participant action renderer, and show only sent time and supported server status. Defer file previews and authorized receipts.

[Implementation](../work/done/B-conversation.md) · [Plan](../plan.md)

- [timeline](../ui/views/timeline.md)

## Review

- approve · Owner chose “Approve the first feature for implementation” on 2026-12-17 for the timeline, participant actions, sent details and phone readability scope.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":3,"action":{"name":"pilot_feature","input":{"id":"conversation","request":"Polish timeline, dates, avatars, typing, sent details and mobile readability within Zero’s existing chat workspace.","feature":{"title":"Conversation timeline and participant actions","job":"Catch up in an open conversation and inspect the time or participant without losing the reading position.","startsAt":"An admitted conversation is open on a phone or desktop.","outcome":"The reader can tell who spoke and when, see live typing, and dismiss details back to the same message.","steps":["Read the grouped timeline.","Open an avatar action or message time.","Dismiss the details and resume reading."],"budget":3,"requirements":[{"id":"day","statement":"Use quiet centered local day dividers and compact consecutive messages.","checks":[{"when":"Two messages cross local midnight or a daylight saving boundary","then":"Show Today, Yesterday or a localized date once per local day, with stable initial markup."},{"when":"The author, visibility or day changes, or more than five minutes elapse","then":"Start a fresh group and retain each message anchor, author, note label and controls."}]},{"id":"details","statement":"Show admitted images with fallback and accessible optional participant actions and sent details.","checks":[{"when":"An avatar is missing, fails or is cleared","then":"Show initials without requesting a stale fallback image."},{"when":"A reader clicks, taps, uses a keyboard or holds an enabled avatar or message","then":"Open scoped actions or local sent details. Scrolling cancels a hold. Closing returns focus. Never infer a peer read time."},{"when":"The conversation changes or access is lost","then":"Clear the prior details and actions."}]},{"id":"phone","statement":"Keep text, typing and touch targets readable across narrow panels and wide screens.","checks":[{"when":"Long text, multiple typists or staff notes appear on a narrow phone","then":"Text wraps without horizontal overflow, touch controls remain usable and private indicators stay scoped."},{"when":"Reduced motion is active","then":"Remove decorative motion and keep the typing label."}]}],"permissions":["Use only the active conversation projection. Keep existing Guardian, public and staff boundaries and visible-end or manual read policy."],"defaults":["Actions are optional. No new server fields or network calls for details."],"transitions":["Dismiss transient controls on loss of the active conversation."],"failures":["Day grouping hides identity or mislabels time.","An image or action outlives its access.","Phone layout clips text or obscures controls."],"failureChecks":["day.1","details.3","phone.1"],"implementation":["Add deterministic day and message grouping helpers and regression checks.","Extend existing message and participant controls for optional actions, time details and compact typing.","Verify the workspace in touch, keyboard, desktop and reduced motion modes, then document the changes."],"researchIds":["chat-foundations"],"views":["timeline"],"excludes":["Private file previews and read times are separate roadmap steps. Keyboard anchoring, animated latest alert and conversation search are follow-ups."],"gaps":[{"need":"Optional avatar controls and trustworthy message details in the shared workspace.","checked":["MessagingWorkspace","MessageBubble","Popover","ContextMenu","ConversationTypingIndicator"],"reason":"The workspace exposes image presentation but no participant action slot. Its read cursor cannot prove a peer read time.","decision":"Compose the existing controls, expose an optional participant action renderer, and show only sent time and supported server status. Defer file previews and authorized receipts."}]}}},"review":{"decision":"approve","evidence":"Owner chose “Approve the first feature for implementation” on 2026-12-17 for the timeline, participant actions, sent details and phone readability scope."}}]
~~~
</details>
