<!-- pilot:v1 -->
# W-mobile-fit · Keep sign-in, mobile navigation and workspace controls reachable

done

- [x] Reproduce with real Zero sign-in controls, a synthetic Guardian login and AppShell on short and tall viewports.
- [x] Check keyboard visibility, post-login geometry, safe-area clearance, narrow header overflow, sidebar tap targets, long navigation and rotation. Preserve user zoom.
- [x] Verify desktop and document modes, honor custom shell layouts, document browser evidence and name physical-device limits.

## Test results

- Shared login and six OTP slots at narrow, short, touch tablet and enlarged sizes — pass · src/components/auth/auth-layout.browser.test.ts
- Sign-in, rotation, scrolling, sidebar and document flow in Chromium, Firefox and WebKit with simulated cutouts in Chromium — pass · src/components/app-shell/app-shell-mobile.browser.test.ts
- Desktop hints and mobile sidebar labels — pass · src/components/app-shell/app-shell-sidebar-tooltip.browser.test.ts

## Progress

- Shared inputs measured 14 CSS pixels and the sidebar trigger measured 28 before the change. New minimums are 16 and 44 on touch screens. Browser runs covered 320 through 1280 pixels and document flow. Full typecheck passed. Physical iOS and Android zoom, keyboards, browser bars and installed apps remain unverified. Local feature branch only.
- CHANGELOG.md, the upgrade guide and the Guardian and AppShell guides describe the new sizing, safe-area handling and physical-device checks.
- Closed browser leases and synthetic servers. Verified the checked source against the tested copy and removed 2.5 GB of run-owned browsers, dependencies, generated styles, databases and screenshots. Only the pre-existing compile cache and demo remain. Two private review downloads expire automatically.
<details><summary>Pilot record</summary>

~~~json
[{"sequence":16,"action":{"name":"pilot_work","input":{"action":"start","id":"W-mobile-fit"}}},{"sequence":17,"action":{"name":"pilot_work","input":{"action":"finish","id":"W-mobile-fit","completed":[1,2,3],"tests":[{"check":"Shared login and six OTP slots at narrow, short, touch tablet and enlarged sizes","passed":true,"ref":"src/components/auth/auth-layout.browser.test.ts"},{"check":"Sign-in, rotation, scrolling, sidebar and document flow in Chromium, Firefox and WebKit with simulated cutouts in Chromium","passed":true,"ref":"src/components/app-shell/app-shell-mobile.browser.test.ts"},{"check":"Desktop hints and mobile sidebar labels","passed":true,"ref":"src/components/app-shell/app-shell-sidebar-tooltip.browser.test.ts"}],"changelog":"CHANGELOG.md, the upgrade guide and the Guardian and AppShell guides describe the new sizing, safe-area handling and physical-device checks.","cleanup":"Closed browser leases and synthetic servers. Verified the checked source against the tested copy and removed 2.5 GB of run-owned browsers, dependencies, generated styles, databases and screenshots. Only the pre-existing compile cache and demo remain. Two private review downloads expire automatically.","handoff":"Shared inputs measured 14 CSS pixels and the sidebar trigger measured 28 before the change. New minimums are 16 and 44 on touch screens. Browser runs covered 320 through 1280 pixels and document flow. Full typecheck passed. Physical iOS and Android zoom, keyboards, browser bars and installed apps remain unverified. Local feature branch only."}}}]
~~~
</details>
