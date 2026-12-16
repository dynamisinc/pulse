# Story: Password reset flows (CredentialToken, forgot, admin reset, temporary password)

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** In Review (all ACs built across #665, #668 and the #576 signin-polish PR; participant account lockout is story 07)
**Requirements:** COR-011, COR-017, COR-012, NFR-009  ·  **Design decisions:** ADMIN-IDENTITY-MODEL §3.2, §3.3, §3.4  ·  **Issue:** #576
**Stack:** fullstack  ·  **Review tier:** Tier-2 (security)  ·  **Wave:** A2

## Context
Staff and participants need to recover access without Dynamis support ([`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §3.2, §3.3). Introduces the `CredentialToken` table, forgot/reset routes, admin reset, the one-time temporary password, and the NIST 800-63B password policy.

## Acceptance Criteria
- [x] **Policy (§3.2).** Given a new password, then staff/org-admin require 12+ characters, participant-only/one-off 8+, max 128, no composition rules, a top-10k blocklist plus org name/email local-part/display name; violations return a specific, non-leaking error. Promotion keeps the old password valid until next change.
- [ ] **Lockout.** 5 failures lock 15 min, doubling to a 4 h cap, per Person/Account, plus the per-IP limiter (#480).
      *(Person lockout built in #665; the participant Account lockout is story 07's, not changed here.)*
- [x] **Forgot.** `POST /api/auth/password/forgot {email, orgSlug?}` always returns 202 with the same body and similar timing whether or not the email exists, is rate-limited per email hash and per IP, and (no slug) sends **one** email with one reset link per org where the email has a `Person`. Link is `https://<host>/reset#token=...` (fragment, never in logs).
- [x] **Reset.** `POST /api/auth/password/reset {token, newPassword}` redeems a single-use token (reset 60 min, invite 7 days), sets the password, **revokes every live session** for that person/account and emits `identity.credential.changed`. Issuing a new token voids earlier unused tokens of the same purpose. An expired/used token returns the uniform error.
- [x] **Admin reset.** An org admin resets staff; a planner or controller resets participants in their exercise. The action **emails a reset link**; staff never see or choose another person's password. Evaluator is refused.
- [x] **Temporary password.** For a participant with no email, a planner/controller can mint a one-time temporary password: shown once, valid for one sign-in, forces a change on first use.
- [x] **Participant forgot** is served from the exercise host in the participant skin and only when the exercise allows the Password method (story 22) and an email exists; otherwise 202 with nothing sent.
- [x] `Cache-Control: no-store` on both routes (also story 26 / #485). Tokens are stored only as SHA-256 hashes.
- [x] Isolation (XC-001/002, COR-001/002/007; brief C5): every new route has a foreign-exercise test **and** a foreign-org test; a cross-tenant id returns the same bare 404 as a missing id (the bare-404 pattern, design doc §7.2); id-taking org routes join the `CompositionRootWiringTests` allow-list.
- [x] Telemetry (XC-004): the action emits an event (wall + scenario time, acting `PersonId` and role, channel `system`) per the v0 schema, in the same unit of work as the mutation.
  - *Amended 2026-10-19 (#665 Gate-1 W-002):* staff credential events are **org-scoped** and have no exercise, so they are recorded as `OrgAuditEvent` (ADMIN-IDENTITY-MODEL §7.5) in the same unit of work, not as an exercise `TelemetryEvent`. Participant (exercise) credential events, when built, still emit XC-004.
- [x] Two worlds: staff reset page uses COBRA; the participant reset page uses the exercise brand skin, no COBRA, no default MUI look, mobile-first; no internal exercise name shown (#376).
- [x] Accessibility (NFR-001): WCAG 2.1 AA; keyboard-operable; status/error states are never color-only; async results announced via a live region.
- [x] User guide (C5 docs-as-done): `docs/guide/getting-started.md` is updated in the same PR (and `tools/guide-screenshots` if a screen changed), or the PR states "no guide impact". and `troubleshooting.md` (forgot password; temporary password card workflow).

### Copilot review 5 fold (2026-10-16)
- [x] Any credential change (reset, invite redeemed, temporary password set, password change) invalidates, in the same transaction, **every** outstanding `CredentialToken` of both purposes for that identity, and every unconsumed `LoginChoiceCandidate`. Tests cover reset followed by redeeming an older invite, an older reset link and an older org choice; all three fail.

### Decisions (Tom, 2026-12-15; signin-polish)
6. **No mailer, no token.** Forgot-password (staff and participant) always answers 202. When `IPulseMailer` is not
   configured it issues NO token (issuing one would void an admin-copied reset link, which anyone could trigger) and
   never shows a link; the page tells the person to ask their org admin (staff) or exercise controller (participant).
   Real delivery is #895 (ACS credential mailer), plugged in behind `IPulseMailer`.
7. **Participant admin reset** by a planner or controller is a copy-link shown once, like the staff reset; it is also
   emailed once a mailer is configured.
8. **Temporary password.** Stored hashed in `Account.CredentialHash` with one new nullable expiry column (72 h). A
   sign-in with it mints no session: the server verifies it, voids it and returns a short-lived reset-purpose token,
   and the participant page asks for a new password, set through `POST /api/auth/password/reset`. Abandoning the
   change needs a new temporary password. The migration follows the UAT quiet-window rule.
9. **#662 is not a blocker.** Forgot-password does no KDF work; it has a wall-clock floor, a per-IP limiter and an
   in-memory per-email-hash limit. Participant forgot honours the exercise's `SignInMethods` Password bit.

## Out of Scope
TOTP/MFA for org admins; HIBP breach check (#490); participant reissue of links/day word (easy-login, unchanged).

## Technical Notes
Both worlds. Paths: `Features/Identity/Credentials/*`, `IPulseMailer` templates (link, invite, reset), `PasswordPolicy` + embedded blocklist, staff `ResetPage`, participant `ParticipantResetPage`. **Orchestrator clearance first:** the wave EF migration, `Program.cs` route-group lines, and `App.tsx` / `staffRouteRegistry.tsx` additive lines go through the orchestrator's end-of-wave wiring commit; builders export one `Add*()`/`Map*()` line and do not edit them.

## Dependencies
Wave A2, after A1. Owns `CredentialToken`; 20 consumes it. Needs 18 (#480) for the IP limiter claim.

## Tests
Policy unit tests; token lifecycle tests (single use, expiry, voiding); anti-enumeration timing/shape test; session-revocation test; foreign-org/exercise route tests; RTL for both reset pages.

### Test linkage — #576 backend subset (credential foundation; forgot-password, participant reset, temporary password and the participant reset page are NOT in this subset; the staff reset page is)
- `PasswordPolicyTests` (all) — AC "Policy (§3.2)": staff 12 / participant 8 floors, 128 ceiling in code points, no composition rules, embedded top-10k blocklist, org name / email local part / display name, specific non-leaking codes.
- `CredentialTokenServiceTests.Issue_ReturnsAUrlSafe256BitTokenOnce_StoresOnlyItsSha256_WithThePurposesLifetime` — AC "Reset" (lifetimes), AC "Tokens are stored only as SHA-256 hashes".
- `CredentialTokenServiceTests.Issue_VoidsTheEarlierUnusedTokensOfTheSamePurpose_Only_AndOnlyForThatPerson` — AC "Reset" (issuing voids earlier unused tokens of the same purpose).
- `CredentialTokenServiceTests.FindRedeemable_IsNullForUnknownExpiredUsedOrMalformed_AndTheRowOtherwise`, `.TryClaim_IsSingleUse_AcrossTwoUnitsOfWork_AndRefusesAnotherOrganizationsBound` — AC "Reset" (single use, uniform error).
- `CredentialTokenServiceTests.CredentialChangeInvalidation_VoidsEveryOutstandingTokenOfBothPurposes_ForThatPersonOnly`, `CredentialEndpointsHttpTests.Reset_VoidsTheOlderInvite_TheOlderResetLink_AndTheOlderOrgChoice` — Copilot review 5 fold (older invite, older reset link and older org choice all fail).
- `CredentialEndpointsHttpTests.Reset_FromAnAdminIssuedLink_SetsThePassword_SignsInWithIt_AndRevokesEveryLiveSession` — AC "Reset" (sets the password, revokes every live session, `identity.credential.changed` org audit), AC `Cache-Control: no-store`.
- `CredentialEndpointsHttpTests.Reset_WithAnUnknownExpiredUsedOrMissingToken_IsOneUniform400`, `.Reset_WithAPolicyViolation_IsTheSpecificCode_AndDoesNotConsumeTheToken` — AC "Reset" (uniform error), AC "Policy" (specific codes).
- `CredentialEndpointsHttpTests.AdminReset_ByAnOrgAdmin_ReturnsTheLinkOnce_NoStore_StoresOnlyTheHash_AndAudits`, `.AdminReset_IsRefusedToAPlanner_AndToAnAnonymousCaller_AndConflictsForADisabledPerson`, `.AdminReset_WithoutAFrontendBaseUrl_Is503_AndIssuesNothing` — AC "Admin reset" (staff half: org admin only; copy-link flow because email is off; `IPulseMailer` no-op).
- `CredentialEndpointsHttpTests.AdminReset_ForAnotherCustomersPerson_IsTheSameBare404AsAMissingId_AndIssuesNothing`, `.Reset_ATokenStampedWithAnotherOrganization_CannotReachThePerson`, `CompositionRootWiringTests.TheOrgTierRoutes_TakeOnlyAllowListedExerciseIds` — AC "Isolation" (foreign-org bare 404; the person-id route is allow-listed). Neither route takes an exercise, so there is no foreign-exercise case.
- `CredentialCompositionRootWiringTests` (both) — Program.cs wiring; the reset route is pre-auth and the admin route is not.
- Staff reset page, two worlds + a11y + token handling: `src/frontend/src/features/staffPasswordReset/pages/StaffSetPasswordPage.test.tsx` (COBRA staff page; token read from the fragment and stripped; live regions; policy-code messages)
- User guide: `docs/guide/getting-started.md` ("Setting or resetting your password") and `docs/guide/troubleshooting.md` (set-password page messages)

### Test linkage — admin-reset UI half (shipped in #574 / PR #668)
The org admin's "Reset link" action in the people directory is this story's **admin-reset UI half** (AC "Admin reset", staff half). It shipped with story 19 (#574) because the #576 backend already existed. Org admin only (`can('manageOrgPeople')`); unavailable, with a visible text reason, for org-admin and disabled rows (the server's `target-is-org-admin` / `person-disabled` 409s are still mapped); the link is shown once with a Copy button and is not kept in the React Query cache (`gcTime: 0`); success is announced in a polite status region. **#895 W-001 (Tom, 2026-12-16):** once a mailer is configured the link is email-only (`{ resetUrl: null, emailed }`; the dialog says "emailed to <address>", or offers Try again; `409 person-has-no-email` when there is no address).
- `src/frontend/src/features/orgDirectory/pages/OrgDirectoryPage.test.tsx` (reset-link create, show, copy and announce; 409 `target-is-org-admin` mapping; disabled with a reason on org-admin and disabled rows)
- `src/frontend/src/features/orgDirectory/services/orgPeopleService.test.ts` ("returns the reset url")
- Story 19 (`19-org-directory.md`, "Story 21 linkage") records the same linkage.

### Test linkage — #576 remaining backend (forgot, participant reset, participant admin reset, temporary password; decisions 6–9)
Migration `20261215185524_AccountTemporaryPassword` (nullable `Accounts.TemporaryPasswordExpiresAt`; `docs/OPERATE.md` quiet-window entry). Docker-backed suites run in CI only.
- `ForgotPasswordHttpTests.StaffForgot_AKnownAndAnUnknownEmail_GetTheIdenticalAnswer_AndOnlyTheKnownOneIsMailed`, `.ParticipantForgot_OnTheExerciseHost_AKnownAndAnUnknownEmail_GetTheIdenticalAnswer_AndTheKnownOneGetsAnAccountLink` — AC "Forgot" / "Participant forgot" (same 202, empty body, no-store, whether or not the email exists), AC "Tokens are stored only as SHA-256 hashes", XC-004 `participant.password.reset-requested`.
- `ForgotPasswordHttpTests.StaffForgot_Slugless_SendsOneEmail_WithOneLinkPerOrganization_SelfDelivered_Audited_AndRedeemable`, `.StaffForgot_WithASlug_OnlyThatOrganization_AndAnUnknownSlugSendsNothing` — AC "Forgot" (one email, one link per org, `/staff/reset#token=`, `org.credential.forgot-requested` per org, null-issuer self-delivery, never logged).
- `ForgotPasswordHttpTests.StaffForgot_WithoutAMailer_IssuesNoToken_SoAnAdminCopiedLinkStaysAlive` — decision 6.
- `ForgotPasswordHttpTests.StaffForgot_ThePerEmailLimit_SendsNothingPastThreeRequests_ButStillAnswers202`, `ForgotPasswordGuardTests.TheEmailLimiter_AdmitsThreePerFifteenMinutesPerKey_ThenSlides`, `.LimiterKeys_AreScopedHashes_AndTheLogHandleIsShort_NeverTheAddress` — AC "Forgot" (per email hash), decision 9.
- `ForgotPasswordGuardTests.TheFloor_DefaultsToTheNonZeroProductionValue_AndOnlyAnExplicitZeroDisablesIt`, `.TheFloor_HoldsTheAnswerUntilItHasElapsed_AndAddsNothingPastIt` — AC "Forgot" (similar timing; wall-clock floor), decision 9.
- `ForgotPasswordGuardTests.TheBodyReader_AcceptsAnyWellFormedJson_AndRefusesOnlyAMissingOrNonJsonBody`, `CredentialCompositionRootWiringTests.AForgotRoute_AnswersAnyJsonBody_202_Empty_NoStore_OnTheRealHost`, `.AForgotRoute_RefusesOnlyAMissingOrNonJsonBody_400` — anti-enumeration shape on the real host.
- `ForgotPasswordHttpTests.StaffForgot_ADisabledPerson_OrOneWithNoStaffFacet_IsSentNothing`, `.ParticipantForgot_SendsNothing_WhenThePasswordMethodIsOff_TheHostIsUnresolved_OrTheEmailIsOnAnotherExercisesRoster` — AC "Participant forgot" (Password method, exercise host) and isolation (foreign exercise / foreign org email invisible).
- `ParticipantCredentialHttpTests.ParticipantReset_SetsThePassword_RevokesEverySession_VoidsOlderTokens_AndRecordsTheChange`, `.ParticipantReset_APolicyViolation_IsTheSpecificCode_AndKeepsTheToken_AndADisabledAccountIsTheUniformError` — AC "Reset" (participant: single use, 8+ policy, session revocation, `identity.credential.changed` XC-004, uniform error), Copilot review 5 fold.
- `ParticipantCredentialHttpTests.ASignInRacingAPasswordChange_KeepsNoSessionMintedFromTheOldPassword` — the post-mint hash re-read.
- `ParticipantCredentialHttpTests.AdminReset_ByAController_ReturnsTheLinkOnce_NoStore_HashOnly_IssuedByThem_Mailed_AndRecorded`, `.AdminReset_ForAnAccountWithNoEmail_OrWithoutAMailer_IsCopyLinkOnly`, `.AdminReset_ConflictsForADisabledAccount_And503sWithoutAFrontendBaseUrl_IssuingNothing` — AC "Admin reset" (participant half), decision 7.
- `ParticipantCredentialHttpTests.BothRoutes_ForAForeignExerciseOrForeignOrgAccount_AreTheSameBare404AsAMissingId_AndChangeNothing` — AC "Isolation" (foreign-exercise and foreign-org bare 404 for both roster routes).
- `ParticipantCredentialHttpTests.TemporaryPassword_IsShownOnce_Hashed_72Hours_EndsSessions_VoidsTokens_AndIsRecordedWithoutThePassword`, `.TemporaryPassword_FirstSignIn_MintsNoSession_SpendsIt_AndAnswersAShortResetToken_ThatSetsTheRealPassword`, `.AnExpiredTemporaryPassword_IsTheOrdinaryRefusal_AndSpendsNothing`, `ForgotPasswordGuardTests.TheVerifiedHolderIssue_IsForAnAccount_WithAResetLifetimeAtMost` — AC "Temporary password", decision 8.
- `RoleMatrixTests` (rows for both forgot routes as pre-auth and both roster routes as planner/controller; evaluator refused), `DefaultDenySessionGateTests.AllowlistedRoute_WithNoCredential_IsNeverRejectedByTheGate`, `AnonymousAccessRegressionTests` (allowlist 18 → 20), `CredentialCompositionRootWiringTests` (routes mapped once, limiter policies, body limit, DI), `OrganizationScopeSweepTests` (ResolutionRoot +2, TenantRoot +1) — route inventories.
