# Story: Console `release` kind editor — publish as any org

**Feature:** Press Room  ·  **Epic:** E5 (with E7)  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-020, PRS-002 (PDF attachment, download-only), PRS-013 (via F17 publish options)  ·  **Design decisions:** D4-002, C-1 (this editor is **not** the approval surface)  ·  **Issue:** #749
**Stack:** frontend  ·  **World:** staff (COBRA)  ·  **Wave:** 5  ·  **Effort:** M

## Context
Controllers publish releases as any simulated organization persona — a utility's tone-deaf statement, a neighboring county's conflicting guidance. The foundation's authoring shell (F17) supplies the list,
status, schedule, publish, retract, preview and "attach to inject"; E5 supplies only the `release` editor through `registerContentKindEditor('release', …)`. This is the **staff** counterpart of the participant composer, not a copy of it.

## Acceptance Criteria
- [x] **Registered editor.** Given the F17 shell, when a `release` item is created or edited, then `ReleaseEditor` renders in the editor slot; a missing registration would show F17's "No editor for this kind" row (verified by an unregistered-kind test).
- [x] **Publish as any org (PRS-020).** Given the editor, then a COBRA select lists **every** org persona in the exercise (not only granted ones), setting `orgPersonaId` and the outlet; the item is created with `origin: controller` (or `inject` when attached) and the controller as acting human.
- [x] **Release fields.** Given the editor, then headline, rich body (sanitized server-side), contact block, dateline and a PDF attachment (via story 02's upload, staff rule; shows file name/size and a download link, no inline preview) exist, using `@/theme/styledComponents`; validation messages come from the server descriptor (story 01).
- [ ] **Preview as participant (COR-041).** Given any state, then "Preview" shows the release page exactly as participants see it (story 09's `ReleasePage` in the participant subtree inside the staff frame); staff chrome never restyles it.
- [ ] **Attach to inject.** Given a saved release, then F17's "Add to inject queue" works for `release` (content inject, F16) and the run-sheet row shows org, headline and Preview.
- [ ] **Pending-approval visibility.** Given a participant release pending approval, then the list shows "Pending approval" with text + icon; publishing it from here is allowed (staff authority, Q-E5-6) and warns that it bypasses the org's gate, recording the audit row.
- [x] **Staff only, keyboard-first.** Editor is keyboard-operable with the console's shortcut hints, FontAwesome icons, read-only roles see no mutating controls; axe clean (NFR-001).
- [x] **Two worlds.** No participant skin or composer components leak into the editor chrome; the participant sheet (07) is not imported.

## Out of Scope
The participant composer; approval review (10 — controllers approve through the participant view, C-1); outlet admin; retract/restore (F17); bulk publish.

## Technical Notes
Files: `features/controller/content/editors/release/**`. Registration call is orchestrator-wired into the staff registry. Runs on F17 mocks until F07 is live.

## Dependencies
Stories 01, 02; foundation F07, F17 (and F16 for the attach control). Can run with 08, 09, 10, 11, 12, 14.

## Tests
RTL for the editor within a stub shell; org-list test (all personas); unregistered-kind test; two-worlds lint.
Built: `ReleaseEditor.test.tsx`, `ReleaseEditor.newsroom.test.tsx` (org switch on a saved draft, org without a newsroom, reopened mismatch, revise lock, create a newsroom, read-only draft, save-shortcut hint, no client origin), `ContentEditorView.ownsOutlet.test.tsx` (shell seam). The run-sheet row (outlet = the org's newsroom, headline, Preview) is evidenced by F17's `ContentInjectLine.test.tsx` (kind-agnostic).

## Implementation notes (build, 12/18)
- `features/controller/content/editors/release/**`: `ReleaseEditor` (lazy-loads the form so Tiptap stays out of the main bundle), `ReleaseForm`, `releaseModel` (payload read/write that spreads the existing payload so unowned keys survive), `releaseOutlets` (org -> newsroom, child of The Wire Room), `releaseDocument` (staff PDF upload/fetch, mock behind `USE_MOCK_DATA`), `releaseFormLoader`, `registerReleaseEditor`. The org picker lists every org persona (archived only if already chosen).
- Shared-shell edits, both essential: `registerContentKindEditor` gains `ownsOutlet` (a release's outlet follows its org, so the shell hides its outlet select, starts a new draft with no outlet, and passes `onOutletChange`); `ContentEditorView` honours it. `contentMock.ts` gives four seeded orgs a newsroom outlet. Existing shell tests stay green.
- Registered by one line in `editors.ts` (orchestrator seam, separate commit).
- **Deferred / partial:**
  - Preview as participant (COR-041): the shell's generic participant preview renders a release today; story 09's `ReleasePage` is not built, so the AC stays unticked until it lands (swap the preview after 09).
  - Pending-approval visibility: the staff content DTO exposes no approval state yet; deferred to after story 06, with the bypass warning and audit row.

### Gate-1 fold (12/18)
- **CR-001 fixed.** The server never checks that a release's outlet is its org's newsroom, so the editor does: the org is locked in revise mode (with a line saying it is fixed with the permalink); an org with no newsroom is a disabled "(no newsroom)" option and the outlet is never set to empty on a saved item; a reopened mismatch is re-filed when editable, otherwise an error shows and readiness blocks Publish/Schedule (`releaseOutlets.newsroomFit`; the form publishes the outlet list to `isReadyToPublish` through `setKnownOutlets`, since readiness receives only the draft).
- **W-001: built.** `POST /api/outlets` (controller-only) already exists, so a controller sees "Create a newsroom for {org}" (`releaseNewsroom.ts`): the provisioner's shape (child of The Wire Room, `pairedPersonaId`, Wire Room skin key, handle-based unique slug). **Open item:** the persona avatar is not copied as the logo (the console does not hold it), so a created newsroom has no logo until set in outlet admin.
- **Attach to inject: unticked.** F16's content inject is not built (nothing calls `registerContentInjectAttach` yet), so the control cannot be evidenced here.
- Also: S-001 the save message says "organization" for an outlet-owning kind; S-004 upload errors map from status only (400 is the generic failure).

### Cold review fold (12/18)
- **W-1, W-2:** `commit` now builds the payload from the latest draft and a contact ref, so an edit made during a PDF upload or a newsroom create is kept (the upload and the create both go through `commit`).
- **W-3:** the org select is disabled, with "Loading organizations…", until outlets load.
- **W-4:** readiness is NOT ready ("Loading outlets…") while the outlet list is unknown. The `setKnownOutlets` singleton stays: `isReadyToPublish` receives only the draft, and a query-based read would need a shell signature change.
- **S-2, S-3:** `createNewsroom` returns the server's values (defaults only for omitted fields) and retries the next `-N` slug on a 409, up to 5 attempts.
- **S-4:** an always-present `role="status"` region announces the upload.
- Tests: `ReleaseForm.races.test.tsx` (edits during an upload / create, outlets not loaded, the shell's Publish gate), `releaseApi.test.ts` (live upload and create with `api` mocked). The shell gate test uses an org with no newsroom; the wrong-outlet case is covered at the readiness function and by the re-file test, because an editable wrong-outlet item is re-filed before Publish can be clicked.

### Re-review fold (12/18)
- **Body (browser B13-1):** the release body now uses the server's `rich-tables` allowlist, not the article's. `releaseBodySchema.ts` is the schema (h2-h4, plain blockquote, links, tables; no cite, pull quote, figure or post embed). The article `BodyEditor` takes an optional `profile` (schema, toolbar ids, toolbar label); with none it is the article editor as before (article tests unchanged). The toolbar has H4, Quote and Insert table, plus row/column/table edits while the cursor is in a table. Added `@tiptap/extension-table` ^3.35.2 to `package.json` and `package-lock.json` (entry copied from the installed copy's lock data; no `npm install` was run). Known gaps: Tiptap tables cannot hold `caption`, `thead`/`tfoot` or `th[scope]` (a caption becomes a data row, header/footer grouping becomes plain rows; the server accepts both). The release schema renders a bare `table > tbody` and drops column widths and cell alignment (Tiptap's `align`, written as a `style`), so no `colgroup`, `style`, `colwidth` or `align` is emitted.
- **W-1:** after an upload or a newsroom create, the form writes only if it is still mounted and editable (`mountedRef`, `editableRef`). **W-2:** on a 409 the create re-reads the staff outlet list and returns an existing press child of The Wire Room for the org instead of creating another; an org whose newsroom is switched off is shown as "(newsroom disabled)" and is not offered a second one. **W-3:** the current org is in the create list; the alert and the readiness message name the same control. **S-1:** a visible status says when a mismatched item is re-filed on open. **S-2:** the tie-break uses SQL Server's Guid order (last two groups first, then groups 3, 2, 1 each with its byte pairs reversed because they are stored little-endian; verified on LocalDB by the reviewer), matching `ReleaseKindDescriptor`'s `OrderBy(SortOrder).ThenBy(Id)`; story 15 should still assert agreement on a real database. **S-3:** an outlets load error shows Retry. **S-4:** `staff` is a reserved slug; 401/403 get a role message and other failures a generic one.
- **Open items:** (S-7) a server-side lock of the org on revise (`ReleaseKindDescriptor` / `ContentPublishService` should refuse an org change on a published release); the created newsroom has no logo.

### Re-review 2 fold (12/18)
- GUID tie-break fixed for little-endian groups 1-3 (plain `<` compare, full Guid shape only). The body schema emits only rich-tables markup (tested on a Word-style paste). The toolbar's tab stop is clamped, and table deletes return focus to the editor. A upload or newsroom create that ends while the form is locked shows a message instead of vanishing. An existing newsroom on a 409 prefers an enabled one; a switched-off one is reported; a failed re-read stops rather than retrying a slug. The client requires the Wire Room's `parentOutletId === null` (the server checks channel and slug only).

### Re-review 3 fold (12/18)
- Cell `align` is neutralised with `colwidth` (tested with `text-align` and `align` in the Word paste). Only Delete table moves focus to the editor; the toolbar's tab stop is a tool id that falls back to the first shown tool. Publish and Schedule are refused ("still running") while a PDF upload or newsroom create is in flight (`setReleaseBusy`, read by `isReadyToPublish`). A 409 that finds a switched-off newsroom refreshes the outlet list.
