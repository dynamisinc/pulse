# Story: Alerts entry and RIP Alerts absorption

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-012, PRT-010, PRT-011, SOC-072 (consumer), NFR-001  ·  **Design decisions:** D2-005 (right-aligned Alerts link), D7-002  ·  **Issue:** #778
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 3  ·  **Effort:** S

## Context
Master §2 absorbs the Looking Glass **RIP Alerts** role into the Portal and Social notifications: an alert is a capability, not a channel. The capability is delivered by pieces that already exist or are foundation stories: the alert source (F10), the live bar (F11), the history page `/alerts` (F11) and the SOC-072 platform notification (F10 bridge, notifications/03). E3's contribution is (a) the portal **entry point** to catch up (PRT-012 "bell icon / alerts page") and (b) the acceptance that the *whole* absorption holds from the participant's side. It builds no alert UI beyond the entry.

## Acceptance Criteria
- [x] **Entry.** Given the masthead `alertsEntry` slot (06), then `AlertsEntry` renders a bell icon, the visible text "Alerts" and the count of active alerts as **text** (e.g. "Alerts (2)"), right-aligned, linking to the shell's `/alerts` history; it is a real link, keyboard-operable, ≥ 44 px on coarse pointers, and the count is never conveyed by color or the icon alone.
  - `alertsAbsorption.test.tsx` "is a real link to /alerts in the masthead slot"; keyboard Enter in "a late joiner ..."; 44 px and focus ring in `alerts.static.test.ts`. Right alignment is 06's slot; story 17 passes the entry into it.
- [x] **Late joiner.** Given a participant who logs in after an alert was raised, when they open the portal, then the bar shows the active alerts (F11) and the entry shows the right count, and `/alerts` lists history reverse-chron with severity icon + text + scenario time (the page is F11's; this story verifies the path from the portal).
  - `alertsAbsorption.test.tsx` "a late joiner sees the bar, the count and the history path"; `ChannelRouter.alerts.test.tsx` (real shell, bar and router, Social disabled and enabled). The mounted portal channel is 17's.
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
Files: `features/portal/alerts/AlertsEntry*`. Reads the shell's `useActiveAlerts()` and the `alertsRoute` helpers. FontAwesome bell. One activation emits one `portal_module_click` with the non-module target `{ entityType: 'portal_link', entityId: 'alerts' }` (PC-6, Tom 12/22), through `usePortalLinkClickTelemetry()` in `layout/`.

**The shell owns `/alerts`** (Tom, 12/22): `resolveChannelPath` resolves it before any channel and `ChannelRouter` renders `channelRouter/AlertsPage` (Back + `AlertsHistory`) under the exercise brand, whatever channels are enabled. Social's route for it is gone.

## Dependencies
02, F10, F11. Can run with 09-13, 15, 16.

## Build notes
- Files (`features/portal/alerts/`): `AlertsEntry.tsx`, `AlertsEntry.module.css`, exported from `alerts/index.ts`. Story 17: pass `<AlertsEntry />` to the masthead's `alertsEntry`. It needs the session provider.
- Shell: `ChannelRouter.alerts.test.tsx` covers the route with Social disabled (portal link, bar "Details", cold load) and enabled (Social's link, bar, Back).
- Leaving Social for `/alerts` now unmounts Social, as any channel switch does. The Home composer's draft **text** survives (`social/services/homeDraftStore.ts`: memory only, per exercise, persona, account and acting human, cleared on sign-out and every sign-in; `homeDraft.test.tsx`). A post still sending when the participant leaves keeps the remounted composer locked until it settles, so it cannot be sent twice. If it fails, that composer shows the same banner until an edit or a new post. The Home post gives up after 240 s and counts that as unconfirmed (it may have posted). If a failed post had attachments, a remounted composer says they were not kept, until the next publish.
- **PO decision (Tom, 12/23): accepted for January.** Draft text surviving the visit is enough. **Follow-up:** keep draft attachments, loaded feed pages and scroll position across the visit (they were kept when Social owned the route).
- **Follow-up:** an idempotency key on `POST /api/posts`, so a resend of a post that did arrive is not a second post. The composer's lock and warnings only cover what this tab saw.

## Verification left to story 23
- SOC-072: one headline on the bar and in Social notifications, across portal, news and social.
