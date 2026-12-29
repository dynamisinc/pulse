# Story: Press conformance and the compose-to-publish bench

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Progress
**Requirements:** XC-001, XC-002, XC-004, NFR-001 (+ PDF-12 #680), NFR-004, NFR-008, D4-001 (<60s bench)  ·  **Design decisions:** D4-001, D4-002, D4-003  ·  **Issue:** #751
**Stack:** testing  ·  **World:** both  ·  **Wave:** 6  ·  **Effort:** M

## Context
E5 is the one channel where participants write content other participants read, so isolation, injection and leak testing matter more than for any read-only channel. This story plugs E5 into the foundation's
`channelConformance()` kit (F20) and adds the E5-specific checks.

## Acceptance Criteria
- [ ] **Standing isolation suite (XC-001/002).** Given every E5 route (`/api/press/*`, press reads), then the suite proves a second-exercise session gets 404 for ids and listings, no `exerciseId` is accepted in any URL/body, and disabled-press returns the same 404 as unknown.
- [ ] **Authorization matrix.** Given roles (citizen, media, PIO with/without org grant, approver, controller, evaluator), then each route allows only the intended callers; no participant can retract, `correct`, `silent_rewrite`, read another org's drafts, or reach the staff routes.
- [ ] **Leak test (XC-002).** Given serialized participant and author JSON for every state, then none contains `origin`, `actingHumanId`, `injectId`, `featuredRank`, `background`, wall-clock fields, `crossPost`/`approval` internals (beyond the author's return note), or absolute URLs.
- [~] **Hostile attachments and paste (NFR-004).** Given the story-02 corpus and a paste corpus (Word HTML with scripts, handlers, `javascript:`, data URIs, CSS expressions), then hostile uploads are rejected, bodies are sanitized, and in a browser test a stored payload never executes in another session and an attachment link always downloads (`Content-Disposition: attachment`) and never renders or navigates the page. _(PARTLY: client-side paste corpus only; uploads, server sanitizing, the second-session browser proof and `Content-Disposition` are open)_
- [~] **Accessibility sweep (NFR-001, PDF-12 #680).** Given composer (all states: empty, attachment added, embargoed, pending, returned), wire, newsroom, release page, tombstone, approval inbox/review, then axe finds no serious violations; keyboard-only walkthrough of type/paste → headline → embargo → confirm passes; live-region announcements asserted; severity/state chips are icon + text. _(PARTLY: composer 07/08/11, wire, newsroom, release page, tombstone, embargoed preview, approval list and review (10), previous versions (11); contrast is open (axe color-contrast off in jsdom; needs a browser run))_
- [~] **Mobile and two worlds.** Given 360px viewports, then composer and release page have no horizontal scroll; a lint/import test proves `features/press/**` imports no COBRA theme/styledComponents and no `@mui/icons-material`; the console editors import no participant skin. _(PARTLY: two-worlds gate done; 360px is asserted from the CSS only, the real 360px check is a browser check)_
- [~] **Scenario time (COR-053).** Given an exercise whose scenario time differs from wall clock, then every timestamp in composer, wire, release page and approval UI shows scenario time; a tripwire scans `features/press/**` for `Date.now`/`toLocale*`. _(PARTLY: the frontend surfaces of 07 to 11 are swept; the AC also covers what a real exercise serves, which needs the backend and e2e suites)_
- [ ] **Compose-to-publish bench (D4-001, rewritten for rich text first).** Given a scripted PIO (Playwright) with a prepared headline and a pasted Word body (and, in a second run, a clean PDF attachment), then paste body → type headline → release now → confirm → visible on the wire completes in **< 60s** wall time on the CI profile, recorded as a trend, not a flaky hard fail (hard fail at 3×).
- [ ] **Embargo and approval e2e.** Given a scheduled release, then it is invisible to a citizen session, visible to the author org with the SCHEDULED chip, and appears at the scenario time including after a forward clock jump (F05 rule); with the gate on, submit → return with note → resubmit → approve → publish passes end to end and emits the expected PC-5 events.
- [ ] **Portal-row invariants (R-P1).** Given releases in every state, then the press list endpoint and `/api/channels/press/content` never include a scheduled/embargoed or draft release, every published summary has a non-empty `dek` and `outlet.name` equal to the publishing org, and a headline-only release's dek is the `News release from {org}` fallback.
- [ ] **Telemetry completeness.** The story-12 completeness test runs in CI against the e2e flow.
- [ ] **Watermark (NFR-008).** The release page shows the watermark slot when required and never has chrome and watermark both off.

## Out of Scope
Load/burst testing of the wire (the foundation's NFR-002 coverage); weather/news pages; visual regression baselines beyond the sweep.

## Technical Notes
Files: `Pulse.WebApi.Tests/Press/**`, `features/press/testing/**`, `e2e/press/**`. Uses F20 helpers (`channelConformance()`), corpora from stories 02/04. Bench threshold documented in the test, not a magic number.

## Dependencies
All in-scope E5 stories (01–02, 04–14; 03 is Deferred) and foundation F20. Last in the DAG.

## Tests
This story is the tests.

## Implementation Notes

### Frontend safety suites, first round (#751)
Vitest only, no production code changed. Covers the surfaces on `main`: composer (07/08), wire,
newsroom and release page (09), the approval gate (10), revise and previous versions (11), console
release editor (13) and, for the import gate only, console approval settings (14). Story 10 added
no staff screen. The story stays In Progress: the backend suites and the Playwright bench and e2e
are not built.

**What the sweep covers.** Each entry of `COMPOSER_SURFACES` and `READ_SURFACES` gets axe,
scenario time, no MUI element, FontAwesome icons only, and its exact polite regions (one; the
composer sheet's `composer-live` and `autosave-live`). The two lists are the record of what is
swept, and include these state pages:
- wire, newsroom and release page: loading and failed (the outlets read); the release page's own
  read, loading and failed; withdrawn;
- wire and newsroom list: loading, failed and empty;
- the embargoed preview: loading and failed;
- approvals list: loading, failed, empty; review: loading, failed, nothing waiting;
- composer: loading, failed, read-only and not-found for the sheet, a draft and revise (as each
  applies), and opened after EndEx.

**Not swept** (no axe, icon or timestamp check): the channel's not-found page (unknown address or
newsroom), a failed "Older releases", the embargoed preview's states once its embargo lifts
(re-reading the public page, that read failing, then not found), previous versions' loading lines
("Opening earlier versions", "Opening that version"), the held-arrivals "Show N new releases" pill,
the "Loading older releases" button while a page is in flight, and in-sheet conditions such as a
save conflict, a failed save, a refused link address or an upload in progress. Their own stories
test them, except the "Loading older releases" label, which no test asserts;
`pressRegions.test.tsx` counts the regions of several.

Entries mount the press channel without the participant shell, so the shell's own regions (alert
bar, compliance chrome, connection notice) are not counted here. The channel's code now loads on
demand: its loading and "This page didn't load" screens belong to `channels/routing`, are shared
by every channel and are not swept. Nor are the press pages inside the staff "Preview as
participant": the import gate exempts only its participant half (`staffShell/previewChannels.ts`
and `PreviewChannelHost.tsx`). The exempted files, with `previewRouter.tsx` and `previewContext.ts`,
are held to the participant import rules and may import only their preview neighbours from
`staffShell`.

**Where.** `src/frontend/src/features/press/testing/conformance/`

| File | Holds |
|------|-------|
| `twoWorlds.conformance.test.ts` | import gate, both directions (no MUI in press but the outer theme reset) |
| `staticSafety.conformance.test.ts` | wall-clock tripwire (allow-list with reasons, empty today), raw-HTML sinks, phone-width CSS |
| `composer.conformance.test.tsx` | axe, timestamps, chips, live regions, keyboard-only walkthrough |
| `readPages.conformance.test.tsx` | axe, timestamps, chips, live regions for the read pages |
| `hostilePaste.conformance.test.tsx` | paste corpus through the real editor; stored hostile body on read surfaces |

**For F20 (channels-foundation 20, not built).** `sourceRules.ts`, `cssRules.ts`, `a11y.ts`,
`timestamps.ts` and `hostilePaste.ts` are press-agnostic helpers meant to be lifted into
`features/channels/testing/`. F20 should reuse them rather than write a second set.

**Adding a surface.** One entry each:
- composer or revise state: `COMPOSER_SURFACES`;
- page or panel: `READ_SURFACES`;
- staff screen: `STAFF_PRESS_SURFACES`;
- a new stylesheet is scanned automatically; add its layout selectors to `LAYOUT_WRAPPING` if it
  lays out a page; a new renderer of a release body joins the `SanitizedBody` list.

A staff surface gets the import gate only; its axe and scenario-time checks are its own story's.
The approver is the press mock's default viewer (`setApprovalMockViewer` changes it).

**Limits.** jsdom does no layout, paint or script execution: contrast is off in axe, 360px is a CSS
tripwire, and "nothing executes" is proven structurally. What the text rules do not see:
- wall clock: `timeZone: undefined`, an aliased constructor (`const F = Intl.DateTimeFormat`);
- a detached formatter method (`const f = fmt.format; f()`) passes `format-now`;
- timestamps: non-English shapes, a bare year or weekday, a lower-case month, "now", "today",
  "tonight" and "this week" / "this <unit>" (`RelativeTimeFormat`, `numeric: 'auto'`), a time split
  across elements;
- HTML sinks: a computed property name (`el[key] = html`);
- phone width: inline `style` / `sx` widths, padding or margin added to a width, `calc()`,
  `min()` / `clamp()`, CSS variables and the cascade.
The runner zone is pinned to `Asia/Kolkata` per test file (`runnerZone.ts`), not globally.
