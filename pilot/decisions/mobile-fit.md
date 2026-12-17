<!-- pilot:v1 -->
# mobile-fit · Keep sign-in, mobile navigation and workspace controls reachable

Test the transition from Zero sign-in to the shared AppShell at phone and touch-tablet widths. Fix compact field size and viewport or header overflow at the shared component, respect safe areas and keep the menu accessible. Preserve page zoom, normal document mode and user-controlled content scrolling.

Owner reports that signing in can leave the view enlarged or the sidebar trigger above the reachable area. The fix belongs in the shared controls and frame and needs cross-device checks.

## Affected

- chat-continuity

## Evidence

- src/components/auth/login-form.tsx
- src/components/app-shell/app-shell.tsx
- src/components/animate-ui/components/radix/sidebar.tsx

## Review

- approve · Owner explicitly requested the additional mobile sign-in and AppShell polish after chat, clarified that the issue may affect devices beyond iPhone, and directed execution without further questions. This records the requested scope only. No release or app deployment authorized.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":14,"action":{"name":"pilot_record","input":{"id":"mobile-fit","kind":"change","title":"Keep sign-in, mobile navigation and workspace controls reachable","affects":["chat-continuity"],"detail":"Test the transition from Zero sign-in to the shared AppShell at phone and touch-tablet widths. Fix compact field size and viewport or header overflow at the shared component, respect safe areas and keep the menu accessible. Preserve page zoom, normal document mode and user-controlled content scrolling.","reason":"Owner reports that signing in can leave the view enlarged or the sidebar trigger above the reachable area. The fix belongs in the shared controls and frame and needs cross-device checks.","tasks":["Reproduce with real Zero sign-in controls, a synthetic Guardian login and AppShell on short and tall viewports.","Check keyboard visibility, post-login geometry, safe-area clearance, narrow header overflow, sidebar tap targets, long navigation and rotation. Preserve user zoom.","Verify desktop and document modes, honor custom shell layouts, document browser evidence and name physical-device limits."],"evidence":["src/components/auth/login-form.tsx","src/components/app-shell/app-shell.tsx","src/components/animate-ui/components/radix/sidebar.tsx"]}},"review":{"decision":"approve","evidence":"Owner explicitly requested the additional mobile sign-in and AppShell polish after chat, clarified that the issue may affect devices beyond iPhone, and directed execution without further questions. This records the requested scope only. No release or app deployment authorized."}}]
~~~
</details>
