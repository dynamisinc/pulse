# Story: Org sign-in page (email + password, org choice, lands org admins on Exercise Management)

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** In Review (all ACs built; #835 signin-polish PR)
**Requirements:** COR-077, COR-074, COR-076  ·  **Design decisions:** ADMIN-IDENTITY-MODEL §1.2  ·  **Issue:** #835
**Stack:** fullstack (frontend page + one backend change)  ·  **Review tier:** Tier-2 (authentication path)  ·  **Wave:** A1 follow-up, ahead of A2  ·  **Priority:** High (Jonathan, 2026-11-06)

## Context
Story 15 built the backend for an org-scope staff session, but explicitly left the sign-in form out of scope as
"real follow-on frontend work, tracked here as a named gap" (see its Out of Scope). Nothing sends the org
sign-in request today: `staffSignInService.ts` declares `StaffOrgSignInCredentials` with the note "Types only: no
UI sends this yet".

As a result, **no one can reach an org-admin session from a screen**. The only staff sign-in page,
`/staff/login` on an exercise's address, sends the exercise-bound request. An org admin, who is enrolled as a
planner by the bootstrap seam, gets a **planner** session. Since `createExercise` is `orgAdmin`-only, the
**Create exercise** form on Exercise Management never appears. The user guide lists the org sign-in page as
"Not yet on a screen".

This story is that page. It is enough on its own to test exercise creation on UAT: the backend already accepts
an email-and-password sign-in on any host. The shared console address (`console.<domain>/o/{slug}`) is story 28.

Staff world (COBRA).

## Acceptance Criteria
- [x] **Sign in by email.** On the staff sign-in page, a staff member can sign in with **email and password**.
      The page sends `POST /api/auth/staff/login {email, password}` (no `exerciseId`), and an `orgSlug` when
      one is known (see below).
- [x] **Org admins land on Exercise Management.** When the response is an org-scope session
      (`scope: 'org'`, `role: 'orgAdmin'`, `exerciseId: null`), the session is stored like any staff session
      and the user lands on Exercise Management with the **Create exercise** form available. This holds even
      when the organization has no exercises.
- [x] **Everyone else lands on their exercise.** A non-org-admin gets their most recently used staff enrollment,
      as the backend already decides, and lands on that role's home screen.
- [x] **Choose an organization.** When the response is `200 {choose:[{slug, orgName}], choiceToken}`, the page
      lists the organizations and posts `POST /api/auth/staff/login/choose {choiceToken, orgSlug}` for the one
      picked. The page says the choice expires (2 minutes), and an expired or used token sends the user back to
      the sign-in form with a plain message.
- [x] **Org address.** `/o/{slug}` (on whichever host serves the staff console) pre-fills the org and sends
      `orgSlug`, so a bookmarked org address skips the choice.
- [x] **Exercise address implies the org.** Signing in on an exercise's address takes the org from that
      exercise (design §1.2: "When staff sign in on an exercise host, the org comes from that exercise, so it
      works like a slug"). Backend: when the org-shape request has no `orgSlug` and arrives on a host that
      resolves to an exercise, use that exercise's organization. *(Built: `OrgStaffLoginService`
      `LoginInOrganizationAsync`; see decision 1.)*
- [x] **Uniform failures.** Every refusal shows the same message ("That email and password don't match, or
      your account is locked."), whatever the cause. No message reveals whether an email or org exists.
- [x] **Existing sign-ins keep working.** Allowlist (break-glass) logins sign in through this page, with the
      allowlist username in the email field, as the backend already accepts. The old username + secret,
      exercise-bound path stays reachable until it is retired, or this page replaces it with no loss.
- [x] **Switching into an exercise.** From an org-scope session, the exercise switcher enters one of the
      person's own enrollments via `POST /api/staff/active-exercise`. Leaving returns them to org scope.
      *(Built: the header badge; "Back to organization" posts `POST /api/staff/org-scope`; see decisions 2-3.)*
- [x] Two worlds (D0 §2): COBRA components (`@/theme/styledComponents`), desktop-first, FontAwesome only, MUI 9
      `sx`-only; never confusable with a participant view.
- [x] Accessibility (NFR-001): WCAG 2.1 AA; keyboard-operable; errors and the org list announced via a live
      region; nothing conveyed by color alone.
- [x] Security: auth routes stay `Cache-Control: no-store` (story 26). The password field uses
      `autocomplete="current-password"`, and the email field `autocomplete="username"`.
- [x] User guide: `docs/guide/getting-started.md` "Signing in to your organization" is updated (remove "Not yet
      on a screen"), as is `planner-guide.md` "Creating an exercise", plus the screenshot list in
      `tools/guide-screenshots`.

### Decisions (Tom, 2026-12-15; signin-polish)
1. **Host-implied org also picks the landing exercise.** With no `orgSlug`, a host that resolves to an exercise
   scopes the sign-in to that exercise's organization (it works like a slug). A non-org-admin who holds a staff
   enrollment in THAT exercise lands on it; otherwise the most recently used enrollment, as before. Org admins still
   land at org scope. Accepted UAT effect: UAT's API host resolves the UAT exercise for every request, so slugless
   email sign-ins on UAT scope to its org; a person of another org uses `/o/{slug}` until #836.
2. **Returning to org scope** is a new `POST /api/staff/org-scope`, re-checking the org-admin grant under the
   person-row lock (`PersonSessionLock.LockIfAuthorizedAsync`, `requireOrgAdmin`). The live `isOrgAdmin` flag the
   console needs to offer it from inside an exercise is served by `GET /api/staff/org-scope`, not by the frozen
   session shape (`SessionDto` is unchanged).
3. **The header badge is the switcher.** At org scope it is always a menu of the person's enrollments (even one);
   inside an exercise an org admin's menu also has **Back to organization**. Both keep the #859 full-page reload.
4. **Sign-out** returns to `/o/{slug}` when the session was signed in there (a tab-scoped stored slug; org-choice
   picks are not stored), otherwise to `/staff/login`.
5. **Exercise-bound form errors.** The 401/403 split stays (a 403 is reachable only with verified credentials). The
   form no longer echoes the server's text for statuses other than 400: a 429 has fixed "too many attempts" copy
   and anything else the generic message.

## Out of Scope
- The shared staff console address `console.<domain>` and its infrastructure (story 28, #836).
- Password reset and invites (stories 20 and 21).
- The timing and lockout hardening in #602 and #662 (deferred to 2027; see Dependencies).

## Technical Notes
- Frontend: `src/frontend/src/features/login/pages/StaffSignInPage.tsx` and
  `src/frontend/src/features/login/services/staffSignInService.ts`. The request and response types already
  exist (`StaffOrgSignInCredentials`, `StaffOrgChoiceResponse`, `isStaffOrgChoiceResponse`).
- Session handling already accepts org scope: `core/auth/roles.ts` `isSessionRole(scope, role)`, and
  `sessionResolver.ts`. `RoleAwareEntry` routes `orgAdmin` to Exercise Management.
- Backend: `Features/Identity/Staff/OrgStaffLoginService.cs` (`LoginAsync`, `ChooseAsync`,
  `LoginByAllowlistAsync`) for the host-implied org, and `StaffAssignmentService` + `StaffAuthEndpoints` for the
  return to org scope (decision 2). Backend contract:
  - **Host-implied org.** `OrgStaffLoginService.LoginAsync(request, remoteIp, hostExerciseId, ct)`; the endpoint
    passes `HttpContext.GetHostResolvedExerciseId()`. No `orgSlug` + a resolved host: the host exercise's
    organization is read by id (an `org-scope-exempt(ResolutionRoot)` site) and the sign-in takes the slug path keyed
    on that organization id (one candidate, never an org choice; a person of another organization gets the uniform
    401). An explicit `orgSlug` always wins; an unresolved host (or one whose exercise is gone) keeps the slugless
    email-first path. The read happens inside the fixed PBKDF2 padding and `WaitForFloorAsync`. Landing: inside
    `MintAsync`, under the person lock, a non-org-admin with an active staff enrollment in the host exercise mints on
    it, otherwise on the most recently used enrollment; an org admin still mints org scope.
  - **`GET /api/staff/org-scope`** → `200 {"isOrgAdmin": bool}`: a live read of the caller's `Person.OrgRole`
    (and not disabled) in their own organization; `401` without a staff session.
  - **`POST /api/staff/org-scope`** (no body) → `204` when the session is now (or already was) at org scope;
    `401` without a live staff session (or a revoked one); `403 {"error":"not-org-admin"}` without the live
    org-admin grant (a planner, a demoted or a disabled org admin). Under the caller's person-row lock
    (`LockIfAuthorizedAsync(..., requireOrgAdmin: true)`) the session row is set to `ExerciseId = null`,
    `Role = orgAdmin`, with one `OrgAuditEvent` (`org.scope.return`, `success`, `ExerciseId` = the exercise left)
    in the same unit of work; the session's hub connections are cut afterwards, as for a switch. The session token
    is unchanged (no re-issue); the client reloads.
  - Both routes sit behind `StaffWorldSessionFilter` (a participant or read-only session is refused 401), like
    `POST /api/staff/active-exercise`. Pinned in `RoleMatrixTests` (`POST`: org admin only) and the
    `OrgScopeRouteSweepTests` allowlist (both verbs).
- Staff tokens are tab-scoped (`sessionStorage`), so one tab is one staff sign-in, as today.

## Dependencies
- Story 15 backend (org sign-in API): built on `main`. Story 16 (#572) and story 17 (#573): closed.
- **#602 and #662 (deferred to 2027):** their side channels stay latent while no one has a Pulse password.
  Allowlist sign-ins are not affected. They **must land before invites (#575) or password resets (#576)
  ship**, because that is when Pulse passwords appear and the timing differences become exploitable.

## Tests
- RTL: email sign-in, org-scope landing with the Create form visible, org choice (pick, expiry, reuse),
  `/o/{slug}` pre-fill, uniform error, allowlist username accepted.
- Backend: host-implied org (exercise host → its org, landing on the host exercise when enrolled there, else the
  most recently used; explicit slug beats the host; unresolved or unknown host → unchanged slugless behaviour; a
  person of another organization on an exercise host → the uniform 401): `OrgStaffLoginHostImpliedTests`,
  `StaffOrgScopeHttpTests.SluglessSignIn_OnAnExerciseHost_IsScopedToItsOrganization_AndLandsOnTheHostExercise`.
- Backend: return to org scope and the live flag: `StaffOrgScopeReturnTests` (incl. the mutation guard
  `OrgScopeReturn_RequiresOrgAdminUnderTheLock_APlannerIsForbidden_AndTheSessionIsUnchanged`),
  `StaffOrgScopeHttpTests`, `StaffOrgScopeDtoTests`.
- e2e (UAT smoke): an org admin signs in on the UAT address and creates an exercise.

## Implementation Notes
- `StaffSignInPage` opens on email + password (`staffOrgSignIn`), with `orgSlug` from the `/o/:slug` route.
  The exercise-bound username + secret form stays behind "Use a username and secret instead".
- Every HTTP refusal of the email form shows the one uniform message; only a missing response (network) differs.
- Backend (#835): **Exercise address implies the org** is built in `OrgStaffLoginService` (see Technical Notes), and
  the return to org scope is `POST /api/staff/org-scope` with the live flag on `GET /api/staff/org-scope`.
- Frontend (#835): the header exercise badge is the switcher (decision 3); sign-out returns to `/o/{slug}` through the
  stored-slug seam `core/auth/staffSignInSlug.ts`, written by the shared `completeSignIn` for every staff sign-in
  (decision 4). `staff-sign-in.png` was re-captured and `org-sign-in.png` captured in #898.
