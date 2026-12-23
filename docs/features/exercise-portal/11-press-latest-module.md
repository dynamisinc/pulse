# Story: Press Room latest module

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-003, PRT-006, COR-053, XC-001, NFR-001  ·  **Design decisions:** D2-005  ·  **Issue:** #775
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 3  ·  **Effort:** S

## Context
PRT-003 lists "Press Room latest (E5)". A compact list of the most recent public releases on the wire, each linking to the release page. It is the "what are organizations saying" counterpart to Top Stories, and the proof that participant-authored releases (E5 is the only participant-authored channel) show up in the public front door.

## Acceptance Criteria
- [x] **List.** Given `useContentList({ channelId: 'press', limit: 5 })`, when the module renders, then it shows up to five rows, each with the publishing organization (outlet name, as text), headline, dek (R-P1) and scenario dateline, newest first.
  - Tests: `PressLatestModule.test.tsx` "asks the press channel for five", "shows up to five rows". "Newest first" is the server's order; the module does not re-sort.
- [x] **Links.** Given a row, when activated, then it goes to the release's host-relative `permalink` (`/press/{org}/{slug}`), and "See all →" goes to `/press` only when `press` is enabled.
  - Tests: `PressLatestModule.test.tsx` "links a row to its permalink ... See all to /press", "off-host permalink"; "is not mounted at all ... when press is disabled". `/press` and the release page themselves arrive with press story 09; arrival there is end-to-end (23).
- [x] **Never early (PRS-003).** Given an embargoed or scheduled release, then it never appears (a fixture test asserts the list contains only `published` items); a retracted release disappears on `ContentRetracted`; a revised release shows its current headline after `ContentRevised`.
  - Tests: `PressLatestModule.test.tsx` "never early, never after retraction": a `scheduled` row rejects the whole list, a non-published pushed frame is dropped, retraction applies at once (also under focus and on the first flush), revision updates followed and held rows. That the server never lists an embargoed release is proven by press story 15 and end-to-end (23).
- [x] **Live (PRT-006).** Given `ContentPublished` on the press channel, then the new row appears at the top without a refresh, coalesced to at most one polite announcement per 5 s, and the list never reflows under the reader's focus, except once on a reconnect (see deviation 4).
  - Tests: `PressLatestModule.test.tsx` "Press latest: live": top insert without a re-read, held under keyboard focus or pointer, one polite announcement per 5 s. A live hub delivery is end-to-end (23).
- [x] **Letterhead restraint.** Given the module, then it renders text rows only (no org logos or letterhead art, which belong on the release page) in the portal's own tokens, with no platform label such as "official" or "verified".
  - Tests: `PressLatestModule.test.tsx` "draws text only, with no platform label"; `pressLatest.static.test.ts` (no picture, skin variables with fallbacks, no MUI or COBRA).
- [x] **Empty, mobile, a11y.** Given no releases, `press` disabled or a fetch error, then the module hides cleanly; at 320 px rows are single-column with ≥ 44 px targets; axe is clean.
  - Tests: `PressLatestModule.test.tsx` "states and accessibility" (empty, error, disabled, loading, axe); `pressLatest.static.test.ts` (single column, no fixed width, 44 px link target). jsdom does no layout, so a measured 320 px check is end-to-end (23).

## Out of Scope
Authoring (E5), org newsroom pages, filters, the release page itself.

## Technical Notes
Files: `features/portal/modules/pressLatest/**` (+ `register.ts`). Reuse F15 hooks and F09 stream. R-P1 is **applied in press stories 01/04/09/15**: every release summary has a non-empty derived `dek` and `outlet.name` = the publishing org, and scheduled/embargoed releases never appear in any list, so rows are never headline-only and this story has no fallback path.

## Dependencies
02, 07, F06, F15, press 01. Can run with 09, 10, 12-16.

## Build notes

Code: `features/portal/modules/pressLatest/**`. `register.ts` registers `pressLatest` (lead, order 20); story 17 imports it from `modules/index.ts`. Exports: `PressLatestModule`, `usePressLatest` (`{ status, releases, arrivals, setHeld }`).

Deviations and choices:
1. **Heading** is "Press Releases"; the layout harness stub was renamed to match (it said "Official Releases", the kind of platform label the AC forbids).
2. **Hold rule.** New releases wait while the pointer or keyboard focus (`:focus-visible`, so a Ctrl/Cmd-click does not freeze the list) is on the list, and apply when it leaves. There is no "N new" button, and scrolling alone does not hold.
3. **Held rows come only from the server's current five.** A row pushed out by a newer release, or dropped with no frame (outlet switched off, reset, bulk clear), goes at once even under hold, so the list can be shorter until the hold ends. This is deliberately simpler than Top Stories' displacement rule. A retraction also leaves the held set, so a restore is a new arrival.
4. **Resync** (orchestrator decision 2026-12-22, pending PO confirmation). On a reconnect the hold is discarded and the module follows F15's revalidated list, because a hold computed from a pre-gap list can keep a row retracted during the gap. So the list can reflow once under the reader; the next pointer or focus holds again.
5. **Focus.** A focused row that is removed hands focus to the next row, else the previous, else the heading (`tabindex="-1"`); if the module hides (with a row or "See all" focused), to the next focusable element after it. Focus is moved however it got there, since a screen reader's virtual cursor is not reliably `:focus-visible` (WCAG 2.4.3); focus that was not `:focus-visible` is moved with `preventScroll`, so a mouse user is never scrolled. A window losing focus keeps the hold. Chromium behaviour on node removal is not checked outside jsdom (23).
6. **No client-side state filter.** The channel contract guards already refuse any row or frame that is not `published`, so a leaked scheduled row hides the whole module (fail closed).
7. **No backfill on retraction** beyond rows already loaded; if none are left the module hides.
8. **Announcements** count published releases actually shown: not ones that land outside the five, held ones only when the hold ends, and not a duplicate or late publish of a row already shown (after a resync, rows the list no longer has are forgotten, so a restore is announced). So after a resync, a row dropped without a retraction and then re-inserted by a late publish is announced as new; before any resync it appears silently. One that arrives while the module is hidden appears without an announcement.
9. The dateline uses the `relative` format, as Top Stories does.

Follow-up (layout, story 07): `ModuleFrame` could keep its live region mounted while hidden and expose its heading for focus, so modules need neither the DOM lookup nor the `display: contents` wrapper used here.
