# Story: The wire, org newsrooms and release page

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-010, PRS-011, PRS-012, PRS-005 (markers), PRS-003 (author-visible scheduled state)  ·  **Design decisions:** D4-003, D4-008, D4-012 (watermark slot), D4-001  ·  **Issue:** #745
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 5  ·  **Effort:** L

## Context
What citizens, media and officials read: The Wire Room (reverse-chron list with org letterhead, org filter), each org's newsroom ("the county's website newsroom"), and the release page
(letterhead, headline, contact block, the rich body with an optional PDF **attachment** to download, revision markers). Public to **all** participants, citizens included (D4-008). Austere, credible, letterhead-forward — a deliberate contrast
with Social's noise; never a CMS look. Mounts via `registerChannel('press')` on the foundation router (F12).

## Acceptance Criteria
- [x] **Channel mount.** Given the press channel is enabled, then `/press`, `/press/:outletSlug` and `/press/:outletSlug/:contentSlug` render inside the shell under `OutletSkinScope` for `wire-room`; disabled → the shell's participant-world not-found (F08/F12).
- [x] **The wire (PRS-010).** Given published releases, then the wire lists them newest-first by `publishedScenarioTime` with each org's letterhead/logo, headline, the non-empty derived dek (`ReleaseDek`, R-P1), the publishing org as the row's source (`outlet.name`), scenario-time dateline (`ScenarioDateline`), an org filter (by newsroom), live-updating via `useChannelStream` (new item announced politely, no jump while reading), and a staged empty state; open to every participant role with no PIO gating on read.
- [x] **Org newsroom (PRS-012).** Given `/press/:outletSlug`, then only that org's releases show under its letterhead; an unknown or other-exercise slug is the same not-found.
- [x] **Release page (PRS-011).** Given a release permalink, then it renders letterhead, "FOR IMMEDIATE RELEASE" + dateline, headline, contact block, the sanitized rich body (`SanitizedBody`) and, when present, a **PDF attachment block** (file name, size, a "Download PDF" link to the signed attachment URL — no inline rendering; inline pages are post-December, story 03), the org's attached images with `ExerciseBands` when required, and a "Join the discussion on Pulse" link when `pairedPostId` exists.
- [x] **Revision markers (PRS-005, COR-053).** Given an `update` revision, then the page shows "Updated 14:32" in scenario time with the optional note; prior versions are not shown to the public (author/staff only, story 11); a `silent_rewrite` shows no marker.
- [x] **Author-visible embargo (PRS-003, D4-003).** Given an org member views their own embargoed release (wire row and `/press/…` permalink, which 404s from the public route), then the amber "SCHEDULED — releases in 19m" chip (story 07's `ScheduledChip`) shows on the author's wire row and on the permalink, via the author endpoint fallback; a non-member gets the ordinary not-found; the public wire never lists it.
- [x] **Retracted tombstone (XC-010, Q1).** Given a retracted release, then the permalink shows the in-fiction tombstone in the Wire Room skin (no headline, "This release has been withdrawn" with scenario time), and the wire row disappears live on `ContentRetracted`.
- [x] **Watermark and chrome (NFR-008, D4-012).** The release page reserves the `WatermarkSlot` (bottom-right chip over imagery) when `isWatermarkRequired`; chrome and watermark are never both off; the platform adds no BREAKING/"exercise"/"sponsored" chrome inside the page (FC-9.5).
- [x] **Skin (FU-1 resolved).** This story registers the final `wire-room` tokens with `registerSkinTokens('wire-room', …)` (replacing F13's stub) and the `ext.press` schema with `registerSkinExtension('press', …)`; the token file carries institutional letterhead values; per-org logo/letterhead overrides come from the outlet's `SkinOverridesJson`; no COBRA theme, no default MUI look, FontAwesome only.
- [x] **Telemetry (XC-004).** Opening a release permalink emits the client `article_view` with `payload.kind = 'release'` once per session+item (F15 hook); no event is emitted for list scrolling; nothing is emitted twice for server-side events.
- [x] **Accessibility (NFR-001, #680, 508).** Landmarks (`main`, newsroom `nav`), logical headings, filters keyboard-operable, new-release announcements in a polite live region, the attachment link has a descriptive accessible name ("Download PDF: {fileName}, {size}"), all text AA contrast, axe clean on wire, newsroom, release and tombstone.
- [x] **Mobile-first.** At 360px the wire is a single column, letterhead compact, org filter a bottom sheet/select, the attachment block is a full-width tap target.
- [x] **Isolation (XC-001).** All reads go through the F06/F15 hooks (`useContentList`, `useContentItem`) which carry no exercise id; cross-exercise permalinks 404.

## Out of Scope
The composer (07/08), approval UI (10), the portal's Press Room module (PRT-003, E3), link-preview (F06), search, comments, share buttons beyond the foundation's, the weather/news pages.

## Technical Notes
Files: `features/press/{wire,release,skin}/**`, `features/press/index.ts` (`registerPress()` — one `registerChannel('press', …)` call, wired by the orchestrator). Skin token values are registered from `features/press/skin/` through F13's `registerSkinTokens` / `registerSkinExtension` (no foundation file is edited; F13's `wire-room` stub is the pre-registration fallback). The author-only fallback (author endpoint on a public 404) renders `ChannelNotFound` itself on a final 404 (F12 leaves it to the page). Runs on `features/press/mocks/` + F15 mocks until F06 is live.

## Dependencies
Stories 01; foundation F06, F09, F12, F13, F14, F15; story 07 for `ScheduledChip` (**no longer depends on story 03**). Can run with 08, 10, 11, 12, 13, 14.

## Tests
RTL per page and state (live add, retract, embargoed-author, tombstone); axe sweep; skin-isolation test (no COBRA import — lint check); scenario-time formatting tests.

## Implementation notes (build, 12/22)

**Where it lives.** `features/press/wire/**` (wire, live list, rows, held arrivals), `newsroom/**`, `release/**` (page, attachment block, revision markers, tombstone, author preview), `skin/**` (final `wire-room` tokens and `ext.press`), `shared/**` (frame, letterhead, states, outlet helpers, the author scheduled-list hook, one stylesheet), `mocks/{publicFixtures,pressPublicMock,installPressPublicMock}.ts`. Shared-file edits are additive: `routeTable.ts`, `routes.tsx`, `index.ts`, `mocks/index.ts`, `PressChannel.tsx`. `App.tsx`, the staff registry and `Program.cs` are untouched.

**Data.** The public reads are foundation F06/F15 (`useOutlets('press')`, `useContentList`, `useContentItem`); press adds no public route and sends no exercise id. The author fallback reads story 04's `GET /api/press/releases?state=scheduled`, only for a person `GET /api/press/orgs` says may release, and re-reads it on a press publish, retraction or reconnect. Story 05 (not merged at `b6e7f14d`) is what makes a release `scheduled`; no story 05 route is called here.

**Decisions and deviations.**
- **Mock.** The channels mock holds no press releases and is foundation-owned, so `pressPublicMock` adds a request interceptor that swaps the adapter for press public GETs only, when `USE_MOCK_PRESS` is on. The adapter and its fixtures are a dynamic import, so a live build neither installs nor bundles them.
- **Registration** stays story 07's side-effect import of `features/press` (the story text names `registerPress()`; there is no such function and none is needed).
- **Corrections.** A participant `correction` revision shows as "Corrected {time}" beside the AC's "Updated". `silent_rewrite` shows nothing: markers come from `revisions[]` only, and the dateline is never given `updatedScenarioTime`.
- **Additions not spelled out in an AC:** a "New release" link (wire and newsroom, press officers only), "Open the release sheet" on the author's row and preview, "Older releases" paging, and the org filter kept in `?org=`.
- **Watermark.** Each image reserves the slot; a release with no image reserves one on the paper.
- **Held arrivals.** A new release is inserted at once at the top of the page; once the reader has scrolled it waits behind "Show N new releases" (announced politely either way).
- **S-4 (story 07).** `PressChannel`'s focus key now names the arrival, not the path: an adopted draft keeps the key, and a later "New release" moves focus.
- **Your drafts (press fault F3, 12/30).** The wire shows a "Your drafts" section to whoever "New release" shows for (may release as an org and may write: not after EndEx, not read-only); nobody else sees it or sends the request. It lists the author's OWN orgs' never-submitted drafts (org-mates' included) from story 04's `GET /api/press/releases?state=draft`, newest save first, five at a time with "Show all drafts (N)". Each row has the letterhead, the headline (or "Untitled draft") linking to the composer, and "Saved" with the scenario time (`savedScenarioTime`, never the wall clock). The org filter applies, a returned release is not repeated, and a failure is said in the list's one polite region.

**Open items.**
- Not looked at in a browser: the 360px layout, 44px targets and contrast are pinned from the stylesheet and token values (axe in jsdom has no contrast or layout). Screen-reader behaviour is untested.
- The server should reserve the newsroom slug `compose` in story 01's `OrgNewsroomProvisioner` (the composer route shadows it). The client now drops such a newsroom from the filter and nav, but its release permalinks would still open the composer.
- **Product call for Tom:** times render 12-hour ("2:32 PM") from the foundation formatter; the AC's example reads "14:32". Unchanged.
- An embargo cancelled by an org-mate sends no push, so another member's open wire keeps the SCHEDULED row until it is re-read (remount or window focus).
- The embargo preview's letterhead uses `ReleaseOrgDto.letterhead`; the public page uses the outlet's logo and `ext.press.letterheadAddress`. The two come from the same outlet on the server.


## Gate 1 fold (12/22)

- **W-1** The "Show N new releases" pill is `position: fixed` (bottom centre, as news), so it never moves the list.
- **W-2** The scheduled list is re-read only for a publish or retraction of a listed release, and on reconnect.
- **W-3** Mock scenario `harborOnly` (the server over-returns another org's embargo) pins the client-side org filter.
- **S-1** A newsroom slugged `compose` is not listed. **S-3** The PDF link says it opens in a new tab; an unsafe URL is never a link. **S-4** An embargo lifting under the preview goes to the published page through the loading state. **S-6** "Older releases" announces a failure and offers a retry; the mock honours `cursor` / `limit` (20 per page).

## Review fold (cold review and browser check, 12/22)

- **W-1** The live region counts only releases that entered THIS list (`useListArrivals`), so another org's publish is silent on a newsroom or an `?org=` wire.
- **W-2** "Show N new releases" moves focus to the first revealed headline, without scrolling.
- **S-1** A failed re-read at embargo lift shows the error state with "Try again". **S-2** A member sees loading, not the not-found, while the scheduled list is in flight; non-members get the identical not-found.
- **S-3** A frame during an in-flight scheduled read queues one follow-up read.
- **S-4** The public mock is out of the live bundle (checked with a `VITE_USE_MOCK_DATA=false` build). `pressMock` and its `fixtures.ts` (stories 07 and 08) are still imported statically and still ship; left alone because story 08 shares them.
- The pill sits above the shell's bottom banner (`--pulse-chrome-bottom`). Pinned from the stylesheet, not looked at in a browser.
- **Second fold.** The S-2 wait is for the first scheduled read after mount only, so a reconnect re-read leaves the not-found in place. Arrivals are counted against every id the list has ever held and its oldest release, so older pages and a same-batch retract plus publish are read correctly; a resync that brings newer releases is announced.

