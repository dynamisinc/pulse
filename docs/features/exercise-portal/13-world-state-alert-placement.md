# Story: World-state shift and alert placement

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-010, PRT-011, COR-053, NFR-001, NFR-008  ·  **Design decisions:** D2-004 (amended by conflict C-2), D7-002  ·  **Issue:** #777
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 3  ·  **Effort:** M

## Context
PRT-010 makes the alert bar persist across every enabled channel: the shell hosts the one bar (D7-002, F11 wires it live), so the portal's job is **placement and mood**, not a second bar. E3 §3 and D2-004: the portal is where a participant *feels* the world state change; the page's mood shifts when an emergency alert is active. Per conflict C-2 the shift is **non-textual** (the platform adds no BREAKING chrome inside a channel, FC-9.5); the message is carried by the bar and by the lead story's own authored kicker.

## Acceptance Criteria
- [ ] **One bar.** Given the portal mounted in the shell, when alerts are active, then exactly one alert bar (`role="status"`) exists on the page, hosted by the shell directly above the portal masthead; the portal renders no second bar, banner or ticker, and the bar persists when the participant navigates to another channel (verified with 17's integration test).
  - **Partly.** `alertsAbsorption.test.tsx` "has exactly one status region, the shell bar's, above the masthead" (real `AlertBar`, portal composition). Placement in the real shell and persistence across channel navigation: story 17, `PortalChannel.mount.test.tsx` "has one alert bar, above the masthead, kept across a channel switch".
- [x] **World state.** Given `useAlerts()` from the shell, when the active set changes, then `usePortalWorldState()` returns `normal | info | advisory | emergency` = the highest active severity (FC-1 `AlertSeverity`), recomputed on every `AlertsChanged` set replacement (reconnecting clients converge) and back to `normal` when the last alert clears or expires.
  - `worldState.test.ts` `worldStateFor`; `WorldStateFrame.test.tsx` "follows the active set up and back to normal"; `alertsAbsorption.test.tsx` "recomputes from each replaced set, back to normal" (live `AlertsChanged`). Resync refetch is `useAlerts`'s own (`useAlerts.live.test.tsx`).
- [x] **Mood shift is non-textual (C-2).** Given `emergency`, then `WorldStateFrame` swaps a **bounded** set of CSS custom properties (a cooler page tint, a severity-colored masthead under-rule) and adds **no** words, chips, kickers or "live" labels of its own; `advisory` / `info` apply a lighter variant; every state meets AA contrast for all text/background pairs (a computed test over the four states).
  - `worldState.test.ts` (bounded set; computed contrast over four states, default and brand skins); `WorldStateFrame.test.tsx` "renders identical content, with no added words".
- [x] **Never color-only (NFR-001).** Given any state, then no information is conveyed by the mood alone: severity is announced by the shell bar's icon + label text; the mood adds no element or text to hide, and the decorative rule element is `aria-hidden`.
  - `WorldStateFrame.test.tsx` "adds no bar, banner or live region: only its own hidden, empty rule"; severity word on the bar asserted in `alertsAbsorption.test.tsx`.
- [x] **Motion.** Given a state change, then the transition is a short color change only, disabled under `prefers-reduced-motion`, with no flashing (WCAG 2.3.1).
  - `alerts.static.test.ts` (colour-only 240 ms transition, no animation, `transition: none` under reduced motion). Stylesheet text only; computed style in a browser is story 23's.
- [x] **Content drives the rest.** Given D2-004's "swaps lead story, top stories, rail", then the portal does so **only through published content** (09, 10, 11, 12 react to their own data); there is no portal-side special case keyed to alert state, which a test asserts by rendering the same content under all four states.
  - `WorldStateFrame.test.tsx` "renders identical content ... in all four states" (real masthead and `PortalLayout`, stub module); `alerts.static.test.ts` scans `layout/`, `masthead/` and `modules/` so later modules (09-12), sources and stylesheets, cannot key on alert state.
- [ ] **Watermark and chrome.** Given the emergency state, then the lead hero still reserves the EXERCISE chip and compliance chrome is untouched (NFR-008).
  - **Partly.** The masthead hero keeps the watermark slot under `emergency` (`WorldStateFrame.test.tsx`); the frame's CSS reaches nothing outside itself (`alerts.static.test.ts`). The *lead* hero is story 09's; chrome over the composed page is 17 / 23.

## Out of Scope
Raising or clearing alerts (E7 / F10), the alert bar's design (final, D7-002), a "WATCH LIVE" control, the alerts entry (14), a portal-era alert hero, any text added by the platform.

## Technical Notes
Files: `features/portal/alerts/{usePortalWorldState.ts*, WorldStateFrame.tsx*, worldState.css*}`. Consumes the shell's `useAlerts` unchanged; uses the CSS variable names declared in 06's tokens. 17 mounts `WorldStateFrame`.

## Dependencies
02, 06 (variable names), F11. Can run with 09-12, 14-16.

## Build notes
- Files (`features/portal/alerts/`): `worldState.ts` (pure state + palette), `usePortalWorldState.ts`, `WorldStateFrame.tsx`, `worldState.module.css`, `index.ts`.
- **Story 17 mounts**, inside `PortalSkinScope`: `<WorldStateFrame masthead={<PortalMasthead alertsEntry={<AlertsEntry />} />}>{<PortalLayout ... />}</WorldStateFrame>`. The frame draws the masthead, then its under-rule, then the children; no DOM position or tag is assumed.
- State comes from the shell's read-only `useActiveAlerts()`; the alert bar owns the push subscription, so one reconnect is one `GET /alerts` (`alertsAbsorption.test.tsx` "one reconnect, one read").
- `alertsAbsorption.test.tsx` "the entry count and the emergency state match the bar after every push" holds the portal to the bar.
- The tint is computed from the finalized skin tokens, so a brand override keeps its own colours. It is halved, then dropped, if it would lower a text pair below the skin's contrast (capped at 4.5:1).
- Variables set: `--pulse-skin-bg`, `--pulse-skin-surface`, `--pulse-portal-world-rule`.

## Deviations
1. **Under-rule.** 06's masthead already draws a red rule (`--pulse-skin-breaking`) in every state, so overriding that variable would leave `emergency` unchanged and would recolour module "breaking" marks. The frame instead draws its own 4 px rule element below the masthead (transparent when normal, so nothing moves). No masthead or skin file was edited.
2. The stylesheet is `worldState.module.css` (a CSS Module), not `worldState.css`.

## Notes for story 17's visual pass
- In `emergency` the frame's red rule sits directly under the masthead's own red rule (one 8 px band). Check it reads as intended.

## Playwright checks for story 23
1. In a real browser, each state paints the tint and the under-rule below the masthead, at 320 px and desktop, and compliance chrome is unchanged.
2. Under `prefers-reduced-motion`, a state change has no transition (computed style).
3. Raising an emergency alert changes the bar, the entry count and the mood together, and the lead hero keeps its EXERCISE chip.
