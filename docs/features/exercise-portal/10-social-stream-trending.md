# Story: Social Stream and Trending modules

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-005, PRT-003 (Trending), PRT-006, XC-001, COR-053, NFR-001, NFR-002  ·  **Design decisions:** D2-005, D2-006  ·  **Issue:** #774
**Stack:** frontend  ·  **World:** participant (portal rail, Pulse brand scope inside it)  ·  **Wave:** 3  ·  **Effort:** L

## Context
PRT-005: a live-updating sample of recent public posts with deep links into E2 (post → thread, account → profile), plus Trending (PRT-003) in the rail. The Pulse rail uses Pulse's own look (canonical seal, social brand scope, D2-006) inside the portal's aggregator page. It is also the **burst-legibility** surface of the portal: at 120 posts/min the stress is the training, jank is not (D0 §4.5, NFR-002).

## Acceptance Criteria
- [x] **Excerpt.** Given the host-scoped public feed (R-S1 `useRecentPublicPosts`), when the module renders, then it shows the latest five top-level public posts (no replies, no deleted/hidden, no DMs) using the social `PostCard` presentational parts with **all affordances absent** (no composer, reply, react, follow; COR-015 pattern), inside `SocialBrandScope`.
  - Tests: `SocialStreamModule.test.tsx` "excerpt"; `useRecentPublicPosts.test.tsx` (replies, deleted, hidden). Media and link cards are shown as a one-line note (build note 1).
- [x] **Deep links (PRT-005).** Given a post or author, when activated, then post → `socialPostPath(id)` (thread) and author → `socialProfilePath(handle)` (R-S1) inside the same host; the module never reaches into social routes by string.
  - Tests: `SocialStreamModule.test.tsx` "deep links"; `socialStream.static.test.ts` (barrel-only imports). Arrival on the thread / profile page is end-to-end (23).
- [x] **Burst-safe.** Given a feed arriving at 120 posts/min, when the module renders, then it keeps a **fixed footprint** (five slots, no height change), applies at most one visual update per 4 s showing the newest five, uses a short fade (none under `prefers-reduced-motion`), never moves a post under the pointer or focus, and a bench test shows no more than one commit per update tick and zero layout shift.
  - Tests: `coalescer.test.ts`; `SocialStreamModule.test.tsx` "burst-safe ... bench" and "never moves a post under the pointer / focus"; `socialStream.static.test.ts` (fixed slot height, fade, reduced motion). The bench shows no commit outside an update tick and at most two at one: Social's newly mounted cards take a second pass before paint to find their post id. jsdom does no layout: "zero layout shift" is pinned as five fixed-height slots, and a measured CLS is end-to-end (23).
- [x] **Pause (WCAG 2.2.2).** Given auto-updating content, then a visible, keyboard-operable "Pause updates" / "Resume" control stops and restarts updates; the region is `aria-live="off"` (posts are never announced one by one) with one polite summary at most every 30 s.
  - Tests: `SocialStreamModule.test.tsx` "pause (WCAG 2.2.2), hold and announcements", "one pause for both modules" and "takedown after the post has left the source window"; `TrendingModule.test.tsx` (mounted alone, keyboard); `coalescer.test.ts` "polite arrival count". The button is a native `button`, so it is keyboard-operable.
- [x] **Trending.** Given `useTrending` (R-S1), then the top five topics render as chips (text, never color-only) linking to the social explore/search destination; the module hides when `social` is disabled (no data source, conflict C-3) and when there are no topics.
  - Tests: `TrendingModule.test.tsx`. Each chip opens the topic's hashtag feed (build note 4).
- [x] **Scenario time.** Given post times, then they render through the social formatter / `ScenarioDateline` (COR-053); no wall clock.
  - Tests: `SocialStreamModule.test.tsx` "shows each post scenario time"; static wall-clock scan.
- [x] **Isolation and no new path.** Given the module, then its only data is the existing exercise-scoped feed (`GET /api/feed` + the live stream), so a cross-exercise post cannot appear; no portal-owned endpoint exists.
  - Tests: `SocialStreamModule.test.tsx` "reads only the session-scoped feed"; static scan (no api import). Also reads the cast (`GET /api/personas`) for authors (build note 2). A two-exercise proof is end-to-end (23).
- [x] **Mobile and a11y.** Given 320 px, then the module is full-width under Top Stories, targets ≥ 44 px, headings and axe are clean.
  - Tests: axe in both module tests; `socialStream.static.test.ts` (44 px). Checked once in Chromium at 320 px with a temporary harness (not committed): no sideways scroll, author target 47 px, button and chip 44 px. "Under Top Stories" and the page heading order are the layout's (07) and end-to-end (23).

## Out of Scope
Composing, reacting or replying from the portal, personalized feeds, a portal-owned trending algorithm (SOC-041/042 own it), moderation.

## Technical Notes
Files: `features/portal/modules/socialStream/**`. Exports `useSocialExcerpt` for the kiosk feed slide (19). **R-S1 is resolved by foundation story 21**: import `useTrending`, `useRecentPublicPosts`, `SocialBrandScope`, `socialPostPath`/`socialProfilePath` and the read-only `PostCard` from the `features/social` barrel; no adapter file and no deep imports. Reuse the existing explore baseline / feed store so no second feed subscription is opened.

## Dependencies
02, 07, **F21** (R-S1), F15. Can run with 09, 11-16.

## Build notes

Code: `features/portal/modules/socialStream/**`. `register.ts` registers `socialStream` (rail, order 30) and `trending` (rail, order 50); story 17 imports it from `modules/index.ts`. Exports: `SocialStreamModule`, `TrendingModule`, `useSocialExcerpt` (for 19: `{ slots, status, paused, arrivals, setPaused, setHeld }`; a `null` slot is a removed post).

Deviations and choices:
1. **Excerpt form of a card.** Fixed slots (9rem) cannot hold media: photos, video and link cards become a one-line note, the trailing card permalink is dropped, and text is clamped to two lines. The thread shows everything.
2. **Authors** come from `usePersonas` (`features/personas`), as news embeds do: the recent-posts hook returns persona ids only. A post whose author is not in the cast is skipped. Each mount makes its own `GET /api/personas`, and a persona created mid-exercise is skipped until reload (follow-up).
3. **Takedowns skip the 4 s window, Pause and the hold.** Signals, all through the social barrel: `useRemovedPostIds` (every `PostRemoved` push); `useUnlistedPostIds`, which re-reads the newest page every 30 s while the hub is down and once when it is back; and the 20-post window. A mount with no stream (passive participants / kiosk / preview) re-reads every 30 s and on window focus, and that page replaces its baseline, so new posts arrive too (through the usual 4 s window, Pause and hold). **For these sessions takedowns and new posts are up to 30 s late, pending PO acknowledgement** (D2-009). Concurrent re-reads share one request (and one settled within 2 s), so Stream and Trending cost one `GET` per period when the modules mount together (otherwise at most two `GET`s per period). The re-read fails closed: a shown post that fell off the server's newest page is blanked too. A blanked card keeps its slot; focus on it moves to the list wrapper, which does not hold updates. If nothing is left on screen, what remains is shown at once (unless paused).
4. **Trending destination** is the topic's hashtag feed (as Social's own panel does); Explore takes no query. The chips use the same coalescer (4 s, held under pointer/focus), one per row. A tag carried only by taken-down posts (`useRemovedOnlyHashtags`) is blanked at once; a change of rank, however far, waits for the coalescer. A taken-down post's tag that other posts still carry re-ranks.
5. Post and author activation are `PostCard`'s buttons plus `navigate`, not `ModuleLink` (no open-in-new-tab); they report through `trackClick` (post id, or the author's persona id as `contentId`). The "Edited" history dialog is not a module activation, so it is not tracked.
6. The header mark is FontAwesome `faHeartPulse` in the brand accent (D2-006 amendment, 2026-12-22).
7. Live edits, the "Pinned" marker and relative times update in place inside their slot, outside the 4 s window.

8. **One Pause for both modules** (`pauseStore`, keyed by exercise, cleared at sign-out). Each module shows the button in a row at the top of its body (`ModuleFrame` has no header slot), so either alone meets WCAG 2.2.2. A list with nothing yet still takes its first content while paused.
9. **Holds.** Focus holds updates when it is on a card (or a dialog opened from one), or visibly on the list; a tap on empty list space does not.

Follow-up: a removal feed independent of the post stream, so no-stream sessions and reconnects need no re-read.
