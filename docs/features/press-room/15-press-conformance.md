# Story: Press conformance and the compose-to-publish bench

**Feature:** Press Room  ·  **Epic:** E5  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Progress
**Requirements:** XC-001, XC-002, XC-004, NFR-001 (+ PDF-12 #680), NFR-004, NFR-008, D4-001 (<60s bench)  ·  **Design decisions:** D4-001, D4-002, D4-003  ·  **Issue:** #751
**Stack:** testing  ·  **World:** both  ·  **Wave:** 6  ·  **Effort:** M

## Context
E5 is the one channel where participants write content other participants read, so isolation, injection and leak testing matter more than for any read-only channel. This story plugs E5 into the foundation's
`channelConformance()` kit (F20) and adds the E5-specific checks.

## Acceptance Criteria
- [~] **Standing isolation suite (XC-001/002).** Given every E5 route (`/api/press/*`, press reads), then the suite proves a second-exercise session gets 404 for ids and listings, no `exerciseId` is accepted in any URL/body, and disabled-press returns the same 404 as unknown. *(Backend met for the routes on main, 12/23, in-memory and on SQL. Proven: every `/api/press/*` route, the press reads and the press link card answer another exercise's id or slug with the bare 404 an unknown one gets, and its listings (also `?outlet={A's newsroom}`) name nothing of it. The author routes are re-probed with every org granted, so the exercise scope alone refuses. The SAME human enrolled as a PIO in both exercises sees none of the other's releases, orgs or uploads (creating with the other world's `documentMediaId` or image id is the bare 404), and the org-grant seam is asserted directly because HTTP masks a leaked grant. With press off, every participant route answers the bare 404 of an unknown id, and a positive control first proves each read's own target answers 2xx with press on, so that 404 is the channel gate and not a missing target (Gate-3 CR-001: an ungated revisions read now fails it). No route binds an exercise id by parameter name, by the bound name of a `[FromQuery]`/`[FromRoute]`/`[FromHeader]`/`[FromForm]` attribute on a handler parameter, an `[AsParameters]` property or a positional record's constructor parameter, or by a body member. Limit: a raw `Request.Query` read inside a handler is beyond the reflective guard; the hostile `?exerciseId=` probe is its behavioral backstop. Story 06's routes are registered (12/24): the approvals, the audits and the approval settings, with the approver routes re-probed in the grant-all pass by an approver of B whose enrollment names A's approver persona, so only the exercise scope refuses; B's controller cannot point B's settings at A's personas. Story 12's routes are registered (12/24): B's evaluator gets the bare 404 for A's releases, including a soft-deleted one. B's evaluator read model ignores every kind of telemetry row of A that names B's release: the audit trail, publishes, the cross-post and schedule-failure signals, reader view counts and observer view counts. The evaluator reads still answer staff with press off. A's configured capture disclosure never reaches B's participants. The realtime-frame half is F20's.)*
- [~] **Authorization matrix.** Given roles (citizen, media, PIO with/without org grant, approver, controller, evaluator), then each route allows only the intended callers; no participant can retract, `correct`, `silent_rewrite`, read another org's drafts, or reach the staff routes. *(Backend met for the routes on main, 12/24, 12 callers including a routed approver (story 06). The approver is a participant playing the persona the approval settings route to; every other participant gets an empty inbox (asserted by content: no pending, `isApprover` false) and the bare 404 for an approval, staff sessions get 403, and the settings and staff audit are staff-only. Story 12's evaluator reads admit exactly an evaluator or controller; every other session on the exercise, including a planner, gets 403. Any participant may read the disclosure; staff and the read-only view get 403. "Media" is a participant playing a reporter, since Pulse has no media enrollment role.)*
- [~] **Leak test (XC-002).** Given serialized participant and author JSON for every state, then none contains `origin`, `actingHumanId`, `injectId`, `featuredRank`, `background`, wall-clock fields, `crossPost`/`approval` internals (beyond the author's return note), or absolute URLs. *(Backend met for the routes on main, 12/23: participant and author JSON for draft, scheduled, published (with a PDF and an image), revised (with an image) and retracted, each read status-checked. The scan reads real `ContentMediaDto` objects, so a staff field on media is caught, and also forbids the tenant and identity keys `organizationId`, `tenantId`, `personId`, `staffUserId`, `enrollmentId` and `principalId`; no press DTO carries one. Story 06's approval JSON is scanned too (12/24): the approver's inbox, detail and approve and return results, and the author's pending and returned views, approval audit and notices.)*
- [~] **Hostile attachments and paste (NFR-004).** Given the story-02 corpus and a paste corpus (Word HTML with scripts, handlers, `javascript:`, data URIs, CSS expressions), then hostile uploads are rejected, bodies are sanitized, and in a browser test a stored payload never executes in another session and an attachment link always downloads (`Content-Disposition: attachment`) and never renders or navigates the page. *(Server half met, 12/23: corpus through the press upload route; the paste corpus in the body AND hostile headline, dateline, contact and image alt text on create, autosave and revise, plus a hostile revision note; the stored row (body, headline, payload, dek, media alt) and every surface (author view, release page, wire, newsroom, link card, author list, and story 11's revisions read of the replaced version) carry no executable markup; download headers. The browser half is the e2e's. Defect D-15-1 (a citizen could not download a published release's PDF) was fixed by #1032; its test now runs and passes, in-memory and on SQL. Frontend half: the client-side paste corpus through the real editor, and a stored hostile body on the read surfaces.)*
- [~] **Accessibility sweep (NFR-001, PDF-12 #680).** Given composer (all states: empty, attachment added, embargoed, pending, returned), wire, newsroom, release page, tombstone, approval inbox/review, then axe finds no serious violations; keyboard-only walkthrough of type/paste → headline → embargo → confirm passes; live-region announcements asserted; severity/state chips are icon + text. _(PARTLY: composer 07/08/11, wire, newsroom, release page, tombstone, embargoed preview, approval list and review (10), previous versions (11); contrast is open (axe color-contrast off in jsdom; needs a browser run))_
- [~] **Mobile and two worlds.** Given 360px viewports, then composer and release page have no horizontal scroll; a lint/import test proves `features/press/**` imports no COBRA theme/styledComponents, no `@mui/icons-material` and no staff-only feature folder (`STAFF_ONLY_FEATURES` in `testing/conformance/sourceRules.ts`; the staff preview files may import only their `preview*` neighbours from `staffShell`); the console editors import no participant skin. _(PARTLY: two-worlds gate done; 360px is asserted from the CSS only, the real 360px check is a browser check)_
- [~] **Scenario time (COR-053).** Given an exercise whose scenario time differs from wall clock, then every timestamp in composer, wire, release page and approval UI shows scenario time; a tripwire scans `features/press/**` for `Date.now`/`toLocale*`. _(PARTLY: the frontend surfaces of 07 to 11 are swept; the AC also covers what a real exercise serves, which needs the backend and e2e suites)_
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
- `PressIsolationConformanceTests.TheApproverInbox_RoutedByRole_ListsNoOtherExercisesApprovals` (AC-1, story 06 inbox scope)
- `PressIsolationConformanceTests.TheEvaluatorReadModel_EveryTelemetryRead_ReadsOnlyItsOwnExercise_EvenForRowsNamingItsRelease` (AC-1, story 12)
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
- `PressHostileContentConformanceTests.ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment` (AC-4, D-15-1, fixed by #1032)
- `PressPortalRowInvariantTests.EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutlet` (AC-10)
- `PressPortalRowInvariantTests.EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItself` (AC-10, implementation.md R-P1 note)
- `PressConformanceSqlTests.*` (AC-1, AC-2, AC-3, AC-4 (D-15-1), AC-10 on real SQL: the same bodies, `[RequiresDockerFact]`)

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
- `PressProbeTargets` picks what each route is probed against (see "Merged since").

**The guard.** `PressRouteRegistryGuardTests` lists every mapped `/api/press/*` and `/api/channels/press/*` endpoint
from the real host. It fails when
a mapped route is missing from the registry, and when a registry entry is no longer mapped. Adding a route means adding one
line to `PressRouteRegistry.Routes`. Every press route on main is now registered, and no commented lines remain.

**Merged since:** story 11's revisions read (#1004, `33debfe1`) is registered, live:
`new("GET", "/api/press/releases/{id:guid}/revisions/{number:int}", PressRouteAudience.Author, PressRouteTarget.Release, Needs: PressRouteNeeds.Revision)`.
`PressRouteNeeds.Revision` makes its probes address a published-then-revised release, so revision 1 exists. That holds in every
suite because one helper picks every probe target: `PressProbeTargets` (`For`, `UnknownFor`, `FreshFor`), called by
isolation pass one, the grant-all pass, the press-disabled pass, the authorization matrix and the leak scan's author
reads. Its `AssertLiveAsync` is the positive control: before each isolation and disabled pass, and in the matrix, every
participant-facing read that addresses a target answers its allowed caller 2xx, so a later 404 is the door closing. (The
Gate-2 round honoured the flag in three suites and missed the disabled pass, where a draft's own 404 hid an ungated
route; the shared helper closes that class.)

**Merged since: story 06 (#1001, `40e29819`, 12/24).** Its eight routes are registered with the audiences `PressApprovalEndpoints`
actually maps:

| Route | Audience | Group |
|---|---|---|
| `GET /api/press/approvals` | Approver | participant session filter + press channel gate |
| `GET /api/press/approvals/{releaseId}` | Approver | same |
| `POST /api/press/approvals/{releaseId}/approve` | Approver | same, plus read-only refused, writes-paused, confirm rate limit |
| `POST /api/press/approvals/{releaseId}/return` | Approver | same |
| `GET /api/press/releases/{id}/audit` | Author | participant session filter + press channel gate |
| `GET /api/press/settings` | StaffAny | `PressStaffFilter(SettingsReaderRoles)`: controller, planner, evaluator |
| `PUT /api/press/settings` | StaffController | `PressStaffFilter(requireController: true)` |
| `GET /api/press/staff/releases/{id}/audit` | StaffAny | `PressStaffFilter(requireController: false)`: any assigned role |

`PressRoute.Needs` (`PressRouteNeeds`) replaced the `NeedsRevision` flag. `PendingApproval` routes (detail, approve,
return and both audits) probe a release HELD for approval; `SettingsVersion` (the PUT) sends the world's canonical
settings at the current version. `PressProbeTargets.CreateAsync` turns approval on through the real staff route
(`PressConformanceWorld.EnableApprovalAsync`): it seeds an approval org, grants it to the author as a second org, and
PUTs settings with the exercise switch OFF and one required override for that org, routed by persona to the new
`PressCaller.Approver`. The main org still publishes directly, so the other targets are unchanged. `FreshFor` makes a
fresh held release per probe, since approve and return mutate it, and re-reads the settings version before each PUT.
`AssertLiveAsync` now covers the approval detail (as the routed approver) and both audits, so a 404 elsewhere is the
door. The matrix expects a real 2xx (`Expect.Ok`) from the allowed caller on every route with a `Needs` and on the staff
reads (the settings GET), and the `Unchecked` expectation is gone: the approver column is asserted for every caller. The
inbox is checked by content, not status (review W-1): the routed approver's inbox lists the probe's freshly held release,
and the inbox of every other participant (citizen, journalist, both PIOs, the other org's PIO) has an empty `pending`
and `isApprover: false`. An unknown-id probe also sends an unknown `approvalId` (S-1).

**Approval and isolation.** Pass one probes every approval route from B and checks that A's approval is still open in A
afterwards. B's approver is not routed to A's approval, though, so pass one alone cannot tell the exercise scope from the
routing. The grant-all pass therefore probes the approver routes as a hostile approver of B whose enrollment names A's
approver persona (`ForeignApproverClientAsync`): A's routing qualifies it, and only the exercise scope refuses. B's
controller PUTting settings that name A's org, or A's approver as a route, gets the unknown-persona 400 and echoes
nothing of A.

The inbox needs its own proof (review CR-001), because its filter is a query over every open request, not an id lookup.
The grant-all pass probes every approver listing as that hostile approver of B. It must answer 200 and name none of A's
pending release, approval id, approval org or "Exercise A". B never turned approval on, so its inbox must also be
structurally empty: no `pending` and `isApprover: false`. Markers alone are not enough, because an inbox query that ignores
the exercise still sets `isApprover` from A's rows. A positive control runs before any cross-exercise probe can touch
A's approval: a hostile approver of A sees A's held release.

`TheApproverInbox_RoutedByRole_ListsNoOtherExercisesApprovals` needs no hostile row. Exercise A routes by role
(`participant`, then `pio`), so B's enrolled participant, or B's PIO, qualifies by routing alone. A's caller of the same
role sees the release first. Then:

- With no approval set up in B, B's inbox is structurally empty with `isApprover: false`, and names nothing of A.
- B's positive control: B routes its own approval org by the same role and holds one release. B's caller then sees
  exactly that release, with `isApprover: true`, and still nothing of A.

It has a SQL twin. Both checks are deterministic in-memory: they don't depend on other tests' rows in a shared database.

**Merged since: story 12 (#1000, `4fe25783`, 12/24).** Its four routes are registered with the audiences
`PressEvaluationEndpoints` maps. Two new audiences cover them:

| Route | Audience | Group |
|---|---|---|
| `GET /api/press/evaluation/releases` | StaffEvaluator | `PressEvaluatorRoleFilter`: evaluator or controller on the exercise, no channel gate |
| `GET /api/press/evaluation/releases/{id}` | StaffEvaluator | same |
| `GET /api/press/evaluation/releases/{id}/revisions/{number}` | StaffEvaluator | same; probes a revised release (`Needs: Revision`) |
| `GET /api/press/disclosure` | Participant | participant session filter + press channel gate, no org grant |

What each suite proves for them:

- **Matrix.** The evaluator and the controller get a real 2xx. Every other session on the exercise gets exactly 403:
  participants, PIOs, the approver, the read-only view and the planner. The org-scope session gets exactly 401, because
  it has no exercise scope. Every participant session reads the disclosure with a 2xx; staff and the read-only view get
  exactly 403, and the org-scope session gets 401. Both arms list every caller and throw on an unknown one.
- **Isolation pass one.** B's evaluator gets the bare 404, identical to unknown, for A's release ids, and B's evaluator
  list names nothing of A. Exercise A configures its disclosure with a marker and A's citizen reads it first, so B's
  disclosure naming none of A is the exercise scope, not an unconfigured default. Every collection probe must not be
  refused at the door, and a collection read must answer a real 2xx, so a 401 or 403 cannot pass for "names nothing".
  A soft-deleted release of A is in the markers. A's evaluator reads it first, as the positive control, and B's evaluator
  gets the bare 404, identical to unknown, on the evaluator detail. That is the `IncludingSoftDeleted` path (XC-010). The
  revisions read's cross-exercise reach is pass one's, against A's revised release: a deleted draft has no revision to
  probe.
- **`TheEvaluatorReadModel_EveryTelemetryRead_ReadsOnlyItsOwnExercise_EvenForRowsNamingItsRelease`** (with a SQL twin).
  The evaluator read model joins telemetry by the row's target id, so B's evaluator never asks for A's ids, and pass one
  cannot reach those reads. Both exercises therefore carry hostile rows naming B's release, one for each target-id read
  of `ReleaseEvaluationService`:

  | Read | Row | Where its marker shows |
  |---|---|---|
  | audit reader | `press_embargo_set` | marker human in `embargo[]` |
  | publish events | `press_release` | marker human in `attribution[]` |
  | signals | `press_crosspost_outcome` | marker `reason` in `crossPost.reason` |
  | signals | `content_schedule_failed` | marker `error` in a refused `embargo[]` entry |
  | views | `article_view` | no marker: `views.sessionViews` must be B's own 2, not 5 |
  | observer views | `system`-kind `article_view` stamped with B's read-only session, in A as well | `views.observerSessionViews` must be B's own 1, not 3 |

  Each forged row has its own acting human, so each marker can arrive only through its own read. For example, the
  publish actor can only appear via `attribution[]`; a refused entry's actor is a separate human. B's evaluator list and
  detail must carry none of A's markers, including the cross-post actor, which is never projected. Each projected
  marker of B must appear, which is the positive control for each read. The observer rows in A stamp B's own read-only
  session, so the session bound alone would admit them, and only the telemetry read's exercise filter keeps them out. A's rows are written after B's, so a "latest wins" read would surface A's row if it leaked. The
  revisions read takes no telemetry, and is checked only for A's markers.
- **The grant-all pass** covers participant-facing release routes, where an org grant could stand in for the scope. The
  evaluator routes have no org grant, so pass one and the telemetry test are their isolation proof.
- **Press-disabled.** The disclosure is participant-facing, so it is covered. Before press goes off, every
  participant-facing read with no target id (the disclosure among them) must answer 2xx, so its 404 afterwards is the
  gate. With press off, the evaluator reads still answer the evaluator 2xx: staff pass the channel gate by design, for
  the AAR.
- **Leak and value scans.** The disclosure is scanned as a citizen and as the author. The evaluator read model is
  staff-world: it carries `actingHumanId` and `approverHumanId` for EVL-010. It is read once, as the evaluator, to prove
  the human-id value scan flags those ids, and is not scanned. That way their absence from every participant, author and
  approval JSON is proven against a scanner known to catch them. The scan also asserts every known human id is at or
  above the 16-character floor, so the floor cannot fail open.

**Approval leak scan.** The approver reviews the approval, so its inbox, detail and decision JSON may carry `approval`,
`version` and the payload's `crossPost`. It is scanned for the staff keys, the approval trail's provenance keys
(`requestedByHumanId`, `actorKind`, `wallClock`, `requestedWallClock`, `routing`, `fingerprint`, `snapshotJson`,
`intentJson`; the author scan gets them too), wall clocks and absolute URLs (review W-2). Every scanned JSON, whether
participant, author or approval, must also carry none of the world's acting-human ids under any key, whether as the whole value or embedded in one
(`HumanIdLeaks`: a case-insensitive substring match, ignoring ids under 16 characters). The world records every human
it seeds or issues a session for: participants, hostile approvers, read-only viewers (`viewer-…`) and staff person ids. The author's
pending and returned views and approval audit get the author rules, plus `timing.crossPost`: an approval-request row
carries the timing the author asked for (`PressApprovalTimingDto`), so it is the author's own request read back. The
staff audit is staff-world by design (it carries `actingHumanId` and the wall clock for the controller) and is not
scanned; the matrix proves only staff reach it.

**The guard's reach (Gate-2 W6).** A verb-less `Map()` gets an `ANY` key, so an unregistered one fails the guard. The
no-exerciseId check reads the CLR name, the bound name (`IFromQueryMetadata`/`IFromRouteMetadata`/`IFromHeaderMetadata`/
`IFromFormMetadata`) on handler parameters, `[AsParameters]` properties and positional-record constructor parameters
(Gate-3 W-1: `record P([FromHeader(Name = "X-Exercise-Id")] string? Scope)` now fails it), and body members recursively,
over every endpoint under the press prefixes. A registry line with the `ANY` key is probed with GET. A raw `HttpContext.Request.Query` read inside a
handler is beyond reflection; that is the guard's stated limit.

**Mutation checks (story 06 and D-15-1, 12/24).** Each was run, seen to fail, and reverted:

- `ReleaseKindDescriptor.DerivesPayloadDocument` set to false (the #1032 funnel derivation off): the D-15-1 test fails,
  because the release page has no document entry.
- The routing check in `PressApprovalService.RoutedAsync` removed: the matrix fails, because a citizen and a journalist
  get the approval detail with 200.
- The press channel gate dropped from the approval group: the press-disabled pass fails, because the inbox and detail
  answer 200.
- The exercise filter dropped from the approval trail read and the routed item lookup: the grant-all pass fails (500
  "names an outlet outside its exercise", not the bare 404). Pass one stays green, which is why the hostile approver
  exists.
- The settings org-persona lookup unfiltered: isolation fails, because B's PUT naming A's org answers 200.

Review folds (12/24). These three survived `0884df69`; each now fails a suite and was reverted:

- M1, the inbox routing filter (`identity.Qualifies`) removed: the matrix fails, because unrouted participants get
  non-empty inboxes with `isApprover: true`.
- M3, `requestedByHumanId` added to `PressApprovalSummaryDto`: the leak scan fails twice over, on the provenance key
  and on the author's human id as a value, in the approver inbox and the approver detail.
- M6, `IgnoreQueryFilters` on the inbox's request query, its latest-row subquery and the drafts lookup: both the
  role-routed inbox test and the grant-all pass fail, because B's inbox names A's release, its approval id and
  "Exercise A".

Second review folds (12/24). These survived `2b455282` in-memory, and the SQL run killed them only through other tests'
rows in the shared database. Each now fails in-memory and was reverted:

- M6b, `IgnoreQueryFilters` on the inbox's request query only (the drafts lookup still scoped, so no marker of A
  reaches the body): the role-routed test and the grant-all pass fail on B's `isApprover: true` with no approval set up.
- N1, `RoutesInEffectAsync` reading the settings row unscoped: the role-routed test fails, because A's role route makes
  B's caller an approver (`isApprover: true`). The grant-all pass also failed in that run, but it depends on which
  exercise's settings row is newest, so the role-routed test (a fresh host per run) is the deterministic killer.
- N2b, the acting-human id embedded in every person display name ("Name (human-…)", `PressApprovalService.Person`): the
  leak scan fails on the embedded id, for example at `$[0].by.displayName` in the author audits.

**Mutation checks (story 12, 12/24).** Each was run, seen to fail in-memory, and reverted:

- E1, `PressEvaluatorRoleFilter` admitting any authenticated session: the matrix fails, because a citizen and a
  journalist get the evaluator list with 200 instead of 403.
- E2, `IgnoreQueryFilters` on the telemetry read in `TelemetryReleaseAuditReader`: the evaluator telemetry test fails,
  because B's evaluator list carries exercise A's forged row.
- E3, `IgnoreQueryFilters` on the Wire Room read in `WireRoomPressDisclosureSource`: isolation pass one fails, because B's
  disclosure names A's exercise id and "Exercise A".

Review folds of `a939ac08` (12/24). M7 and M8 had survived conformance; now every mutation below fails in-memory, and
each was reverted:

- M7, `IgnoreQueryFilters` on the `article_view` count: the telemetry test fails on `views.sessionViews`.
- M8, `IgnoreQueryFilters` on the publish-event read: the telemetry test fails on A's marker human in `attribution[]`.
- M9, `IgnoreQueryFilters` on the signals read: the telemetry test fails on A's cross-post reason, and on the acting
  human of A's refused-schedule entry.
- SD, the evaluator's `Releases()` read moved off `IncludingSoftDeleted` to a bare `IgnoreQueryFilters()` (no exercise
  predicate): isolation pass one fails, because B's evaluator list names A's releases. The same holds with the predicate
  removed from `PulseDbContext.IncludingSoftDeleted` itself.

Final review folds of `a3d50250` (12/24). Both survivors now fail in-memory, and both were reverted:

- MP, the publish read dropping `press_release`: the telemetry test fails, because B's publish actor's positive control
  is missing. Before the fold, the shared actor arrived through the refused entry instead.
- MO, `IgnoreQueryFilters` on the observer-candidates read: the telemetry test fails, because `observerSessionViews` is
  3, not B's own 1.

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

**Defect D-15-1 (functional, not isolation), fixed.** Found 12/23: a citizen could not download a published release's
PDF. The PIO's document lived only in `payload.document { mediaId }`, so the participant permalink's `media[]` had no
`document` entry and no signed URL, and story 09's `AttachmentBlock` rendered "PDF not available". #1032 (merged 12/24)
derives the attachment row in the funnel (`IContentKindDescriptor.DerivesPayloadDocument`). The test
`ACitizenReadingThePublishedRelease_GetsASignedAttachmentUrl_ThatDownloadsAsAnAttachment` is un-skipped and passes,
in-memory and on SQL (`PressConformanceSqlTests.Hostile_…`), and is mutation-checked against the derivation.

**SQL coverage.** `PressConformanceSqlTests` re-runs the isolation, authorization, leak, portal-row and D-15-1 attachment bodies on the real
SQL provider: Testcontainers in CI, and LocalDB locally via `PULSE_TEST_SQL_CONNECTION`.

## Implementation notes (frontend safety suites)

### Frontend safety suites, first round (#751)
Vitest only, no production code changed. Covers the surfaces on `main`: composer (07/08), wire,
newsroom and release page (09), the approval gate (10), revise and previous versions (11), console
release editor (13) and, for the import gate only, console approval settings (14). Story 10 added
no staff screen. The story stays In Progress: the Playwright bench and e2e are not built (the backend suites
are above).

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
