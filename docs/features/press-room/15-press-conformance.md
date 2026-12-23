# Story: Press conformance and the compose-to-publish bench

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Progress
**Requirements:** XC-001, XC-002, XC-004, NFR-001 (+ PDF-12 #680), NFR-004, NFR-008, D4-001 (<60s bench)  ·  **Design decisions:** D4-001, D4-002, D4-003  ·  **Issue:** #751
**Stack:** testing  ·  **World:** both  ·  **Wave:** 6  ·  **Effort:** M

## Context
E5 is the one channel where participants write content other participants read, so isolation, injection and leak testing matter more than for any read-only channel. This story plugs E5 into the foundation's
`channelConformance()` kit (F20) and adds the E5-specific checks.

## Acceptance Criteria
- [~] **Standing isolation suite (XC-001/002).** Given every E5 route (`/api/press/*`, press reads), then the suite proves a second-exercise session gets 404 for ids and listings, no `exerciseId` is accepted in any URL/body, and disabled-press returns the same 404 as unknown. *(Backend met for the routes on main, 12/23, in-memory and on SQL. Proven: every `/api/press/*` route, the press reads and the press link card answer another exercise's id or slug with the bare 404 an unknown one gets, and its listings (also `?outlet={A's newsroom}`) name nothing of it. The author routes are re-probed with every org granted, so the exercise scope alone refuses. The SAME human enrolled as a PIO in both exercises sees none of the other's releases, orgs or uploads (creating with the other world's `documentMediaId` or image id is the bare 404), and the org-grant seam is asserted directly because HTTP masks a leaked grant. With press off, every participant route answers the bare 404 of an unknown id, and a positive control first proves each read's own target answers 2xx with press on, so that 404 is the channel gate and not a missing target (Gate-3 CR-001: an ungated revisions read now fails it). No route binds an exercise id by parameter name, by the bound name of a `[FromQuery]`/`[FromRoute]`/`[FromHeader]`/`[FromForm]` attribute on a handler parameter, an `[AsParameters]` property or a positional record's constructor parameter, or by a body member. Limit: a raw `Request.Query` read inside a handler is beyond the reflective guard; the hostile `?exerciseId=` probe is its behavioral backstop. Story 06 / story 12 routes join the registry as they merge. The realtime-frame half is F20's.)*
- [~] **Authorization matrix.** Given roles (citizen, media, PIO with/without org grant, approver, controller, evaluator), then each route allows only the intended callers; no participant can retract, `correct`, `silent_rewrite`, read another org's drafts, or reach the staff routes. *(Backend met for the routes on main, 12/23. The approver column waits for story 06; "media" is a participant playing a reporter, since Pulse has no media enrollment role.)*
- [~] **Leak test (XC-002).** Given serialized participant and author JSON for every state, then none contains `origin`, `actingHumanId`, `injectId`, `featuredRank`, `background`, wall-clock fields, `crossPost`/`approval` internals (beyond the author's return note), or absolute URLs. *(Backend met for the routes on main, 12/23: participant and author JSON for draft, scheduled, published (with a PDF and an image), revised (with an image) and retracted, each read status-checked. The scan reads real `ContentMediaDto` objects, so a staff field on media is caught, and also forbids the tenant and identity keys `organizationId`, `tenantId`, `personId`, `staffUserId`, `enrollmentId` and `principalId`; no press DTO carries one.)*
- [~] **Hostile attachments and paste (NFR-004).** Given the story-02 corpus and a paste corpus (Word HTML with scripts, handlers, `javascript:`, data URIs, CSS expressions), then hostile uploads are rejected, bodies are sanitized, and in a browser test a stored payload never executes in another session and an attachment link always downloads (`Content-Disposition: attachment`) and never renders or navigates the page. *(Server half met, 12/23: corpus through the press upload route; the paste corpus in the body AND hostile headline, dateline, contact and image alt text on create, autosave and revise, plus a hostile revision note; the stored row (body, headline, payload, dek, media alt) and every surface (author view, release page, wire, newsroom, link card, author list, and story 11's revisions read of the replaced version) carry no executable markup; download headers. The browser half is the e2e's. **Defect found:** a citizen cannot download a published release's PDF; see Implementation notes.)*
- [ ] **Accessibility sweep (NFR-001, PDF-12 #680).** Given composer (all states: empty, attachment added, embargoed, pending, returned), wire, newsroom, release page, tombstone, approval inbox/review, then axe finds no serious violations; keyboard-only walkthrough of type/paste → headline → embargo → confirm passes; live-region announcements asserted; severity/state chips are icon + text.
- [ ] **Mobile and two worlds.** Given 360px viewports, then composer and release page have no horizontal scroll; a lint/import test proves `features/press/**` imports no COBRA theme/styledComponents and no `@mui/icons-material`; the console editors import no participant skin.
- [ ] **Scenario time (COR-053).** Given an exercise whose scenario time differs from wall clock, then every timestamp in composer, wire, release page and approval UI shows scenario time; a tripwire scans `features/press/**` for `Date.now`/`toLocale*`.
- [ ] **Compose-to-publish bench (D4-001, rewritten for rich text first).** Given a scripted PIO (Playwright) with a prepared headline and a pasted Word body (and, in a second run, a clean PDF attachment), then paste body → type headline → release now → confirm → visible on the wire completes in **< 60s** wall time on the CI profile, recorded as a trend, not a flaky hard fail (hard fail at 3×).
- [ ] **Embargo and approval e2e.** Given a scheduled release, then it is invisible to a citizen session, visible to the author org with the SCHEDULED chip, and appears at the scenario time including after a forward clock jump (F05 rule); with the gate on, submit → return with note → resubmit → approve → publish passes end to end and emits the expected PC-5 events.
- [~] **Portal-row invariants (R-P1).** Given releases in every state, then the press list endpoint and `/api/channels/press/content` never include a scheduled/embargoed or draft release, every published summary has a non-empty `dek` and `outlet.name` equal to the publishing org, and a headline-only release's dek is the `News release from {org}` fallback. *(Met for the routes on main, 12/23.)*
- [ ] **Telemetry completeness.** The story-12 completeness test runs in CI against the e2e flow.
- [ ] **Watermark (NFR-008).** The release page shows the watermark slot when required and never has chrome and watermark both off.

## Out of Scope
Load/burst testing of the wire (the foundation's NFR-002 coverage); weather/news pages; visual regression baselines beyond the sweep.

## Technical Notes
Files: `Pulse.WebApi.Tests/Press/**`, `features/press/testing/**`, `e2e/press/**`. Uses F20 helpers (`channelConformance()`), corpora from stories 02/04. Bench threshold documented in the test, not a magic number.

## Dependencies
All in-scope E5 stories (01–02, 04–14; 03 is Deferred) and foundation F20. Last in the DAG.

## Tests
This story is the tests. Backend safety suites (12/23), all under `src/Pulse.WebApi.Tests/Features/Press/Conformance/`:

- `PressRouteRegistryGuardTests.EveryMappedPressRoute_IsInTheRegistry_AndEveryRegistryRouteIsMapped` (AC-1, AC-2, AC-3: the guard)
- `PressRouteRegistryGuardTests.NoPressRoute_TakesAnExerciseId_InItsPathQueryOrBody` (AC-1)
- `PressRouteRegistryGuardTests.NoParticipantPressRoute_RetractsCorrectsOrSilentlyRewrites` (AC-2)
- `PressIsolationConformanceTests.EveryRegisteredRoute_FromAnotherExercise_IsTheBare404ForIds_AndNamesNothingOfThisExercise` (AC-1)
- `PressIsolationConformanceTests.AnExerciseIdInTheQueryOrBody_IsIgnored_TheScopeIsTheSessions` (AC-1)
- `PressIsolationConformanceTests.APressDisabledExercise_AnswersEveryParticipantRoute_WithTheSame404_AsAnUnknownId` (AC-1)
- `PressAuthorizationConformanceTests.EveryRegisteredRoute_AnswersEveryCaller_AsItsAudienceAllows` (AC-2)
- `PressAuthorizationConformanceTests.AnotherOrgsPio_NeverSeesThisOrgsDrafts_EvenWhenAskingForTheOrgByName` (AC-2)
- `PressAuthorizationConformanceTests.NoParticipant_RetractsCorrectsOrSilentlyRewritesARelease_TheirOwnIncluded` (AC-2)
- `PressAuthorizationConformanceTests.TheStaffReleaseLevers_RefuseEveryParticipantWorldColumn_InTheRoleMatrix` (AC-2)
- `PressLeakConformanceTests.EveryReleaseState_SerializesNoStaffFieldWallClockApprovalInternalOrAbsoluteUrl` (AC-3)
- `PressLeakConformanceTests.TheScanner_CatchesEachClassOfLeak` (AC-3)
- `PressHostileContentConformanceTests.EveryCorpusPdf_ThroughThePressUploadRoute_GetsTheScannersVerdict_AndARefusalStoresNothing` (AC-4, 32 corpus files)
- `PressHostileContentConformanceTests.ADisguisedNonPdf_IsRefused415_AndStoresNothing` (AC-4)
- `PressHostileContentConformanceTests.AHostilePaste_IsStrippedOnCreateAutosaveAndRevise_InTheRowTheAuthorViewAndTheReleasePage` (AC-4, 9 paste payloads incl. an entity-encoded one; hostile plain-text fields, image alt and revision note on every write; scans the row, the dek, the author view, the release page, the wire, the newsroom, the link card, the author list and the revisions read)
- `PressHostileContentConformanceTests.TheAttachmentDownloadRoute_ServesTheReleasePdfAsAnAttachment_WithAPinnedPdfType` (AC-4)
- `PressHostileContentConformanceTests.ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment` (AC-4, **Skipped: defect D-15-1**)
- `PressPortalRowInvariantTests.EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutlet` (AC-10)
- `PressPortalRowInvariantTests.EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItself` (AC-10, implementation.md R-P1 note)
- `PressConformanceSqlTests.*` (AC-1, AC-2, AC-3, AC-10 on real SQL: the same bodies, `[RequiresDockerFact]`)

## Implementation notes (backend safety suites, 12/23)

**Scope.** Tests only; no production code changed. Built for the routes on main at `36063112` (stories 01 to 05, 07 to 09,
13). The frontend, e2e, accessibility, bench, telemetry and watermark ACs are not in this round.

**Press-local, shaped for F20.** F20's `channelConformance()` kit (#716) is not built yet. The suites sit on four helpers
F20 can lift to `Channels/Conformance/**` unchanged:

- `PressRouteRegistry` is the route list. Each entry has a method, a pattern, an audience (author, public read, approver,
  staff controller, staff any) and a target (collection, listing, release id, permalink, upload).
- `PressConformanceHost` is the real `Program` pipeline. It runs over EF in-memory by default, so every suite is a plain
  `[Fact]`. Given a connection string, it runs the real SQL provider instead (`PressConformanceSqlTests`).
- `PressConformanceAssertions` holds the probe sender, the bare-404 check and the JSON leak scanner.
- `PressConformanceWorld` seeds an exercise with two orgs and makes a fresh session for each caller. It is press-specific.

**The guard.** `PressRouteRegistryGuardTests` lists every mapped `/api/press/*` and `/api/channels/press/*` endpoint
from the real host. It fails when
a mapped route is missing from the registry, and when a registry entry is no longer mapped. Adding a route means adding one
line to `PressRouteRegistry.Routes`. The lines for the routes on open branches are already there, commented out. Uncomment
each one when its branch merges:

```csharp
// Story 06 (#1001). An Approver route's Release probe must address a release that is actually PENDING APPROVAL
// (approval on, the release submitted): extend the probe factories when uncommenting, or an allowed approver's
// 404/409 proves nothing.
new("GET", "/api/press/approvals", PressRouteAudience.Approver, PressRouteTarget.Listing),
new("GET", "/api/press/approvals/{releaseId:guid}", PressRouteAudience.Approver, PressRouteTarget.Release),
new("POST", "/api/press/approvals/{releaseId:guid}/approve", PressRouteAudience.Approver, PressRouteTarget.Release, p => Confirm(p)),
new("POST", "/api/press/approvals/{releaseId:guid}/return", PressRouteAudience.Approver, PressRouteTarget.Release, p => Return(p)),
new("GET", "/api/press/releases/{id:guid}/audit", PressRouteAudience.Author, PressRouteTarget.Release),
new("GET", "/api/press/settings", PressRouteAudience.StaffAny, PressRouteTarget.Collection),
new("PUT", "/api/press/settings", PressRouteAudience.StaffController, PressRouteTarget.Collection, _ => new { }),
new("GET", "/api/press/staff/releases/{id:guid}/audit", PressRouteAudience.StaffAny, PressRouteTarget.Release),
// Story 12 (#1000)
new("GET", "/api/press/evaluation/releases", PressRouteAudience.StaffAny, PressRouteTarget.Listing),
new("GET", "/api/press/evaluation/releases/{id:guid}", PressRouteAudience.StaffAny, PressRouteTarget.Release),
new("GET", "/api/press/evaluation/releases/{id:guid}/revisions/{number}", PressRouteAudience.StaffAny, PressRouteTarget.Release),
new("GET", "/api/press/disclosure", PressRouteAudience.Author, PressRouteTarget.Collection),
```

**Merged since:** story 11's revisions read (#1004, `33debfe1`) is registered, live:
`new("GET", "/api/press/releases/{id:guid}/revisions/{number:int}", PressRouteAudience.Author, PressRouteTarget.Release, NeedsRevision: true)`.
`NeedsRevision` makes its probes address a published-then-revised release, so revision 1 exists. That holds in every
suite because one helper picks every probe target: `PressProbeTargets` (`For`, `UnknownFor`, `FreshFor`), called by
isolation pass one, the grant-all pass, the press-disabled pass, the authorization matrix and the leak scan's author
reads. Its `AssertLiveAsync` is the positive control: before each isolation and disabled pass, and in the matrix, every
participant-facing read that addresses a target answers its allowed caller 2xx, so a later 404 is the door closing. (The
Gate-2 round honoured the flag in three suites and missed the disabled pass, where a draft's own 404 hid an ungated
route; the shared helper closes that class.) When story 06's approver reads join, the control fails until their targets
are pending approval and their caller a routed approver, by design.

The audiences and methods come from those branches' heads. Check each line against the route as it actually merges. For
example, if the evaluator is meant to be refused on `GET /api/press/settings`, use `StaffController` instead.

**Approver audience.** The authorization suite asserts only the refusals that hold whatever the routing settings are.
Every other caller is `Expect.Unchecked` (only a 5xx fails): who may approve is story 06's own suite.

**The guard's reach (Gate-2 W6).** A verb-less `Map()` gets an `ANY` key, so an unregistered one fails the guard. The
no-exerciseId check reads the CLR name, the bound name (`IFromQueryMetadata`/`IFromRouteMetadata`/`IFromHeaderMetadata`/
`IFromFormMetadata`) on handler parameters, `[AsParameters]` properties and positional-record constructor parameters
(Gate-3 W-1: `record P([FromHeader(Name = "X-Exercise-Id")] string? Scope)` now fails it), and body members recursively,
over every endpoint under the press prefixes. A registry line with the `ANY` key is probed with GET. A raw `HttpContext.Request.Query` read inside a
handler is beyond reflection; that is the guard's stated limit.

**Mutation checks (Gate-3, 12/23).** The revisions read moved off the channel-gated group (session filter kept): the
press-disabled pass fails with "press off answered 200 {number:1,…}". A positional `[AsParameters]` record binding
`X-Exercise-Id` from a header: the guard fails on `MutantHeaders(Scope)`. Both reverted.

**Mutation checks (Gate-2, 12/23).** Each fold was run against the mutation that motivated it, then reverted:
`organizationId` on `ChannelContentDto` and `uploadedByHumanId` on `ContentMediaDto` (leak test fails), an unsanitized
revision note (hostile test fails), an unsanitized image alt (hostile test fails), `[FromQuery(Name = "exerciseId")]` on a
press handler and a verb-less `Map()` (guard tests fail), the author list's exercise filter removed (grant-all pass:
500 and A's id in B's list), the org-grant lookup's filter removed (the direct seam check fails; through HTTP it is masked
by the exercise-scoped outlet and persona joins), and the document lookup's filter removed (borrowed `documentMediaId`
answers 400, not the bare 404). Removing only the first two of the author list's three queries' filters is not observable:
the rehydration query re-filters, which is defense in depth rather than a gap.

**The link card.** `GET /api/link-previews` is channel-agnostic and F06 owns it. The registry carries it once, as
`PressRouteTarget.LinkCard`, for its press `path=/press/{outlet}/{slug}` probe only: the isolation, disabled-channel,
authorization and leak suites then cover the press card. An org-scope session gets its unresolved-scope 401 (the route
is not behind the channel gate).

**Isolation, second pass (Gate-1 CR-001).** On the author routes the org grant also answers 404 for another exercise's
release, because B's PIO holds no grant for A's org. So the first pass alone could not prove the exercise scope closed the
door: a mutation that dropped both the global filter and the `ExerciseId` check in
`ReleaseAuthorService.ResolveReleaseAsync` left it green. The isolation body now re-probes every author release route on
a sibling host (same provider) whose `IReleaseOrgResolver` grants every org (`GrantAllReleaseOrgResolver`). Each must
be the bare 404, identical to an unknown id. Mutation-checked 12/23: with that mutation, `GET /api/press/releases/{id}` and
`POST …/revise` answer 500 and the test fails; on clean code it passes. The SQL variant runs the same pass.

**Interpretations.**

- **"The press list endpoint" (AC-10).** The author list `GET /api/press/releases` is the author's own workspace. It lists
  their org's drafts and embargoes by design (story 04), so it is not a portal-row source. The R-P1 "never listed" check
  runs on the wire, each newsroom (`?outlet=`) and the featured list. The featured list is fed by the real staff lever
  (`POST /api/content-items/{id}/feature`): two featured releases lead it by rank, and retracting one drops it. The citizen
  and media sessions play real `human` personas (`citizen` and `news-outlet`). On the author list, it checks only that another
  org's PIO sees none of this org's work.
- **`crossPost` (AC-3).** It is forbidden in all participant JSON. In author JSON it is allowed only at
  `payload.crossPost`: the frozen PC-2 author payload carries the composer's own cross-post state. Any other `crossPost`
  key fails the test. `payload.inputPath` is also PC-2 author-only. `returnNote` is the one approval field authors may
  see. The `approvalId` and `approversNotified` fields of the story 05 action result are frozen PC-3 author contract.
- **Absolute URLs (AC-3).** The only absolute URLs allowed are a signed media `url`/`posterUrl` on an object whose `kind`
  is `image`, `video` or `document` (a SAS URL is absolute by nature) and the RFC 9110 `type` URI ASP.NET Core writes on a ProblemDetails.
- **Staff routes and a disabled channel (AC-1).** Assigned staff pass the channel gate by design, so the disabled-press
  404 is asserted on the participant-facing audiences only.
- **"PIO without org grant" (AC-2).** This is a `pio` enrollment bound to no org persona. A participant enrollment cannot
  be soft-deleted (`CK_Enrollments_DeletedAt_StaffOnly`), so a revoked grant is not a seedable state.
- **Not duplicated.** The per-role columns of the mutating `/api/content-items/*` staff levers belong to `RoleMatrixTests`.
  This suite only reads those rows to check the participant-world columns. It does probe the staff reads, which that
  matrix does not cover, and the levers against a real published release as its own author.

**Defect D-15-1 (functional, not isolation): a citizen cannot download a published release's PDF.**
`ReleaseAuthorService` stores the PIO's document only in `payload.document { mediaId }` and never adds a
`ContentItemMedia` row. So the participant permalink's `media[]` has no `document` entry and no signed URL. Story 09's
`AttachmentBlock` reads the URL from that entry, so on the real backend it renders "PDF not available".
`GET /api/media/documents/{id}` doesn't help either: it serves only the uploader or staff (`DocumentReadService`). The test
`ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment` is Skipped and names this
defect. The download route itself is proven safe (attachment, pinned `application/pdf`, `nosniff`, `CSP: sandbox`, a
`.pdf` download name) through the uploader's read path. **Fix in progress** on branch `claude/press-fix-release-pdf`
(PR to follow); no separate issue. **Story 09's attachment AC is affected**: its "a participant opens the PDF" path is
not met on the real backend until that fix merges. Unskip the test with the fix.

**SQL coverage.** `PressConformanceSqlTests` re-runs the isolation, authorization, leak and portal-row bodies on the real
SQL provider: Testcontainers in CI, and LocalDB locally via `PULSE_TEST_SQL_CONNECTION`.
