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
- `ReleaseAuthorServiceTests.List_ShowsTheHumansOrgReleasesOnly_NewestFirst_WithTheStateAndOrgFilters` (AC-5)
- `ReleaseAuthorServiceTests.Delete_SoftDeletesADraft_AndRefusesAnythingElse` (AC-8)
- `ReleaseAuthorServiceTests.StateOf_MapsEveryFoundationStatus` (the one state mapping)
- `ReleaseAuthorServiceTests.TheAuthorDto_OnTheWire_CarriesNoStaffField` (AC-5, the serialized-JSON leak test)
- `ReleaseAuthorServiceTests.Create_AWordPaste_IsRenamedThenSanitized` (AC-6, the sanitizer corpus)
- `PressParticipantSessionTests.*` (AC-10: 401/403 gate; AC-6: the Word renamer theory)
- `DraftUpdateOptionsTests.*` in `Features/Channels/Publish/` (the foundation opt-ins; the default path is unchanged)

Wiring and sweeps:

- `PressCompositionRootWiringTests.ProgramCs_RegistersTheReleaseKind_AndResolvesTheSeamDefaults` (resolver, service, press document gate)
- `PressCompositionRootWiringTests.ProgramCs_MapsThePressRoutes_Once` (the seven routes; no retract route, AC-9)
- `PressCompositionRootWiringTests.AddPress_IsIdempotent_AndLetsALaterStoryReplaceTheGate`
- `ExerciseLifecycleGatedRoutesTests` (`/api/press` is lifecycle-gated)
- `RoleMatrixTests` rows for `POST /api/press/releases`, `PUT`/`DELETE /api/press/releases/{id:guid}`, `POST /api/press/documents`; the existing `POST /api/content-items/{id:guid}/retract` row (ControllerOnly) pins the staff retract route refusing a participant (AC-9)
- `ParticipantWriteRouteCoverageTests` (every press write carries `RefuseWhenWritesPaused` under a gated prefix)

Docker only (`[RequiresDockerFact]`, real `Program` + SQL), `PressEndpointsSqlTests`:

- `TheAuthorizationMatrix_401_403_AndTheGrantedAuthor` (AC-1, AC-10)
- `CreateAutosaveDelete_EndToEnd_WithThe409Shape` (AC-2, AC-3, AC-8)
- `AnotherExercisesRelease_IsTheSame404_AsAnUnknownId` (AC-10, the cross-exercise test that fails closed)
- `APressDisabledExercise_IsTheBare404` (AC-10)

## Implementation notes (build, 12/18)

**Routes** (`Features/Press/PressEndpoints.cs`, `MapPress()`): `GET /api/press/orgs`; `GET /api/press/releases?org=&state=`
(a plain array, newest first, at most 100); `POST /api/press/releases` (201); `GET|PUT|DELETE /api/press/releases/{id:guid}`;
`POST /api/press/documents` (201 `{ mediaId, fileName, sizeBytes }`). No retract route. Filters, outermost first: the
participant-session filter (no session or scope 401; staff, read-only, another exercise 403), `RequireChannelEnabled("press")`,
then on writes `DenyReadOnlySessions()`, `RefuseWhenWritesPaused()` and the per-account `press-write` token bucket (30 burst,
1/s). The upload reuses the media upload limit and request-size ceiling. `/api/press` joins the lifecycle-gated prefixes.
404 is bare and identical for unknown, cross-exercise, deleted and other-org ids. A 409 is ProblemDetails with an `errors`
extension and an `item` extension holding the current `ReleaseAuthorDto`.

**The one foundation edit.** `DraftUpdateOptions` on a new `IContentPublishService.UpdateDraftAsync(..., options, ...)` overload.
All three properties are opt-in; null (and the old overload) keeps today's behaviour, pinned by `DraftUpdateOptionsTests`.
- `EditCoalescingWindow`: an `edit` by the same human within the window saves without a new revision. Press passes
  `ReleaseAuthorService.EditCoalescingWindow` (60 s). Another human's save always writes its own revision.
- `SkipUnchanged`: a save identical to the stored item writes nothing (no version bump, no revision); a stale version is
  still a 409.
- `AcceptAttachedMedia` (**deviation, added during the build**): without it the funnel's own-uploads rule refuses an
  org-mate's autosave that re-sends an image another human attached, which breaks the org-mates-can-edit AC. With it, an id
  already on the item may be kept whoever uploaded it; a new id must still be the caller's own upload.

**Draft create** runs the funnel create and the `press_draft_created` save in one explicit transaction when the provider is
relational. A create with a document writes the draft without it, then one funnel edit adds it, so the first attach is an
explicit `edit` revision. The same holds for the first attach on a PUT (coalescing is off for that save).

**`images` contract addition** (decision 3). `ReleaseWriteRequest.images: [{ mediaId: string | null, alt: string | null }]`
in the C# record, `types.ts` + `isReleaseImageWriteDto`, `pressWireContract.json` and the parity test. A new image must
arrive in `images` with non-blank alt (else 400) and be the caller's own image upload (else 404). `imageMediaIds` is accepted
only for ids already attached; they keep their stored alt. A blank alt on an attached image in `images` keeps the stored alt.

**Word renamer** (decision 4). `WordHtmlNormalizer` renames `b`→`strong`, `i`→`em`, `h1`→`h2` (text kept) before the funnel's
`rich-tables` sanitizer, which stays authoritative.

**Other choices.**
- Grants: Account (`ActingHumanId`, or the account id when blank; not disabled) → active enrollment with role `pio` and a
  persona. The org's newsroom is provisioned on first read when missing.
- The state mapping is one public method, `ReleaseAuthorService.StateOf`; story 06 extends it with `pending_approval` / `returned`.
- The dek is re-derived only when the stored dek is blank or equals what `ReleaseDek.Derive` produced for the stored content.
- `boilerplate` and `crossPost` are carried forward from the stored payload; the outlet never moves; another granted org in
  the body is 400, an ungranted one 404.
- `lastEditedBy` is the display name of the latest revision's human (else the creator) among the exercise's accounts; a
  staff editor reads as null. `returnNote` is null until story 06. `revisions` lists visible revisions only (edits are not
  visible revisions in the foundation).
- `AddPress()` replaces `IDocumentUploadAuthorizer` with `PressDocumentUploadAuthorizer`, and guards the rate-limit policy
  against a second `AddPress()`.

**Open items.**
- If staff disable an org's newsroom, the org leaves `GET /api/press/orgs` and the list, but its releases stay reachable by id
  for granted humans.
- Org-mates downloading each other's attachments is out of scope here and belongs to story 09.
- Frontend vitest / type-check for the `images` guard was not run in the build worktree (no `node_modules`).
