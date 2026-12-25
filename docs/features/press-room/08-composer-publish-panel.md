# Story: Composer — timing, cross-post and the single confirm gate

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-003, PRS-013, PRS-020 (gate wording)  ·  **Design decisions:** D4-002, D4-003, D4-004  ·  **Issue:** #744
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 5  ·  **Effort:** M

## Context
The decision half of the composer: release now or embargo, whether and how to socialize, and the one confirmation. Deciding *whether and how* to socialize is the evaluated PIO craft (PRS-013),
and the embargo state must be unmistakable by redundancy (D4-003). Fills the `publishPanel` slot of story 07.

## Acceptance Criteria
- [x] **Now or schedule.** Given a valid sheet, then the panel offers "Release now" and "Embargo until…" (a scenario-time picker, default = current scenario time + 15 min, ≥ now); times are shown and entered in scenario time and the exercise time zone (COR-053); never wall clock.
- [x] **Sheet line flips (D4-003).** Given an embargo time is set, then the sheet's "FOR IMMEDIATE RELEASE" line becomes "EMBARGOED — HOLD UNTIL {scenario time}"; clearing the time flips it back.
- [x] **Redundant scheduled state (D4-003).** Given a scheduled release, then an amber "SCHEDULED — releases in 19m" chip (⏱ icon + text + color, never color-only, countdown from the server scenario clock) shows on the composer, and the same story-07 chip is what story 09 uses on the author's wire row and permalink; the countdown stops when the clock is frozen and jumps correctly with COR-051.
- [x] **Cross-post is explicit (D4-004).** Given the panel, then a checkbox "Also post from @{org handle}" is **unchecked by default**, names the org handle, and when checked renders a live link-card preview (from `crosspost-preview`) with editable post text (≤ 280 code points, headline by default); changing the org (Releasing as) swaps the handle and card.
- [x] **Exactly one confirmation gate (D4-002).** Given publish or embargo, then **one** confirm sheet restates org, headline, timing ("now" or the embargo time) and cross-post (handle + text or "No social post"); confirming sends `confirmed: true`; there is no second dialog; Escape/cancel returns to the sheet with nothing sent. *(While approval is required the sheet restates both, says they are kept and applied if approved, and that a later change needs a new approval; the pending panel says what was requested. Story 10, since story 06 keeps them.)*
- [x] **Cancel embargo confirms (D4-002).** Given a scheduled release, when "Cancel embargo" is used, then one confirm names that approvers will be notified (when the gate is on) and that a wire audit trace is left; on confirm it returns to draft.
- [x] **Approval-aware.** Given the org requires approval, then the primary action reads "Submit for approval", the confirm sheet says it is not yet public, and after confirm the composer shows "Pending approval" (state from the author API).
- [x] **Result and errors.** Given a publish, then the result shows the permalink and, if cross-post was requested, its outcome (posted/skipped/failed) without blocking; 409/validation errors keep the sheet intact with a readable message.
- [x] **Accessibility (NFR-001, #680).** Confirm sheet is a focus-trapped, labelled dialog returning focus; chip and states announced via `LiveRegionAnnouncer` (polite); keyboard-operable picker; severity-style states carry icon + text. *(Deviation: announced by the composer's own polite region, not `LiveRegionAnnouncer`, which only speaks arrival counts.)*
- [x] **Mobile-first, two worlds.** Panel works in the sticky bottom bar at 360px (confirm as a bottom sheet); wire-room skin only; no COBRA/default MUI look. *(360px: pinned from the stylesheet; manual browser check pending.)*

## Out of Scope
The approval review UI (10); revise after publish (11); retract; media-persona embargo behavior; scheduling UI for staff (F17); notification of approvers beyond the wire.

## Technical Notes
Files: `features/press/composer/publish/**`; exports `PublishPanel`; imports `ScheduledChip` from story 07. Uses `useScenarioTime`/`formatScenarioTime`, `LiveRegionAnnouncer`, the scenario clock hook for the countdown. Mock-first against PC-3.

## Dependencies
Story 07 (slot); 05 (mock until live); foundation F05 semantics. Can run with 09, 10, 11, 12, 13, 14.

## Tests
RTL for each state; countdown with a faked scenario clock (frozen, jump); confirm-sheet content test; cross-post default-off test; axe.

## Implementation notes (build, 12/22)

**Where it lives.** `features/press/composer/publish/**`: `PublishPanel`, `ConfirmReleaseSheet` (also the cancel-embargo
confirm), `CrossPostSection`, `publishApi.ts` (story 05's DTOs, mirrored from `ReleasePublishDtos.cs` at `b6e7f14d`),
`zonedScenarioTime.ts`, `publishText.ts`. The mock is `features/press/mocks/publishMock.ts`, behind the same adapter.

**Additive changes to story 07.** `ComposerSlotContext` gains `announce`, `setEmbargoTime` and `reportConflict`;
`ReleaseSheet` gains `embargoTime` (the release line); `useReleaseAutosave` gains `reportConflict`; `ComposeContainer`
fills `publishPanel` by default. The composer's `announce` no longer keeps a ref (the refs lint rule, since the slot context
now carries it); it behaves the same.

**Behaviour worth knowing.**
- `flush()` runs before the sheet opens and again before the verb. A failed flush, a locked release, a changed version or a
  changed page identity sends nothing. The sheet restates the saved copy and its version goes on the request.
- A 409 whose release moved opens story 07's conflict prompt; the server copy is never adopted silently.
- A network error or 500 (other than 503) re-reads the release to learn whether the verb landed. Nothing is re-sent
  automatically. A 429 holds the button for `Retry-After`.
- The cross-post preview is debounced (800 ms after a save), shares `press-write` with autosave, and never blocks release.
- A 202 shows "Pending approval", even if the answered release still reads `draft`.
- The confirm sheet sits between the EXERCISE banners and below an active alert (`SHELL_Z.alertBar - 1`).

**Deviations.**
- **Announcements** use the composer's polite region, not `LiveRegionAnnouncer`, which only speaks arrival counts (the
  same finding as story 07, S-6).
- **Phone bar.** Below 960px the options sit behind an "Options: {timing} and {social post}" disclosure, closed by
  default, so the sticky bar leaves room to write. The primary action stays visible.
- **Images with no description** do not block release (story 07: alt never blocks). The panel and the confirm sheet say
  they will not be released.
- An org with no paired handle gets a disabled cross-post checkbox with the reason. The live server always sets one.

## Open items
- **Approval hold (resolved).** Story 06 persists the timing and the cross-post and applies them on approval; story 10
  changed the copy. While pending, the panel states the requested social post and its text from the approval record,
  so it survives a reload.
- **The cross-post choice is not kept on the draft.** `ReleaseWriteRequest` has no field for it, so the checkbox starts
  unchecked and the post text is lost on reload.
- Story 06 also has to set `ReleaseOrgDto.approvalRequired` (hard-coded false) and the `pending_approval` state.
- When the countdown reaches zero the chip reads "releases now"; the composer does not re-read the release.
- The cross-post outcome is not stored, so reopening a published release does not show it.
- "View the release" points at story 09's route; on this branch alone it is not found.
- Not looked at in a browser or with a screen reader: the 360px bar (with the on-screen keyboard), the bottom sheet, the
  native date-time picker. Layout is pinned from stylesheet text; axe runs in jsdom only.

## Merge order

This panel calls story 05's routes, so story 08 merges after 05, and 05 merges after #817 (the scheduled-publish runner).
That order settles participant scheduling: an embargo can only be set once something will lift it. `offeredFeatures.ts`
is not changed.

## Gate 1 fold (12/22)

- The approval confirm sheet no longer lists timing or the social post (reversed by story 10, see Open items). A held
  release resets the timing choice.
- After "Cancel embargo" focus lands on the draft's primary action.
- The handle shown and restated is the preview's once it has loaded; a preview with no handle warns that the post will be
  skipped. The preview has its own query-key root.
- A repeated (DST) hour takes the earliest pass not already gone when the value was entered.
- Story 05's known 400 messages are said in the wire's words. The mock refuses cross-post text over 280 code points and can
  answer 429 (`setPublishMockRateLimit`).

## Cold review fold (12/22)

- **Nothing is released while a file is uploading.** `useUploadGate` collects a busy flag from both attach areas;
  `ComposerSlotContext` exposes `uploading` / `isUploading()`. Publish and Schedule are disabled with the reason, and
  `confirm` re-checks just before the request. An upload that settles after the sheet locked changes nothing.
- The default social post text is built from the saved headline.
- No answer, a timeout or a 502/504 never reads "nothing was sent"; a release found out after a lost answer shows
  "Social post: not confirmed. Check Social." when a post was asked for.
- A problem message clears on the next edit or state change. The primary button reads "Saving..." while the sheet saves.
- A conflict opened by a refused publish counts as unsaved when there are unsent edits OR the sheet differs from their
  copy (their write replaced text that was saved). Only a sheet that IS their copy asks nothing on the way out.

## Second review fold (12/22)

- A late upload is dropped by a synchronous lock check (`isOpenForEdit`), not only the rendered `disabled`.
- A schedule found landed after a lost answer says the post goes out when the embargo lifts, not "Check Social".
- "May or may not have gone out" (after Publish, Schedule or Cancel embargo) stays through edits, background saves,
  a cancelled confirm sheet and a retry refused before it ran (paused, rate limited, 400, 403, a 500 that changed
  nothing), alongside that refusal, which then says "This try was not sent" and that the earlier one may still have gone
  out, never "Nothing was sent". It clears when an answer settles the lost request (success, or a 409 that opens the
  conflict prompt) or the release changes state or locks.
- A request counts as having landed only if the server's copy is exactly one version on, in the expected state. A hold
  is not a write: a held release is at the same version that was sent.
- A landed request is adopted without its answer only if the server's copy matches the sheet; otherwise the conflict
  prompt opens. This is safe but can be a false conflict: when the sheet holds images with no description (never
  saved) or the server's sanitizer rewrote the HTML, a lost request (a Cancel embargo, say) that did land still shows
  "changed elsewhere". The PIO should read their version before choosing.
- There is no separate read before trying again; the existing version checks cover it:
  - with an edit to save, the save is refused (409) and the conflict prompt shows the server's copy;
  - with nothing to save, the request is refused (409). If it repeats the lost one and that had landed, the panel shows
    that outcome; the retry never ran, so if the lost one asked for no social post it says none was made.
- Leaving the embargo by any route (cancel, or a conflict resolved onto the draft) sets the timing back to "now".
- When the release is later found to have gone out or been scheduled (for example "Load their version"), a
  requested social post shows as not confirmed. The announced embargo time is the server's.
- A conflict uses the sheet as it is when the refusal arrives, not as it was when the request was made.
- Images are compared as a set (the server reorders them). Alt text counts only when the sheet's is non-blank and
  differs after tags are stripped and both are trimmed, which approximates the server's sanitizer.
