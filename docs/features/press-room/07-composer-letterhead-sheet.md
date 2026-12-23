# Story: Composer — the letterhead sheet

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-002 (rich-text-first; PDF as attachment), PRS-004, PRS-001  ·  **Design decisions:** D4-001, D4-005, D4-006, Q-03 (Tom, 10/29)  ·  **Issue:** #743
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 4  ·  **Effort:** L

## Context
"The critical screen" — designed for a stressed PIO. The composer **is** the release artifact: letterhead and contact block prefilled, a **rich-text body** (Tom, 10/29, Q-03: rich text first) and the headline as the only
required input. A finished PDF is an optional **download-only attachment**, not the body; inline PDF rendering and headline-from-PDF suggestion are post-December (story 03). It is **not** a form, and it is **not** the staff console. This story builds the sheet and its inputs; timing/cross-post/confirm (08) and revise (11) and the
returned banner (10) plug into declared slots.

## Acceptance Criteria
- [x] **The sheet, not a form (D4-001).** Given a PIO opens "New release", then the screen renders as the letterhead sheet in the `wire-room` skin: org letterhead + contact block prefilled from `ReleaseOrgDto`, a "FOR IMMEDIATE RELEASE" line, dateline, a large headline field, and the body area; there are no form labels/admin chrome around it, and the only inputs are on the sheet.
- [x] **Rich-text body is the primary input (PRS-002, Q-03).** Given the body area, then it is a rich-text editor that emits only the `rich-tables` allowlist (headings, lists, tables, bold/italic, safe links), and **pasting from Word is first-class, not a fallback**: Word formatting that is in the allowlist survives, everything else is stripped (the server sanitizer is authoritative; the client shows the cleaned result); a pasted script, handler or `javascript:` link is inert. The editor library is **Tiptap** (Q-13 decided, Tom, 10/29; shared with news 17), with its schema restricted to the `rich-tables` allowlist.
- [x] **PDF is an optional download-only attachment (PRS-002).** Given a quiet "Attach a PDF" affordance under the body (keyboard-operable "Choose a PDF" button, drag-and-drop on desktop), when a PDF is picked, then it uploads through `POST /api/press/documents` and shows as an **attachment chip** (file name, size, `Replace`, `Remove`) — no page rendering, no headline suggestion — and **nothing publishes** as a result of the attach; a rejected PDF (cap, deny-list scan) shows a readable reason from story 02, never a raw error. The attach control is simply not rendered if the document kind is unavailable (story 02 cut).
- [x] **Headline is the only required input.** Given a headline and nothing else, then the sheet is publishable (a non-blocking note says the release has no body or attachment); with no headline, publish is disabled with a reason announced to assistive tech.
- [x] **Image attachment.** Given an image dropped or picked, then it uploads through the existing media path, needs alt text (prompted, not blocking), and renders on the sheet with `ExerciseBands` when required.
- [x] **Releasing as (D4-005, PRS-001).** Given the human may release as more than one org, then a "Releasing as {org} ▾" chip (reusing the existing "Posting as" UI in the social `Composer.tsx` where it fits; `posts/06` is not a December dependency) swaps letterhead, contacts and paired handle live, one identity at a time, granted orgs only; with one org the chip is read-only text.
- [x] **Ambient autosave (D4-006, PRS-004).** Given edits, then a passive header status shows "Saving…" → "Saved at {scenario time}" (scenario time, COR-053); there is **no Save button**; a failed save shows a persistent "Not saved — retry" status and keeps the local text; a 409 prompts a non-destructive reload showing what changed.
- [x] **Capture disclosure (NFR-007).** Given the edit timeline is retained for evaluation, then the sheet shows the standing disclosure string from story 12 in the header's help text (not a modal).
- [x] **Accessibility (NFR-001, #680).** The rich-text editor is keyboard-operable with labelled toolbar controls, the attachment control has a keyboard-operable "Choose a PDF" button and a live-region announcement for upload/saved/error states; the Releasing-as chip is keyboard-reachable; autosave status is text, not color-only; axe clean; targets ≥ 44px on coarse pointers.
- [x] **Mobile-first (D0 §4.6).** At 360px the sheet is single-column, letterhead collapses to a compact header, the toolbar collapses to a compact bar, the attachment control is "Attach a PDF", and the publish panel slot sits in a sticky bottom bar; no horizontal scroll.
- [x] **No-enterprise-look and two worlds.** Sheet uses wire-room skin tokens; no COBRA, no default MUI look, FontAwesome only; no `Date.now()`/`toLocale*`.

## Out of Scope
Inline PDF rendering and headline-from-PDF suggestion (story 03 and the old D4-001 sign-off #11, post-December), release timing, cross-post, the confirmation sheet (08); revise-after-publish (11); approval banner content (10, slot only); wire/permalink (09); staff composer (13); a separate "save draft" affordance (D4-006).

## Technical Notes
Files: `features/press/composer/sheet/**`; exposes `<ReleaseComposer>` with slots `publishPanel`, `returnedBanner`, and **owns the shared `ScheduledChip`** (`composer/sheet/ScheduledChip.tsx`: amber, ⏱ icon + text, scenario-clock countdown; imported by 08 and 09 so neither depends on the other). Runs on `features/press/mocks/` until 04 lands (PC-2 is the seam). Reuse `core/media` upload, `ExerciseBands`, `useScenarioTime`.

## Dependencies
Stories 01; 04 (mock until live); foundation F13, F14 (**no longer depends on story 03**). The rich-text library is decided (**Tiptap**, Q-13, Tom 10/29), so there is no library gate. Can run with 05, 06, F15, F16, F17, F18, F19.

## Tests
RTL for rich-text paste sanitization display, attach (no publish), autosave states, chip; axe; a mobile-width snapshot check; manual stress-path walk (type or paste → headline → publish).

## Implementation notes (build, 12/18)

**Where it lives.** `features/press/composer/sheet/**` (the sheet), `features/press/data/**` (API client, typed errors, React Query hooks for `/api/press/orgs`, `/releases[/{id}]`, `/documents`), the author routes of `features/press/mocks/pressMock.ts`, and the mount (`features/press/index.ts`, `PressChannel`, `routeTable.ts`, `routes.tsx`, `pages/ComposeContainer.tsx`). `App.tsx` imports the channel in its own orchestrator-seam commit.

**Slots.** `<ReleaseComposer orgs initialRelease publishPanel returnedBanner onCreated documentsAvailable disclosure />`. A slot is a node or a function of `ComposerSlotContext` (`release`, `fields`, `org`, `blockedReason`, `headlineOnlyNote`, `locked`, `autosaveState`, `flush()`, `adoptRelease()`). `publishPanel` is the sticky bottom bar below 960px and the right-hand column above it; `returnedBanner` renders above the sheet and only for a `returned` release. Both render nothing here; neither wrapper element exists unless a slot is supplied. Story 08 should `await flush()` before it publishes or schedules and `adoptRelease(dto)` with the answered DTO.

**`ScheduledChip`** (`composer/sheet/ScheduledChip.tsx`): props `scheduledScenarioTime` (ISO), optional `timeZone`, `className`. Amber, clock icon plus "Scheduled — releases in 19m · 11:24 AM", countdown against the scenario clock (refreshed every 15 s, not a live region). The composer also shows it in the locked note of a `scheduled` release.

**Decisions and deviations.**
- **Images contract.** Story 04's `ReleaseWriteRequest.images: [{ mediaId, alt }]` is a LOCAL type (`data/pressWriteBody.ts`, `ReleaseWriteBody`); `features/press/contract/**` was not edited. A described image goes in `images`; an undescribed image the server already holds stays in `imageMediaIds`; a NEW undescribed image is held on the sheet (the server refuses a new image without alt, and made-up alt text would be worse). The sheet says so beside the image, so alt is prompted, never blocks release, but a new image is not persisted until it is described. Reconcile at merge: replace the local type with the contract's.
- **Blank draft headline.** A fresh draft has an empty headline until the PIO types one, but `isReleaseAuthorDto` requires a non-empty one. `readReleaseAuthorDto` guards with a stand-in and returns the true blank. Open item: relax the contract guard for `draft`/`returned`, then delete the stand-in.
- **Releasing as.** The social composer has no "Posting as" chip yet (its header says it is out of scope), so `ReleasingAsChip` is self-contained: read-only text for one org, a `menu` of `menuitemradio` for several. Choosing an org resets the contact override so the new org's default contact shows.
- **Word.** `cleanPastedHtml` repairs Word's fake lists and maps `h1` to `h2` (`b`/`i` are already strong/em in the schema), matching the server mapping; everything else is the schema.
- **Capture disclosure.** `CAPTURE_DISCLOSURE_DEFAULT`, overridable by the `disclosure` prop once story 12 serves it.
- **PDF unavailable.** `documentsAvailable={false}` removes the control. Nothing detects the cut yet, so the container does not pass it.
- **Live regions.** Two polite regions: saves (first save, recoveries, failures, conflicts) and activity (uploads, attaches, refusals). Saved announces once, not per keystroke.
- **Locked releases** (`scheduled`, `pending_approval`, `published`, `retracted`) open read-only and save nothing.
- **Route table for story 09.** `routeTable.ts` `PRESS_ROUTES` (react-router `RouteObject[]`, matched by `matchPressRoute`) holds `/press/compose` and `/press/compose/:releaseId`; add entries plus cases in `PressRouteMatch` / `routes.tsx`.

**Not verified.** Axe is jsdom-only (no contrast, no layout); the 360px layout and 44px targets are pinned from the stylesheet text and were not looked at in a browser. Real screen-reader behaviour of the live regions and the toolbar is untested. The manual stress-path walk is not done.

### Gate-1 fold (12/18)

Fixed on the same branch, in new commits:
- **CR-001** focus: the first save's address swap carries router state `{ adoptedDraft: true }`; `PressChannel` holds its focus key on it, so the shell hook no longer pulls focus to the heading mid-typing. A test with the REAL hook types after the first save.
- **CR-002** `onCreated` (and so the navigation) only fires while the composer is mounted; the unmount flush still saves. Test: leave inside the debounce and the location stays put.
- **W-001** the blank-sheet gate applies only while creating; clearing a saved draft saves. **W-002** the org chip is read-only once a draft exists (with a reason) and the mock refuses an org change (400) like the server. **W-003** a 4xx other than 409 is a `rejected` state with readable copy; no per-keystroke retry, explicit Retry only. **W-004** `heldImageCount` in `ComposerSlotContext` and `FlushResult`. **W-005** a locked server copy offers only "Load their version"; `keepMine` refuses. **W-006** `beforeunload` while dirty / error / rejected / conflict (a conflict: unsent edits, or a sheet that differs from their copy), `pagehide` flush (later cut, see below). **W-007** tests added. **W-008** max-len warnings cleared (0 errors, 0 warnings in `features/press`).
- **S-002** a cleared alt on a saved image re-sends its saved alt in `images` (held, not erased). **S-003** headline and dateline in the 44px coarse block. **S-004** alt prompt linked by `aria-describedby`. **S-005** inline styles moved to CSS modules. **S-006** not applied: the shared `LiveRegionAnnouncer` announces "N new stories" arrival counts and cannot carry free text, so the composer keeps its two small polite regions. **S-001** waits for story 04's contract merge; a TODO marks the stand-in in `data/pressApi.ts`.
- **B-1** a logo that fails to load falls back to the monogram. **B-2** root cause is foundation: `SkinScope` mounts a FUNCTION theme and the participant shell has no outer MUI `ThemeProvider` (`BrandThemeProvider` is a CSS-variable scope), so MUI warns; Social never does because it mounts its own provider first, and any outlet skin directly under the shell (news too) would. Press-side fix: `skin/OuterThemeRoot.tsx` mounts a bare `createTheme()` above the press subtree. Foundation files untouched; a proper fix belongs in `SkinScope` (use an object theme when `parent?.outerTheme` is absent). **B-3** the toolbar is one scrollable row on a phone and wraps from 640px.


## Cold review fold (12/18)

Folded from the cold Sonnet review at `32fc4522`.

- **W-1** A 409 is read as story 04 sends it: ProblemDetails with the release under `item` (a bare DTO is still read). The mock answers in the same shape. A 409 with no readable copy still pauses in `conflict` (never an endless retry); the prompt offers "Try loading their version again".
- **W-2** 408 / 423 / 429 / 503 are transient: state `error` with accurate copy (not "refused"), retried on the next edit, plus one timed retry when the server sent `Retry-After` (capped at 30 s).
- **W-3 / W-7** In-app navigation away from a sheet whose text is not on the server (failed, refused or conflicting save, or an image held for want of alt text) asks first (Stay / Leave anyway). Data router only; the draft's own first-save address change is never blocked. A conflict counts when there are unsent edits OR the sheet differs from their copy, including one opened by a refused publish (story 08).
- **W-4** (superseded by the re-review fold below: the keepalive `pagehide` save was REMOVED).
- **W-5** `flush()` loops until no save is in flight, so overlapping flushes return the latest release.
- **W-6** Inputs are 16px or more on touch screens; placeholders raised to meet 4.5:1 (headline is large text, 3:1).
- **W-7** The alt input is described by its prompt until it has text.
- **S-1** An explicit "no contact" survives a reload (`NO_CONTACT`).
- **S-3** Drop is ignored while an upload is in progress. Image order across `images` / `imageMediaIds` is the server's; not fixed here.
- **S-4** Autosave callbacks and the hook result are memoized; the outer theme is a module constant.
- **S-2 (known gap)** There is no idempotency key: a create retried after a lost response can duplicate the draft. Needs a story 04 contract change.

## Re-review fold (12/18)

Folded from the fresh review of `462eaec4..7b86b76c`.

- **Deliberate scope cut: no `pagehide` keepalive save.** `saveOnPageHide`, its `fetch` and its tests are gone (orchestrator decision). The nets are the debounced autosave, the unmount flush, the `beforeunload` warning and `UnsavedGuard`. Accepted risk: a hard close after the PIO ignores the warning can lose up to one debounce window (1.2 s) of typing. This also removes the CORS-preflight concern.
- **CR-001 identity.** Autosave is bound to the page identity: `getSessionMarker() !== getPageSessionMarker()` (`core/auth/tokenStore`) refuses every release write and upload, goes to the `reload` state ("Not saved", a **Reload page** button) with "you signed in as someone else in another tab, reload", and sends nothing. `beforeunload` does not prompt when the identity changed, so the identity reload proceeds.
- **W-1** The leave guard exempts only a `REPLACE` from `/press/compose` to `/press/compose/{id}` carrying the adoption state (`isAdoptionOfOwnDraft`). `PressChannel` applies the same rule (`useNavigationType`, previous path), so Back onto that entry is a real arrival: it is guarded and moves focus (WCAG 2.4.3).
- **W-2** The Retry-After timer is armed only while mounted; an unmount flush answered 429 arms nothing.
- **W-3** The org chip is disabled while the create is in flight (`creating`), and once a draft exists (or a create committed) every write carries the server's org and the sheet snaps back to it (`lockedOrgPersonaId`).
- **W-5** "Trying again shortly" is shown only when a timed retry is armed; otherwise "Your text is kept. Choose Retry." The conflict announcement has three cases (copy not loaded / locked / normal) and never names a hidden button.
- **W-6** Stay returns focus to the element that had it (else the headline).
- **W-7** Tests: first save with a held image reaches `/press/compose/{id}` unguarded; a real upload makes the held-image count real; the mock's org-change 400 is checked on the wire; Retry-After is capped at 30 s; unmount timer cleanup; the two identity tests.
- **S-1** A blur or unmount no longer re-sends a refused body; only an explicit Retry does. **S-2** Clearing a failed first save to blank returns to `idle`, not unsaved. **S-3** `reloadConflict` announces success and failure. **S-5** The cut comment in `press.static.test.ts` is whole.
- **Story 04 contract: a committed-but-unreadable create.** A 500 on POST with an `id` extension (or a `Location` header) means the draft EXISTS: the composer adopts the id (`ReleaseCommittedError`), navigates as a first save does, and continues with PUT; it never POSTs again. It re-reads the copy and uses its version; if the re-read fails it stops in `reload` and never guesses a version (see Re-review 2 fold). A 500 with no id may be retried as before. The documented contract text on `ReleaseWriteRequest` is copied from `fcc8c149` (comment only; no other 04 file touched).

## Re-review 2 fold (12/18)

Folded from the re-review of `7b86b76c..7f8e1f31` and two browser findings.

- **W-1** `isPageIdentityCurrent()` now lives in `core/auth/tokenStore` (tested). Autosave, the image upload and the PDF attach all check it before sending; on a mismatch nothing is sent and the same "signed in as someone else in another tab, reload" sentence shows (`identityNote.ts`).
- **W-2** A 500 on create is read strictly (`readCreateFailure`): the body `id` must be a Guid; the `Location` must match `/press/releases/{guid}` exactly (no decoding). An `id` or `Location` that is present but unusable means "committed state unknown": the composer never re-POSTs on its own and shows "The draft may have been saved. Reload to check before you keep editing." A 500 that names neither wrote nothing and is retried as before.
- **W-3** After adopting a committed create the composer re-reads the draft. If the re-read fails it does NOT guess a version (a create with a PDF is already past 1): it stops with "Your draft was saved, but it could not be loaded. Reload to keep editing." (the address already follows the id, so a reload opens it). If the re-read works it uses the copy's version, and when nothing was typed since the POST it skips the redundant PUT (S-5).
- **W-4** The reload-conflict announcement branches on whether the reloaded copy is editable, like the first one, and never names a hidden Keep mine.
- **B-07-4** A new `reload` autosave state (identity changed, commit unknown or unreadable, organization no longer available - S-7) reads "Not saved" and offers **Reload** (`location.reload()`), never a Retry that cannot succeed.
- **B-07-5** The status label and its button are `nowrap` / `flex-shrink: 0`; the note wraps on its own line below them.
- **S-1** The slow Back test now stubs the other release's read, so it fails on an assertion. **S-2** Tests assert the PUT version and router path after an adoption, a different server org (snap-back) and the "trying again shortly" copy. **S-3** `PressChannel` calls `isAdoptionOfOwnDraft`. **S-6** It normalises trailing slashes.
- **S-4 (story 09 follow-up, not fixed)** After an adoption `PressChannel`'s `focusKey` stays `/press/compose` while the path is `/press/compose/{id}`. Harmless today; story 09 (which links to composer addresses) should key focus on the release, not the path.

## Re-review 3 fold (12/18)

- **W-1** The commit `reload` branches keep what the PIO typed. An UNKNOWN commit keeps the sheet dirty and unsaved, so `beforeunload` and the leave guard both prompt (a reload checks nothing: the address is still `/press/compose` and there is no drafts list until story 09); its note says the draft may have been saved and to copy the text before reloading. A committed-but-unreadable create is clean unless more was typed while it was in flight.
- **W-2** In every `reload` state the sheet is read-only (like a locked release): inputs, the PDF and image attach controls (including the hidden file input) are disabled; text stays selectable and copyable.
- **W-3** `AutosaveStatus` renders ONE button whose label ("Retry" / "Reload page") and action follow the state, so focus survives Retry becoming Reload page.
- **S-1** `keepMine` / `takeTheirs` return early unless the state is `conflict`. **S-2** The button reads "Reload page". **S-3** The Location pattern is anchored on the path (optional origin, optional `/api`, exactly `/press/releases/{guid}`). **S-4** The `AutosaveStatus` header lists `rejected` and `reload`.
- **S-6** Tests: Retry-After timer silent after `reload`; unmount flush sends nothing in `reload`; `beforeunload` in the commit `reload` states; the image and PDF identity tests spy on the upload and assert nothing was sent; tokenStore staff (sessionStorage) and mid-sign-in cases.
