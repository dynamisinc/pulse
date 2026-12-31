# Feature: Identity, auth & roles

**Epic:** E1 — Platform Core & Exercise Isolation  ·  **Phase:** 1  ·  **Feature ref:** F1.2
**World:** platform/foundation  ·  **Issue:** #39

## Summary
Who can do what, and how they get in: the role set, exercise-provisioned named accounts for active
participants, the shared read-only credential for the "hundred passive participants," the hybrid
identity model (federated staff, Pulse-native participants), and post-as-organization with per-human
attribution. Identity providers stay behind an interface — Entra/SSO is a future direction.

## Requirements covered
COR-010, COR-011, COR-012, COR-013, COR-014, COR-015, COR-016, COR-017, COR-018 (with NFR-009 abuse
resistance and XC-004 attribution), COR-077 (org-level authentication, new — story 15).

**COR-018 is split across two stories.** Story 10 delivers the **provisioning-time, single-persona,
ops-endpoint** half of story 09's first AC (Complete, #342) — relocated in from `login/07` (see
Dependencies below). Story 09 still owns the rest: multi-persona grants, the live staff-console action
path, per-human attribution behind a shared handle, concurrent multi-human operation, and the
participant-facing switcher (Not Started, #66) — see story 09's own boundary note.

## Design references
Master §3 scope decision 6 (hybrid identity), decision 6/COR-011 (no fake-signup theater). D0
non-negotiables (staff vs participant worlds).

## Stories
| # | Story | Requirement(s) | Status | Issue |
|---|-------|----------------|--------|-------|
| 01 | Role set (Participant/PIO/Controller/Evaluator/Planner/OrgAdmin) | COR-010 | In Progress | #58 |
| 02 | Named participant accounts (provisioned, no self-signup) | COR-011 | Complete | #59 |
| 03 | Short-lived exercise-bound sessions | COR-012 | Complete | #60 |
| 04 | Evaluator read-everything, write-nothing | COR-013 | Not Started | #61 |
| 05 | Hybrid identity model behind a provider interface | COR-014 | Complete | #62 |
| 06 | Shared read-only access (view-only session) | COR-015 | Complete | #63 |
| 07 | Shared-credential lifecycle (rotate/revoke/lockout) | COR-016 | Complete | #64 |
| 08 | Participant admin panel (login triage) | COR-017 | Not Started (partly taken up by [`easy-login`](../easy-login/feature.md); see the story's scope update) | #65 |
| 09 | Organization-account operation (post-as-org, attribution) | COR-018 | Not Started | #66 |
| 10 | Participant persona binding (provision a participant account with a posting persona) | COR-018, SOC-001, SOC-003 (consumed), COR-011 | Complete | #342 |
| 11 | Default-deny session gate + pre-auth allowlist + SignalR hub (Wave 1) | COR-012 (+COR-001, COR-008, COR-015) | Not Started | #361 |
| 12 | `POST /api/posts` derives identity server-side, never from the body | COR-018 (+COR-001, NFR-009) | Not Started | #366 |
| 13 | `POST /api/telemetry` server-stamps `exerciseId` from session scope | XC-004 (+COR-001) | Not Started | #362 |
| 14 | Anonymous-access regression suite | COR-012 (+COR-001) | Not Started | #367 |
| 15 | Org-level authentication for OrgAdmin (session with no exercise scope) | COR-077 (new) | Not Started | — |
| 16 | Person, StaffUser facet and Enrollments (replaces StaffAssignment) — A1, Tier-2 | COR-010, COR-011, COR-012, COR-014, COR-077 | Not Started | #572 |
| 17 | Role-matrix enforcement + route x role matrix test (#377/#481/#61) — A1, Tier-2 | COR-010, COR-013 | Not Started | #573 |
| 18 | Forwarded headers for the per-IP limiter (#480) — A1, Tier-2 | NFR-009, COR-012 | In Review | #480 |
| 19 | Org directory (people list, org-admin grants) — A2 | COR-010, COR-077, COR-017 | Not Started | #574 |
| 20 | Staff invite and assign to exercises — A2, Tier-2 | COR-010, COR-011, COR-077 | Not Started | #575 |
| 21 | Password reset flows (CredentialToken, forgot, admin reset, temp password, policy) — A2, Tier-2 | COR-011, COR-017, COR-012, NFR-009 | Not Started | #576 |
| 22 | Per-exercise sign-in methods — A2 | COR-011, COR-017, COR-015 | Not Started | #577 |
| 23 | Avatars (participant self-upload, staff set, moderation) — A2, Tier-2 | COR-017, SOC-001, COR-024, NFR-004 | Not Started | #578 |
| 24 | Image re-encode and EXIF strip (SkiaSharp) — A2, Tier-2 | NFR-004, NFR-009 | Not Started | #579 |
| 25 | Audit refused attribution attempts (#389) — A5 | COR-018, XC-004, NFR-009 | Not Started | #389 |
| 26 | Cache-Control: no-store on auth routes (#485) — A5 | NFR-009, COR-012 | Not Started | #485 |
| 27 | Org sign-in page (email + password, org choice, lands org admins on Exercise Management) — priority, Tier-2 | COR-077, COR-074, COR-076 | Not Started | #835 |
| 28 | Staff console host (`console.<domain>` with `/o/{slug}`: config, DNS, hosting, UAT) — priority, Tier-2 | COR-077, COR-008, COR-009 | Not Started | #836 |
| 31 | [Staff self-service: edit my own display name](31-edit-my-name.md) — A2 follow-up, Tier-2 | COR-010, COR-018, COR-077 | In Review | #886 |
| 32 | [Staff sign-in with a work account](32-work-account-sign-in.md), Tier-2 | COR-010, COR-018 | In Review | |
| 33 | [Waiting for access after a work account sign-in](33-waiting-for-access.md), Tier-2 | COR-010, COR-018 | In Review | |

## Dependencies

**Story 10 (#342) was relocated in from `login/07`.** It was built and Tier-2 reviewed under the
`login` feature because the gap surfaced during that feature's UAT rollout, but its requirements
(COR-018, SOC-001/SOC-003) belong here, not to `login`'s sign-in scope (COR-011/012/014/015). It extends
`login/05`'s bootstrap slice in place (additive edit, not a fork) and is a downstream consumer of that
feature's seam — see `docs/features/login/feature.md`'s note and story 10's own "Why this story lives
here" section for the full trail in both directions.

Exercise-isolation (session→exercise scoping, COR-001/008); telemetry (XC-004) for attribution. The
identity provider stays behind an interface (COR-014).

**The Organization tenant tier (`exercise-isolation/11`) — deferred to multi-customer go-live.** The customer
`Organization` that *owns* named accounts (story 02) and staff/`StaffAssignment` (story 05) is
designed-but-deferred — built in a dedicated wave gated on multi-customer go-live (Option B,
`exercise-isolation/11-organization-tenant-boundary.md`). B2 scopes accounts to an **exercise**
and staff to **exercises** (via `StaffAssignment`), not to a customer org — sufficient for participant
isolation, but staff/planner access is not customer-scoped until story 11 lands. This is the platform tenant,
**distinct** from story 09's in-fiction org-account (COR-018).

**Phase B2 backend build (`docs/BACKEND_ROADMAP.md` §4) — builds on B0.** The `Pulse.WebApi` host,
`PulseDbContext`, the `IExerciseContext`/`ExerciseContext` scope seam, `AddExerciseScoping`, and the
`Features/*` minimal-API endpoint pattern all landed in **Phase B0** (`backend-host`, merged). B2 adds the
real identity tier on top: stories **03** (session hinge — `/session`, refresh, binding, scope
population; `fullstack`, flips `sessionResolver`), **02** (named accounts + import + participant login;
`fullstack`), **05** (`IIdentityProvider` + `StaffUser`/`StaffAssignment` + staff login + active-exercise;
`backend`, **Tier-2**), **06** (shared read-only credential + view-only session; `backend`, **Tier-2**), and **07**
(shared-credential lifecycle; `backend`, **Tier-2**). New B2 scoped entities (`Account`,
`SharedCredential`) **extend** `PulseDbContext` via the create-then-extend pattern — they do not stand up
a second context. **`StaffUser`/`StaffAssignment` are deliberately NOT `IExerciseScoped`** (cross-exercise
by design, COR-005 — see implementation.md). Stories **01** (roles) and **04** (evaluator read-only) keep
their prior scope; stories **08** (participant admin, COR-017) and **09** (org-account, COR-018) are
**deferred out of the B2 slice**.

**Stories 11–14 — the unbuilt half of COR-012, split four ways (#359).** Story 03 built the session
*model* (issuance/refresh/`GET /api/session`); it never enforced that a live session is *required*
before any other endpoint honors a request — every endpoint gated only on "is a scope resolved,"
which `ExerciseResolutionMiddleware`'s anonymous host resolution (`exercise-isolation/08`)
satisfies for free. Confirmed live against UAT: `GET /api/personas`, `GET /api/feed`, and
`POST /api/posts` all succeeded with zero credentials presented, and an unauthenticated
`/hubs/exercise` connection received a live post frame. What was originally scoped as a single
three-wave story (`11-api-session-enforcement.md`, #361) is now four stories, one per file per the
one-story-per-file convention: **11** is the composition-root default-deny gate + the 11-route
pre-auth allowlist + the SignalR hub (still #361); **12** is `POST /api/posts` server-side
attribution (COR-018, new #366); **13** is `POST /api/telemetry`'s `exerciseId`/actor
scope-authority (previously tracked standalone as #362, folded in here and retitled); **14** is the
anonymous-401 regression suite that would have caught this (new #367). See each story's own file
for the full analysis; story 11's file carries the correction it adds to story 03's `#60` AC
record.

**Story 15 (COR-077, new) closes an authentication gap `exercise-lifecycle-admin/03`'s OrgAdmin surface
family surfaced but does not own.** `StaffLoginService.LoginAsync` (this feature's story 05) requires a
`StaffAssignment` on a specific `Exercise`; an organization with zero exercises therefore has no path to an
`orgAdmin` session at all — the role whose own job includes creating the org's first exercise (COR-074)
cannot authenticate until one exists. Story 15 owns the fix (the login funnel + the `Session`/
`SessionIssueRequest`/`AuthenticatedSession` exercise-scope representation); `exercise-lifecycle-admin/03`
is the consumer, not the owner, of that fix. See story 15's own "Why this story lives here" section.

**Easy participant login (2026-10-13) extends this feature without editing its Complete stories.** Personal
links, the exercise day word, the staff roster and the card sheet are built in
[`docs/features/easy-login/`](../easy-login/feature.md) on top of stories 02 (accounts), 03 (sessions) and 11
(the pre-auth allowlist). It also takes up part of story 08 (COR-017); see that story's scope update.

## Design notes
Foundation, spanning staff and participant worlds. Read-only sessions still get an ephemeral identity
so telemetry can count views/reach without per-user provisioning (COR-015). The shared credential is
an internet-facing secret and is treated as such (COR-016/NFR-009). Fake sign-up UI is omitted
normatively — phishing-pattern optics on a government training site (COR-011).

## Scope update 2026-10-16 (ADMIN-IDENTITY-MODEL)

Source: [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) (Tier-2 signed off 2026-10-16). Stories **01, 04, 05, 08, 15** are amended with scope-update sections (roles become `Person.OrgRole` + per-`Enrollment` role; evaluator write-nothing proved by the matrix; chained Pulse/Dynamis provider; admin panel becomes people/roster scope; org-scope session, org slug and org choice). Stories **02, 03, 10, 12** carry amendment notes only (their readers move to `Enrollment`; ACs unchanged). New stories 16-26 are cut by wave in the design doc §10. A1 stories need orchestrator clearance first for the EF migration, `Program.cs`, `App.tsx` / `staffRouteRegistry.tsx` and frozen-type changes (`Session`, `ExerciseRole`, `StaffAssignment` -> `Enrollment`, staff login request).
