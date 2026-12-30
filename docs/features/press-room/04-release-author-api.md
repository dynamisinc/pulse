# Story: Release author API — orgs, drafts, autosave, edit timeline

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRS-001, PRS-004, COR-018 (per-human attribution)  ·  **Design decisions:** D4-005, D4-006  ·  **Issue:** #740
**Stack:** backend  ·  **World:** participant write path  ·  **Wave:** 3  ·  **Effort:** L

## Context
The foundation's write API (F07) is staff-only. E5 is participant-authored, so this story adds the participant's half: who I can release as, create/autosave a draft, keep the full edit timeline,
and list my org's releases. It calls `IContentPublishService` (`CreateDraftAsync`/`UpdateDraftAsync`) and never writes `ContentItem` rows. The funnel accepts participant-origin callers (foundation F04, press FU-2 resolved); authorization stays in this story's endpoints.

## Acceptance Criteria
- [x] **Orgs I can release as (PRS-001).** Given a signed-in participant with the `pio` role, when `GET /api/press/orgs` is called, then it returns the orgs from `IReleaseOrgResolver` (letterhead, default contact, paired handle, `approvalRequired`); a participant without the role or grant gets 403 and sees none; the resolver is the only place this is decided.
- [x] **Draft create.** Given an allowed org, when `POST /api/press/releases` is called, then a `release` draft is created through the funnel with `origin: participant`, `ActingHumanId` = the human, org outlet = the org's child newsroom, the contact block prefilled from the letterhead defaults, and one `press_draft_created` event; a persona the human may not release as is rejected like an unknown id.
- [x] **Autosave and edit timeline (PRS-004).** Given a draft, when `PUT /api/press/releases/{id}` is called with the current `version`, then the change is saved with an `edit` revision (snapshot, scenario + wall time, acting human) and a blank `Dek` is (re)derived with `ReleaseDek.Derive` (story 01, R-P1) so every release has a non-empty dek; a stale version is 409 with the current state; repeated saves within the debounce window coalesce into one revision per ≥ N seconds so the timeline stays readable.
- [x] **Per-human attribution.** Given two humans operating one org, when each edits, then each `edit` revision and event records the individual human (shared handle, per-human evidence); the author DTO exposes only `lastEditedBy.displayName` to same-org members.
- [x] **Org-mate visibility and no leaks (XC-002).** Given a release, then every human who may release as its org can list/read/edit it, no one else can (404, not 403), and `ReleaseAuthorDto` never contains `origin`, `injectId`, `featuredRank`, `background`, wall clock, `actingHumanId`, or another org's data — pinned by a serialized-JSON leak test.
- [x] **Sanitization (NFR-004) — the body is the rich-text-first primary input.** Given the composer's rich-text body and pasted Word HTML (styles, `mso-` classes, scripts, event handlers, `javascript:` links, data URIs), when saved, then `BodyHtml` is sanitized by the kind's policy once at write; headings/lists/tables/bold/italic and safe links survive; a stored script never executes in another session.
- [x] **Document attach.** Given `POST /api/press/documents`, then `IDocumentUploadAuthorizer` allows only a human who may release as an org, the file goes through story 02 (download-only attachment), the response returns `{ mediaId, fileName, sizeBytes }` (no page count or headline suggestion in December), and the first attach is recorded as an explicit `edit` revision (the "attach" timestamp for the evaluator read model).
- [x] **Delete own draft only.** Given a draft, when `DELETE` is called by an org member, then it is soft-deleted (XC-010, revisions retained); a scheduled, pending, returned or published release cannot be deleted by a participant (409/403).
- [x] **No retract route (Q6).** There is no participant endpoint that retracts a published release; a request to the staff retract route with a participant session is 403.
- [x] **Isolation and gating (XC-001/002).** Routes sit behind `RequireChannelEnabled('press')`; exercise scope comes only from the session; a release/persona/media id from another exercise is 404; the standing isolation suite includes every new route.

## Out of Scope
Publish/schedule/revise/cross-post (05), approval (06), UI (07), telemetry projection (12), the multi-org grant model itself (`identity-auth-roles/09`).

## Technical Notes
Files: `Features/Press/Authoring/**`. `ReleaseOrgResolver` today = the human's bound persona (`Account.PersonaId`) when role = `pio`; swappable later. Rate-limit mutating routes. Reuse F04's `rich-tables` sanitizer profile (FU-5 resolved), F04 revision writer, `ReleaseDek.Derive` from story 01. Wiring test on the real `Program`.

## Dependencies
Story 01, 02; foundation F04. Can run with F05, F06, F07, F11, F12.

## Tests
Service + endpoint tests (authz matrix, version conflicts, coalescing), leak test, sanitizer corpus, isolation additions, wiring test.

In-memory (`PressHarness` over the real funnel and the real `AddPress()`), under `src/Pulse.WebApi.Tests/Features/Press/Authoring/`:

- `ReleaseOrgResolverTests.AGrantedHuman_ListsTheOrg_ProvisioningItsNewsroomUnderTheWireRoom` (AC-1)
- `ReleaseOrgResolverTests.NoGrant_ForADisabledAccount_ADeletedEnrollment_ANonPioRole_OrAnUnknownHuman` (AC-1)
- `ReleaseOrgResolverTests.AnAccountWithNoActingHumanId_IsGrantedByItsAccountId` (AC-1, COR-018)
- `ReleaseOrgResolverTests.AGrantInAnotherExercise_GrantsNothingHere_AndAnUnsetScopeSeesNothing` (AC-10)
- `ReleaseOrgResolverTests.ADisabledNewsroom_DropsTheOrgFromTheList_ButKeepsTheGrant` (AC-1, AC-5)
- `ReleaseOrgResolverTests.TheOrgsRoute_ProjectsHandlesAndTheLetterhead_WithApprovalOff` (AC-1)
- `ReleaseOrgResolverTests.TheDocumentGate_AdmitsOnlyAHumanWhoMayReleaseAsAnOrg_InTheResolvedExercise` (AC-7)
- `ReleaseOrgResolverTests.TheDocumentGate_IsClosedWhenPressIsOff_AndProvisionsNothing` (AC-7, AC-10; Gate 1 W-4)
- `ReleaseOrgResolverTests.APausedWorld_ProvisionsNothing_SoTheOrgIsOfferedOnlyOnceItResumes` (Gate 1 S-2)
- `ReleaseAuthorServiceTests.Create_FilesUnderTheOrgNewsroom_AsTheParticipant_AndEmitsOneDraftEvent` (AC-2)
- `ReleaseAuthorServiceTests.Create_PrefillsTheContactFromTheLetterhead_OnlyWhenNoneIsSent` (AC-2)
- `ReleaseAuthorServiceTests.Create_RefusesNoGrant403_UnknownOrOtherOrg404_AndAMissingOrg400` (AC-1, AC-2)
- `ReleaseAuthorServiceTests.Create_WithADocument_TheAttachIsItsOwnEditRevision_AndTheInputPathIsBoth` (AC-7)
- `ReleaseAuthorServiceTests.Create_WithAnotherHumansDocument_IsTheOne404` (AC-7, AC-10)
- `ReleaseAuthorServiceTests.Images_ANewImageNeedsAlt_MustBeTheCallersOwn_AndImageMediaIdsIsForAttachedIdsOnly` (decision 3, AC-5)
- `ReleaseAuthorServiceTests.Update_AStaleVersion_Is409_CarryingTheReleaseAsItIsNow` (AC-3)
- `ReleaseAuthorServiceTests.Update_CoalescesOneHumansEditsWithinTheWindow_ButEachOrgMateGetsTheirOwnRevision` (AC-3, AC-4)
- `ReleaseAuthorServiceTests.Update_AnUnchangedSave_WritesNothing` (AC-3)
- `ReleaseAuthorServiceTests.Update_TheFirstDocumentAttach_IsAlwaysItsOwnRevision_EvenInsideTheWindow` (AC-7)
- `ReleaseAuthorServiceTests.Update_TheDekFollowsTheContent_UnlessAConsoleDekIsStored` (AC-3, R-P1)
- `ReleaseAuthorServiceTests.Update_ServerOwnedFields_AreCarriedForward_AndTheOrgNeverMoves` (AC-2, AC-5)
- `ReleaseAuthorServiceTests.Visibility_OrgMatesReadAndEdit_AnyoneElseGetsTheOne404` (AC-5)
- `ReleaseAuthorServiceTests.Visibility_FromAnotherExercise_TheReleaseDoesNotExist` (AC-10)
- `ReleaseAuthorServiceTests.Visibility_AnUnresolvedScope_FailsClosed` (AC-10)
- `ReleaseAuthorServiceTests.AStaffOrInjectRelease_FiledAsTheOrg_IsNeverOnTheAuthorRoutes` (AC-5; Gate 1 W-1, Tom's "keep it hidden")
- `ReleaseAuthorServiceTests.Update_AScheduledRelease_Is409_CancelTheEmbargoFirst` (AC-3; Gate 1 W-3)
- `ReleaseAuthorServiceTests.List_ShowsTheHumansOrgReleasesOnly_NewestFirst_WithTheStateAndOrgFilters` (AC-5)
- `ReleaseAuthorServiceTests.Delete_SoftDeletesADraft_AndRefusesAnythingElse` (AC-8)
- `ReleaseAuthorServiceTests.StateOf_MapsEveryFoundationStatus` (the one state mapping)
- `ReleaseAuthorServiceTests.TheAuthorDto_OnTheWire_CarriesNoStaffField_InAnyState` (AC-5, the serialized-JSON leak test over
  draft, scheduled, published and retracted, checking keys at every depth; Gate 1 W-5)
- `ReleaseAuthorServiceTests.Create_AWordPaste_IsRenamedThenSanitized` (AC-6, the sanitizer corpus)
- `ReleaseAuthorUnprojectedTests.*` (a committed write that no longer projects is a 500, not a 404; a committed create names its
  id, a rolled-back one does not, an attach conflict inside the create shows no item, and a projection that throws after the
  commit still names the draft; cold review S-3, re-reviews W-1, S-1, S-2)
- `PressEndpointsResultMappingTests.*` (the 500 mapping: no detail, no refusal extensions; the committed create's `id` extension
  and `Location` header; re-review S-3c)
- `ReleaseAuthorServiceTests.List_OverTheCandidateCap_ReturnsExactlyTheNewest100_InOrder_AndTheStateFilterApplies` (re-review S-3b)
- `SoftDeleteOptionsTests.ARealRace_TheItemChangesAfterTheFunnelLoadedIt_IsAConflict_AndNothingIsDeleted` (re-review S-3a)
- `PressParticipantSessionTests.*` (AC-10: 401/403 gate; AC-6: the Word renamer theory)
- `DraftUpdateOptionsTests.*` and `SoftDeleteOptionsTests.*` in `Features/Channels/Publish/` (the foundation opt-ins; the
  default path is unchanged)

Wiring and sweeps:

- `PressCompositionRootWiringTests.ProgramCs_RegistersTheReleaseKind_AndResolvesTheSeamDefaults` (resolver, service, press document gate)
- `PressCompositionRootWiringTests.ProgramCs_MapsThePressRoutes_Once` (the seven routes; no retract route, AC-9)
- `PressCompositionRootWiringTests.ProgramCs_TheJsonReleaseWrites_CarryTheReleaseBodyLimit` (cold review S-4)
- `PressCompositionRootWiringTests.AddPress_IsIdempotent_AndLetsALaterStoryReplaceTheGate`
- `ExerciseLifecycleGatedRoutesTests` (`/api/press` is lifecycle-gated)
- `RoleMatrixTests` rows for `POST /api/press/releases`, `PUT`/`DELETE /api/press/releases/{id:guid}`, `POST /api/press/documents`; the existing `POST /api/content-items/{id:guid}/retract` row (ControllerOnly) pins the staff retract route refusing a participant (AC-9)
- `ParticipantWriteRouteCoverageTests` (every press write carries `RefuseWhenWritesPaused` under a gated prefix)

Docker only (`[RequiresDockerFact]`, real `Program` + SQL), `PressEndpointsSqlTests`:

- `TheAuthorizationMatrix_401_403_AndTheGrantedAuthor` (AC-1, AC-10)
- `CreateAutosaveDelete_EndToEnd_WithThe409Shape` (AC-2, AC-3, AC-8)
- `AnotherExercisesRelease_IsTheSame404_AsAnUnknownId` (AC-10, the cross-exercise test that fails closed)
- `APressDisabledExercise_IsTheBare404` (AC-10)
- `ACreateWithAnInvalidOrForeignDocument_LeavesNoReleaseAndNoTelemetry` (AC-2, AC-7; cold review W-2a)
- `AStaffSession_OnAPressDisabledExercise_Is403_TheSessionFilterRunsFirst` (AC-10; cold review W-2b)
- `AParticipantSessionOfExerciseA_OnExerciseBsHost_Is403` (AC-10; cold review W-2c)

**Before merge (Gate 1 W-6):** `PressEndpointsSqlTests` and `RoleMatrixTests` (with the four new press rows) are Docker-only.
They did not run in the build worktree and must pass in CI before this story merges.

## Decisions (Tom, 2026-12-18)

1. **Shared publish funnel: all four opt-ins signed off.** `EditCoalescingWindow`, `SkipUnchanged` and `AcceptAttachedMedia`
   on `DraftUpdateOptions`, and `SoftDeleteOptions` (`RequireStatus` / `ExpectedVersion`). Condition: each leaves today's
   behaviour unchanged when unset, pinned by tests:
   - `DraftUpdateOptionsTests.NoOptions_WritesAnEditRevisionOnEveryUpdate_EvenSecondsApart` and
     `DraftUpdateOptionsTests.ADefaultOptionsInstance_BehavesLikeNoOptions` (all three draft opt-ins unset);
   - `DraftUpdateOptionsTests.AcceptAttachedMedia_LetsAnOrgMateKeepAnotherHumansAttachedImage_ButNotAttachANewOne` (its first
     assertion: without the option an org-mate's re-send is refused, as today);
   - `SoftDeleteOptionsTests.NoOptions_SoftDeletesAPublishedItem_AsToday` and `SoftDeleteOptionsTests.NullOptions_BehaveLikeNoOptions`;
   - `ChannelSeamContractTests.PublishService_DeclaresTheFrozenFunnelMembers` (the two added overloads; the originals remain).
2. **Staff-written releases: "Keep it hidden".** PIOs only ever see releases with `Origin == participant`. A staff-, engine-
   or inject-authored release filed as their org stays invisible on the author routes (list, get, put, delete, and everything
   stories 05/06 build on `ResolveReleaseAsync`) until it publishes, when they see it only through the public read paths;
   they can never edit or delete it. It answers the same bare 404 as an unknown id. Pinned by
   `ReleaseAuthorServiceTests.AStaffOrInjectRelease_FiledAsTheOrg_IsNeverOnTheAuthorRoutes`.

## Implementation notes (build, 12/18)

**Routes** (`Features/Press/PressEndpoints.cs`, `MapPress()`): `GET /api/press/orgs`; `GET /api/press/releases?org=&state=`
(a plain array, newest first, at most 100); `POST /api/press/releases` (201); `GET|PUT|DELETE /api/press/releases/{id:guid}`;
`POST /api/press/documents` (201 `{ mediaId, fileName, sizeBytes }`). No retract route. Filters, outermost first: the
participant-session filter (no session or scope 401; staff, read-only, another exercise 403), `RequireChannelEnabled("press")`,
then on writes `DenyReadOnlySessions()`, `RefuseWhenWritesPaused()` and the per-account `press-write` token bucket (30 burst,
1/s). The upload reuses the media upload limit and request-size ceiling. `/api/press` joins the lifecycle-gated prefixes.
404 is bare and identical for unknown, cross-exercise, deleted and other-org ids. A 409 is ProblemDetails with an `errors`
extension and an `item` extension holding the current `ReleaseAuthorDto`.

**The foundation edits (signed off by Tom, see Decisions).** `DraftUpdateOptions` on a new
`IContentPublishService.UpdateDraftAsync(..., options, ...)` overload, and `SoftDeleteOptions` on a new
`SoftDeleteAsync(..., options, ...)` overload. Every property is opt-in; null (and the old overloads) keeps today's
behaviour, pinned by `DraftUpdateOptionsTests` and `SoftDeleteOptionsTests`.
- `EditCoalescingWindow`: an `edit` by the same human within the window saves without a new revision. Press passes
  `ReleaseAuthorService.EditCoalescingWindow` (60 s). Another human's save always writes its own revision.
- `SkipUnchanged`: a save identical to the stored item writes nothing (no version bump, no revision); a stale version is
  still a 409.
- `AcceptAttachedMedia` (**deviation, added during the build**): without it the funnel's own-uploads rule refuses an
  org-mate's autosave that re-sends an image another human attached, which breaks the org-mates-can-edit AC. With it, an id
  already on the item may be kept whoever uploaded it; a new id must still be the caller's own upload. An attachment removed
  in an earlier save, or another exercise's media, is refused (`DraftUpdateOptionsTests`, Gate 1 S-4). Coalescing never folds
  into a latest revision that is not an `edit`.
- `SoftDeleteOptions` (**added in the Gate 1 fold, W-2**): `RequireStatus` and `ExpectedVersion`, re-checked on the tracked
  item the funnel loads (the save still runs on the concurrency token). A failed check is a Conflict with the item as it is,
  and nothing is written. Press deletes with `{ RequireStatus = draft, ExpectedVersion = the version it read }`, so a publish
  between the read and the delete is a 409 and never a participant retract (Q6).

**Draft create** runs the funnel create and the `press_draft_created` save in one explicit transaction when the provider is
relational. It is atomic only there (SQL Server in every deployed host); the EF in-memory test provider has no transactions. A create with a document writes the draft without it, then one funnel edit adds it, so the first attach is an
explicit `edit` revision. The same holds for the first attach on a PUT (coalescing is off for that save).

**`images` contract addition** (decision 3). `ReleaseWriteRequest.images: [{ mediaId: string | null, alt: string | null }]`
in the C# record, `types.ts` + `isReleaseImageWriteDto`, `pressWireContract.json` and the parity test. A new image must
arrive in `images` with non-blank alt (else 400) and be the caller's own image upload (else 404). `imageMediaIds` is accepted
only for ids already attached; they keep their stored alt. A blank alt on an attached image in `images` keeps the stored alt.

**Word renamer** (decision 4). `WordHtmlNormalizer` renames `b`→`strong`, `i`→`em`, `h1`→`h2` (text kept) before the funnel's
`rich-tables` sanitizer, which stays authoritative. The tag name must follow `<` or `</` directly, so text such as
`x < b and y` is left alone (Gate 1 S-1).

**Gate 1 fold (12/18).**
- W-1: the author routes see participant-origin releases only (Decision 2), through one shared predicate used by the list and
  `ResolveReleaseAsync`.
- W-2: DELETE uses `SoftDeleteOptions` (above).
- W-3: PUT is refused unless the release is a draft (story 06 adds `returned`): 409 with the current release and
  "Only a draft can be edited. Cancel the embargo to edit."
- W-4: `PressDocumentUploadAuthorizer` refuses unless the press channel is enabled, checked before any org read, so
  `/api/media/documents` in a press-off exercise uploads nothing and provisions no newsroom.
- S-2: `ListOrgsAsync` is a GET that can provision a newsroom (a write). It now skips provisioning while participant writes
  are refused (a paused or frozen world, or any lifecycle state that refuses writes); the org is offered once the world accepts
  writes again. Documented in `ReleaseOrgResolver`.

**Other choices.**
- Grants: Account (`ActingHumanId`, or the account id when blank; not disabled) → active enrollment with role `pio` and a
  persona. The org's newsroom is provisioned on first read when missing.
- The state mapping is one public method, `ReleaseAuthorService.StateOf`; story 06 extends it with `pending_approval` / `returned`.
- The dek is re-derived only when the stored dek is blank or equals what `ReleaseDek.Derive` produced for the stored content.
- `boilerplate` and `crossPost` are carried forward from the stored payload; the outlet never moves; another granted org in
  the body is 400, an ungranted one 404.
- `lastEditedBy` is the display name of the latest revision's human (else the creator) among the exercise's accounts; a
  staff editor reads as null.
- `savedScenarioTime` (additive, press fault F3, 12/30) is when the release was last saved, in scenario time: the latest
  revision's time, else the creation. Autosaves within the 60 s coalescing window do not move it, so it can trail the true
  last save by up to the window. A draft has no `updatedScenarioTime`, so the wire's "Your drafts" rows read this. `returnNote` is null until story 06. `revisions` lists visible revisions only (edits are not
  visible revisions in the foundation).
- `AddPress()` replaces `IDocumentUploadAuthorizer` with `PressDocumentUploadAuthorizer`, and guards the rate-limit policy
  against a second `AddPress()`.

**Cold review fold (12/18).**
- W-1, the edit timeline is revisions, not events (orchestrator decision). AC-4 says "each `edit` revision and event records
  the individual human". Per `implementation.md` PC-5, the PRS-004 edit timeline is NOT an event stream: it is the
  `ContentItemRevision` rows of kind `edit`, each carrying its acting human, scenario time and wall time. So an autosave
  emits no telemetry event of its own, and there is no new event. **Story 12 projects the timeline from those revision rows
  plus `press_draft_created`.** Coalescing folds only the same human's edits within 60 s, so alternating humans still each
  get a revision, and the first document attach is always its own revision. A `SkipUnchanged` save is by definition a no-op
  (nothing changed), so writing no revision for it loses nothing.
- W-2: three Docker endpoint cases (see Tests): a create with an invalid, unknown or other human's `documentMediaId` leaves
  no release and no telemetry; a staff session on a press-off exercise is 403 (the session filter runs before the channel
  gate); exercise A's participant session on exercise B's host is 403. A true mid-transaction attach failure is not reachable
  from the API (the document is validated before any write), so (a) pins the refusal path; rollback itself rests on the
  relational transaction.
- W-3: `SoftDeleteOptionsTests` names the stale-precondition case and pins `ContentItem.Version` as a configured concurrency
  token in the EF model.
- S-1: the list now filters the state in SQL and reads at most `ListCandidateCap` (200) newest candidate rows before the
  in-memory payload org check, then returns at most 100.
- S-2, **for story 07: a PUT is a full replace** of the composer's fields. Send every field every time: a null `contact`
  clears the contact block, a missing `documentMediaId` detaches the document, and an image not listed is removed. The
  server carries forward `boilerplate`, `crossPost`, the org and the outlet. Documented on `ReleaseWriteRequest` (C#) and in
  `types.ts`.
- S-3: a create or update that committed but whose release no longer projects is logged and answered 500 (ProblemDetails, no
  detail), never a bare 404 that would hide a draft the caller just created.
- S-4: `POST /api/press/releases` and `PUT /api/press/releases/{id}` carry a 2 MiB request-body limit
  (`PressEndpoints.MaxReleaseRequestBodyBytes`; the funnel caps the body at 400,000 characters, so up to 3 UTF-8 bytes per
  character plus JSON overhead fits). Kestrel answers 413 above it. TestServer does not enforce body limits, so the test pins
  the route metadata rather than a live 413.

**Re-review fold (12/18).**
- W-1, **for story 07:** a create that COMMITTED but whose release cannot be shown answers 500 (ProblemDetails, no `detail`)
  with an `id` extension naming the new release and a `Location: /api/press/releases/{id}` header. The composer must not
  retry the POST (each retry would file another draft); it adopts the id and continues with PUT. A 500 without `id` (a
  create refused before its commit, rolled back on SQL, or a failed update) offers nothing to adopt. Documented on
  `ReleaseAuthorResult.CommittedId`, `PressEndpoints.CommittedIdExtension` and `ReleaseWriteRequest` in `types.ts`.
- S-1: the log now says what happened: a create that ends without an item inside its transaction is logged as rolled back;
  a create that cannot be shown after the commit is logged as committed; an update the funnel saved is logged as saved.
- S-2: the list breaks scenario-time ties by the server wall clock, then the id (ordering only, never shown; COR-053).
- S-3: a real delete race on the in-memory provider (the funnel's tracked item goes stale, the save loses on the concurrency
  token, nothing is deleted), the list over its 200-row candidate cap, and the 500 HTTP mapping.

**Second re-review fold (12/18).**
- W-1: the list-cap test now makes the 120 OLDEST rows drafts, so a state filter applied after the 200-row cap would return 90
  drafts instead of 100. Checked by temporarily moving the filter after `Take`: the test failed, and the edit was reverted.
- S-1: a Conflict or Held at the document attach inside the create's transaction no longer returns a 409 carrying the
  funnel's just-inserted (about to be rolled back) item. It is a 500 with no item and no id: nothing survived, so the create
  may be retried.
- S-2: an exception while projecting a COMMITTED create is caught and logged, and the 500 still names the new release (`id`
  extension and `Location`), so the client never re-posts a duplicate.

**Open items.**
- If staff disable an org's newsroom, the org leaves `GET /api/press/orgs` and the list, but its releases stay reachable by id
  for granted humans.
- Org-mates downloading each other's attachments is out of scope here and belongs to story 09.
- Frontend vitest / type-check for the `images` guard was not run in the build worktree (no `node_modules`).
- **Story 15:** the list goes through `ListOrgsAsync`, which needs a live newsroom, while get/put/delete go through
  `CanReleaseAsync`, which checks the grant only. They differ when a newsroom is disabled or not yet provisioned (for example
  while the world is paused): the release is reachable by id but absent from the list.

**Defect fold D-15-1 (12/23, found by story 15's conformance suite).** A citizen could not download a published release's
PDF: the document lived only in `payload.document { mediaId }`, so the permalink's `media[]` had no entry and no signed URL
(story 09's `AttachmentBlock` showed "PDF not available").

**Tom's sign-off (Option A): "funnel derives the release attachment row from `payload.document`, all writers, 2026-12-23".**
The F04 funnel now derives the release's one `attachment` media row from the validated `payload.document` on every create,
edit and revise, for every writer: this service, story 13's console editor, injects and the engine (story 05's sign-off note
records the funnel rules). This service writes the PDF only as `payload.document` again; its first, service-side row sync
was removed so there is one writer of the row. The participant projector signs the row like an image, and only a published
release is on the participant path (a retraction is a tombstone with no media). No wire-contract or migration change: the
release kind already allowed `document` media and `ContentMediaDto` already carries `kind: 'document'` / `role: 'attachment'`.
The author view's `media[]` carries the document too (the composer reads only `kind: 'image'`), which covers org-mates
downloading each other's attachment.
- **The staff gap is closed.** A console- or inject-written release with a PDF downloads for a citizen like a PIO's.
- **No backfill and no data migration (Tom).** A release written before the fix heals on its next save. Until then it has
  no download; a release already scheduled publishes through the runner without a save, so it also has none until edited.
- **Participant rule.** A PIO's PDF is a row only if it is their own upload or already a row; an org-mate saving a release
  written before the fix (the PDF another PIO uploaded, payload-only) keeps it payload-only until its uploader saves.
- **Images with a PDF (Gate 1 W-2).** The row takes one of the funnel's `MaxMediaPerItem` (20) slots, so a release with a PDF
  carries at most 19 images; past that the funnel's 400 names the limit (`ContentPublishService.PayloadDocumentMediaLimitMessage`).
  The create checks it up front, before its draft is written. A release written before the fix with 20 images and a payload
  PDF keeps the PDF payload-only on its next save rather than refusing it.
- **Signed URLs outlive a retraction or detach (DP-11).** A signed URL minted while the release was published stays valid
  until it expires (up to about 13 hours) after a retraction, a detach or a revise that swaps the PDF, exactly as for
  images: the read paths stop minting new ones at once, but a URL already handed out cannot be revoked per request.
- Tests: `ReleaseAttachmentRowTests` (in-memory: create, autosave swap/detach, org-mate keep, older releases, revise, org-mate
  revise, retract, cross-exercise, staff-scheduled via the runner, engine-written, the slot cap) and
  `ReleaseAttachmentEndpointsSqlTests` (real `Program`, SQL): `ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment`,
  `AConsoleWrittenRelease_WithAPdf_Published_DownloadsForACitizen`, `ADraftOrScheduledRelease_ExposesNothing_ToACitizen_OrAnotherOrgsPio`,
  `AnotherExercise_AndAnotherOrganization_GetTheBare404_ForThePublishedRelease`, `RevisingThenDetachingThePdf_IsWhatACitizenGets`,
  `ARetractedRelease_IsATombstone_WithNoDownload`; the funnel's own rules are `PayloadDocumentDerivationTests`.
