# Story: Staff self-service — edit my own display name

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** In Review
**Requirements:** COR-010, COR-018, COR-077  ·  **Design decisions:** D-884-2 (story 29); D-886-1..4 below (Tom, 2026-12-15)  ·  **Issue:** #886
**Stack:** fullstack  ·  **Review tier:** Tier-2 (isolation)  ·  **Wave:** A2 follow-up
**Requested by:** Tom, 2026-12-14  ·  **Follows:** 29 (#884 edit person details)

## Context
After #884 an org admin can correct anyone's display name from **People**, but a planner, controller or
evaluator cannot correct their own. D-884-2 took self-service out of #884 because it needs a route open to
every staff role, role-matrix rows and account-menu UI. This story adds them.

Before this story the staff header showed no name at all: the session projection (`SessionDto`) carries none, so
the identity badge read "PLANNER" with an empty cell (`controllerIdentity.ts`, "There is no person NAME yet"). The
name now comes from the person's own profile. Staff world only.

## Acceptance Criteria
- [x] **Edit my name.** Given a staff session of any staff role (planner, controller, evaluator, or an org admin at
  org scope), when they `PATCH /api/staff/me { displayName }`, then the trimmed name (required, at most
  `Person.MaxDisplayNameLength` = 200, the same rule and `invalid-display-name` code as the invite and #884, now
  one shared `OrgInviteService.NormalizeDisplayName`) is written to their `Person` **and** its `StaffUser` facet,
  with one `org.person.display-name-changed` org-audit event (actor = subject, payload `selfService: true`, no
  name) in the same transaction. The answer is the new profile. Nothing is revoked; the session stays live.
- [x] **Read my profile.** `GET /api/staff/me` returns `{ displayName, dynamisLinked }` for the caller's own person.
- [x] **Own person only (isolation).** Neither route takes a person id. The person is the session's own
  (`StaffCaller.StaffUserId`, the facet's shared key) bounded by `InOrganization(caller's organization)`; any id in
  the body is ignored. Another person, in this organization or another, is never touched.
- [x] **Role matrix.** `PATCH /api/staff/me` is a `StaffWorld` row (org admin, planner, controller, lead
  controller, evaluator allowed; participant, PIO, read-only refused). Both routes are on the org-scope sweep
  allow-list (the caller's own data). Participant and read-only sessions get **401**, like every staff route
  (D-886-4).
- [x] **Validation.** Blank, whitespace-only or over-200 names are `400 invalid-display-name`; a body with no
  `displayName` is `400 invalid-request`. The same name (after trimming) is a no-op: nothing written or audited, the
  profile returned.
- [x] **Disabled or deleted (D-886-3).** If the person was disabled or deleted after the session was resolved, the
  change is refused (`403`) with nothing written.
- [x] **Dynamis note.** For a staff record linked to the Dynamis identity provider (facet subject other than its own
  `pulse|{id:N}`), `dynamisLinked` is `true` and the dialog says, as visible text, that the next Dynamis sign-in may
  replace the name in exports. The behaviour itself is unchanged (story 29 technical notes).
- [x] **UI (D-886-2).** Every staff screen's header has an account button showing the person's name (icon only in
  tablet portrait; the accessible name always carries the name) with a menu holding **Edit my name**. The dialog
  is prefilled and focused; Save is disabled until the name changes. Errors appear in `role="alert"` with an icon
  and words, never colour alone; the field is marked invalid, described by the message and focused. Success is
  announced in a polite status region and focus returns to the account button.
- [x] **No reload (D-886-1).** The account button and the identity badge ("PLANNER · Jane Doe", through
  `useControllerIdentity().callSign`) show the new name at once: the PATCH answer is written into the React Query
  entry `['staff','me', actingHumanId]`.
- [x] Telemetry (XC-004): org-level change, so an `OrgAuditEvent` through `StaffChangeRecorder`'s org overload in the
  same unit of work; no `TelemetryEvent` (no exercise is touched, the same call as #884).
- [x] Two worlds (D0 §2): COBRA dialog components, FontAwesome icons, MUI 9 `sx`-only. Staff screens only; the
  route refuses every participant-world session.
- [x] Accessibility (NFR-001): WCAG 2.1 AA; labelled field, keyboard-operable menu (`aria-haspopup="menu"`),
  errors never colour-only.
- [x] User guide: `docs/guide/planner-guide.md` (new "Changing your own name" section and the role table),
  `getting-started.md` and `controller-guide.md` (staff header) updated in the same PR. No migration; no ops change.

## Decisions (Tom, 2026-12-15: "Yes, all four")
- **D-886-1 Where the UI gets the name: decided, a new own-profile route.** `GET` / `PATCH /api/staff/me`, cached
  with React Query; the frozen `SessionDto` (login, refresh and session contracts) stays unchanged.
- **D-886-2 Account menu: decided, a new header button.** There was no account menu (the header had only **Sign
  out**). A new button beside **Sign out** shows the name and opens a menu with **Edit my name**; **Sign out** stays
  where it is. The identity badge shows the name through `callSign`, as `controllerIdentity.ts` anticipated, so the
  console chrome and composer origin line show it too.
- **D-886-3 Locking: decided, no person-row lock.** `PersonSessionLock` serializes a session mint against a change
  that sweeps sessions. A display name is not read by the mint's conditional lock (password hash, email, disable,
  org-admin grant) and sweeps nothing, so a name change takes no part in that protocol. The current name is read
  and compared **ordinally in C#** (the database collation is case-insensitive, so a SQL comparison would swallow a
  case-only correction; found by the Sonnet review). A real change is written by one conditional
  `UPDATE … WHERE Id = @me AND DisabledAt IS NULL AND DeletedAt IS NULL`: a disable or delete that committed first
  matches nothing (403); one in flight holds the row, so this waits and then matches nothing. The update's own row
  lock is held to commit, so the facet write and the audit land with it or not at all. A deadlock (for example against an org admin's edit of the same person) is retried once, then
  `409 concurrent-change`.
- **D-886-4 Participant and read-only sessions: decided, 401.** They resolve no staff caller, as on every other
  staff route (`StaffWorldSessionFilter`, `OrgAdminAuthorizationFilter`); the role matrix treats 401 and 403 alike as
  refused.

## Out of Scope
Email or password self-service (the email is the sign-in name, D-884-1); avatars (story 23); a name on the session
projection; participant-world profiles.

## Technical Notes
- Backend: `Features/Org/PeopleDirectory/StaffProfileService.cs` (new), mapped in `OrgPeopleEndpoints`
  (`StaffProfileRoute = "/api/staff/me"`, registered in `AddOrgPeople`, so no `Program.cs` change). DTOs
  `StaffProfileDto` / `UpdateStaffProfileRequest` in `OrgPeopleDtos.cs`. The name rule is shared:
  `OrgInviteService.NormalizeDisplayName`, used by the invite, the admin edit and this route. Not on
  `PersonIdRoutes` (takes no id).
- Follow-up #899 (code review S-004, not in scope): the shared name rule accepts control, zero-width and bidi-override
  characters, so a name can be invisible or mirrored. A fix belongs in `OrgInviteService.NormalizeDisplayName` for
  the invite, the admin edit and this route together.
- A person with no `Person` row of their own (a legacy staff facet that predates story 16) gets `403` from both
  routes; every facet created since story 16 shares its person's key.
- Frontend: `features/staffAccount/` (`services/staffProfileService.ts`, `hooks/useStaffProfile.ts`,
  `components/StaffAccountMenu.tsx`, `components/EditMyNameDialog.tsx`, `components/editMyNameText.ts`), mounted in
  `features/staffShell/components/StaffHeader.tsx` (both layouts). `controllerIdentity.ts` sets `callSign` from
  `useStaffDisplayName()`, which reads the query client optionally (no provider means `''`, the old role-only
  label), so suites and surfaces without a `QueryClientProvider` are unaffected. Signing out clears the query cache
  (`endSession`).
- No migration.

## Dependencies
16, 19, 29 (shipped).

## Tests
- `StaffProfileTests` (Docker, real SQL, through the real pipeline):
  - `EveryStaffRole_ChangesItsOwnName_OnThePersonAndTheFacet_Audited_AndStaysSignedIn` (planner, controller,
    evaluator, org admin; ACs Edit my name, Read my profile, Telemetry)
  - `InvalidNames_AreA400_AMissingNameIsInvalidRequest_AndANoOpWritesNothing` (AC Validation)
  - `ACaseOnlyCorrection_IsARealChange_WrittenAndAudited` (AC Validation: a case-only change is a change)
  - `TheRoute_OnlyEverTouchesTheCallersOwnPerson_AnIdInTheBodyIsIgnored` (AC Own person only)
  - `ADisabledOrDeletedPerson_IsRefused_AndNothingIsWritten` (AC Disabled or deleted)
  - `DynamisLinked_IsTrueForAProviderSubject_AndFalseForAPulseLocalOne` (AC Dynamis note)
  - `NoSession_Is401`
- `RoleMatrixTests` row `PATCH /api/staff/me` = `StaffWorld` (AC Role matrix); `OrgScopeRouteSweepTests`
  allow-list entries for both routes.
- RTL: `features/staffAccount/components/StaffAccountMenu.test.tsx` (ACs UI, No reload, Accessibility, Dynamis
  note), `services/staffProfileService.test.ts`, and `StaffHeader.sessionIdentity.test.tsx` "shows the signed-in
  person's name beside the role" (badge "PLANNER · Jane Doe").
