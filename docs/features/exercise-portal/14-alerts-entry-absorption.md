# Story: Alerts entry and RIP Alerts absorption

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-012, PRT-010, PRT-011, SOC-072 (consumer), NFR-001  ·  **Design decisions:** D2-005 (right-aligned Alerts link), D7-002  ·  **Issue:** #778
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 3  ·  **Effort:** S

## Context
Master §2 absorbs the Looking Glass **RIP Alerts** role into the Portal and Social notifications: an alert is a capability, not a channel. The capability is delivered by pieces that already exist or are foundation stories: the alert source (F10), the live bar (F11), the history page `/alerts` (F11) and the SOC-072 platform notification (F10 bridge, notifications/03). E3's contribution is (a) the portal **entry point** to catch up (PRT-012 "bell icon / alerts page") and (b) the acceptance that the *whole* absorption holds from the participant's side. It builds no alert UI beyond the entry.

## Acceptance Criteria
- [x] **Entry.** Given the masthead `alertsEntry` slot (06), then `AlertsEntry` renders a bell icon, the visible text "Alerts" and the count of active alerts as **text** (e.g. "Alerts (2)"), right-aligned, linking to the shell's `/alerts` history; it is a real link, keyboard-operable, ≥ 44 px on coarse pointers, and the count is never conveyed by color or the icon alone.
  - `alertsAbsorption.test.tsx` "is a real link to /alerts in the masthead slot"; keyboard Enter in "a late joiner ..."; 44 px and focus ring in `alerts.static.test.ts`. Right alignment is 06's slot; story 17 passes the entry into it.
- [ ] **Late joiner.** Given a participant who logs in after an alert was raised, when they open the portal, then the bar shows the active alerts (F11) and the entry shows the right count, and `/alerts` lists history reverse-chron with severity icon + text + scenario time (the page is F11's; this story verifies the path from the portal).
  - **Partly.** `alertsAbsorption.test.tsx` "a late joiner sees the bar, the count and the history path" (real `AlertBar` and `AlertsHistory`, mocked API). The real `/alerts` route lives in Social's routes: see the open question below; the composed app is 17 / 23.
- [x] **Count follows push.** Given `AlertsChanged`, then the count updates within one render and is announced only by the shell's live region (the entry has no live region of its own, to avoid double announcement).
  - `alertsAbsorption.test.tsx` "follows each push with the bar, without a live region of its own".
- [ ] **One alert, two renderings (SOC-072).** Given an alert raised through `IAlertRaiser`, then the participant sees the bar on the portal **and** the platform notification in the Social notifications list with the **same headline string**, and the entry's count matches the bar; a Playwright path in 23 proves it across portal, news and social.
  - **Deferred to 23** (Playwright across portal, news, social). The bar and the entry read the same `useAlerts()` set; the notification bridge is F10 / notifications 03.
- [x] **Link-through.** Given an alert with `href`, when "Details →" on the bar is activated, then the participant reaches that host-relative content or the history entry (F11 rule); the portal entry itself always goes to history.
  - `alertsAbsorption.test.tsx` "the bar's Details goes to the alert's href; the entry always goes to history".
- [x] **Hidden when moot.** Given zero active alerts, then the entry still renders (history stays reachable) with no count, never an empty badge.
  - `alertsAbsorption.test.tsx` "stays, with no count and no badge, when nothing is active".

## Out of Scope
Raising or clearing alerts (E7), the bar's styling, the history page, notification rendering, a standalone alerts product (decided: not a channel).

## Technical Notes
Files: `features/portal/alerts/AlertsEntry*`. Reuse the shell's `useAlerts`, `alertsRoute` helpers. FontAwesome bell. No telemetry of its own beyond `portal_module_click` through 17's masthead wiring.

## Dependencies
02, F10, F11. Can run with 09-13, 15, 16.

## Build notes
- Files (`features/portal/alerts/`): `AlertsEntry.tsx`, `AlertsEntry.module.css`, exported from `alerts/index.ts`. Story 17: `<PortalMasthead alertsEntry={<AlertsEntry />} />`.
- No telemetry is emitted. PC-6 `portal_module_click` targets a `PortalModuleId` and there is none for this entry, so story 17 needs a decision before wiring any.

## Open question
- `/alerts` is registered only by Social's routes. From reading `ChannelRouter`, an exercise with `social` disabled would render `ChannelNotFound` there, so the entry (and the bar's "Details") would lead nowhere. Not run; needs a shell / F11 decision before 23's subset matrix.
