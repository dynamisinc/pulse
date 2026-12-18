# Story: Org directory — edit a person's display name and email

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-010, COR-077  ·  **Design decisions:** ADMIN-IDENTITY-MODEL §1.1, §7.1; D-884-1..2 below (Tom, 2026-12-14)  ·  **Issue:** #884
**Stack:** fullstack  ·  **Review tier:** Tier-2 (isolation, credentials)  ·  **Wave:** A2 follow-up
**Requested by:** Tom, 2026-12-14  ·  **Follows:** 19 (#574 org directory), 20 (#849 invite-this-person)

## Context
An org admin can invite, grant org admin, assign exercise roles, disable and reset people from **People**
(`/staff/people`), but cannot correct a person's details. `PATCH /api/org/people/{personId}` accepts only
`isOrgAdmin` or `disabled`, and an email can be set only once, by an invite, when the person has none.

The email is the person's Pulse sign-in name (unique per organization, filtered index on
`(OrganizationId, Email)`), so changing it is a credential-affecting change and follows the person-row lock rules
of #839 / #858 / #862. Staff world, org scope.

## Acceptance Criteria
- [ ] **Edit display name.** Given an org admin, when they set a person's display name, then the trimmed name
  (required, at most `Person.MaxDisplayNameLength` = 200, the same rule and `invalid-display-name` code as the
  invite) is written to the `Person` **and** its `StaffUser` facet when one exists (the AAR exports and the staff
  directory read the facet), with one `org.person.display-name-changed` org-audit event in the same unit of work.
  A name change revokes nothing.
- [ ] **Edit email.** Given an org admin, when they set a person's email, then the normalized address (trimmed,
  lower-case, the invite's syntax and length rule, `invalid-email`) is written, and in the **same transaction**:
  every outstanding credential token (invite and reset) of the person is voided, and every live session (access
  and refresh, any scope) is revoked; hub connections are cut after commit. The password is kept (D-884-1). One
  `org.person.email-changed` org-audit event; the payload carries counts only, never either address.
- [ ] **Email in use.** An address already held by another person of the organization is `409 email-in-use` with
  nothing written, including when the unique index (not the pre-check) catches a concurrent claim.
- [ ] **Clearing an email** is refused (`400 invalid-email`): the email is the sign-in name.
- [ ] **Peer admins (W5).** Changing another org admin's **email** is `409 target-is-org-admin` (the code the admin
  reset and invite already use for a peer admin), nothing written; the
  actor may change their **own** email (they are signed out, as their sessions are revoked). Changing a peer
  admin's **display name** is allowed.
- [ ] **Locking.** The change takes the person-row locks in `PersonSessionLock.InLockOrder` (caller re-checked under
  lock with `LockIfAuthorizedAsync`, 403 if no longer an enabled org admin), is retried once on deadlock and then
  answered `409 concurrent-change`, and is never retried after commit. A Docker race test proves the target lock
  against a concurrent sign-in mint, with a mutation check.
- [ ] **One change per request.** The PATCH body still carries exactly one change: `displayName`, `email`,
  `isOrgAdmin` or `disabled`. A no-op (same value) writes nothing and audits nothing.
- [ ] **Self-service display name** is out of this story (D-884-2): built in story 31 (#886).
- [ ] **UI.** An "Edit details" row action opens a COBRA dialog with name and email fields; the email field states
  that changing it signs the person out and cancels any unused invite or reset link. Errors appear in
  `role="alert"` with an icon and text, never colour alone; success is announced in the page's polite status
  region. An own-row email change states "You will be signed out."
- [ ] Isolation (XC-001/002, COR-001/002/007): a foreign-org id is the same bare 404 as a missing id, nothing
  written; the PATCH route is already on `OrgPeopleEndpoints.PersonIdRoutes` and the `CompositionRootWiringTests`
  allow-list.
- [ ] Telemetry (XC-004): org-level change, so an `OrgAuditEvent` through `StaffChangeRecorder`'s org overload, in
  the same unit of work (no `TelemetryEvent`: no exercise is touched; story 19 reality check §2).
- [ ] Two worlds (D0 §2): COBRA components, FontAwesome icons, MUI 9 `sx`-only.
- [ ] Accessibility (NFR-001): WCAG 2.1 AA; labelled fields, keyboard-operable, errors never colour-only.
- [ ] User guide: `docs/guide/planner-guide.md` People section updated in the same PR; `OPERATE.md` only if ops
  behaviour changes (none expected; no migration).

## Decisions (Tom, 2026-12-14)
- **D-884-1 Email change confirmation: decided, no verify step.** An email change voids the person's invite and
  reset links and revokes every session; the password is kept, and the person signs in with the new address.
  (Email is off on UAT, so a verify token could only come back to the admin anyway.)
- **D-884-2 Self-service display name: decided, out of this story.** It needs a staff-wide route, role-matrix rows
  and account-menu UI; tracked as a follow-up issue (#886).

## Out of Scope
Avatars (story 23); participant-world accounts; self-service profile editing (D-884-2); a verify-new-email flow.

## Technical Notes
- Backend: `Features/Org/PeopleDirectory/OrgPeopleService.UpdateAsync` grows two members on
  `UpdateOrgPersonRequest` (`displayName`, `email`); the existing retry loop, `_changeCommitted`, lock order and
  post-commit cut are reused. Email normalization and validation are shared with `OrgInviteService` (extract, don't
  copy). Token voiding: `CredentialTokenService.StageCredentialChangeInvalidationAsync`. Sessions:
  `PersonSessionRevoker.StageRevokeAsync(..., PersonSessionScope.All, ...)`. Unique-index violation is mapped to
  `email-in-use` (as `OrgInviteService` does).
- A person signed in through the Dynamis IdP has `StaffUser.DisplayName` refreshed from the IdP on each staff
  login (`StaffLoginService`), so an edited name on such a facet can be overwritten there; the `Person` name is not.
  Pulse-password sign-in reads `Person.DisplayName`. Documented, not changed.
- **Sign-in race (found while building).** The mint's conditional person lock (`PersonSessionLock.TryLockForMintAsync`)
  re-checked the password hash, disable and admin grant but not the email; an email change keeps the password, so a
  sign-in that verified the OLD address and waited on the lock would have minted after the change's sweep. The mint
  now also requires the email the sign-in verified (`verifiedEmail`), the org-choice flow re-checks its candidate
  under the lock, and `OrgStaffLoginService.StageCredentialChangeInvalidationAsync` removes consumed candidates too
  (the choose flow consumes before it mints). This also tightens the password-reset path.
- Frontend: `features/orgDirectory/` — `personActions.ts` (new action), a new `EditPersonDialog`, service + hook.
- No migration. No `Program.cs` change.

## Dependencies
19, 20, 21 (shipped). #858 / #862 lock primitives (shipped).

## Tests
- `OrgPeopleEditDetailsTests` (Docker, real SQL, through the real pipeline):
  - `EditName_WritesThePersonAndTheStaffFacet_IsAudited_AndRevokesNothing` (AC Edit display name)
  - `EditEmail_VoidsEveryLink_RevokesEverySession_RemovesOrgChoices_AndKeepsThePasswordForTheNewAddress` (AC Edit email)
  - `EditEmail_ToAnAddressAnotherPersonHolds_Is409EmailInUse_AndWritesNothing` (AC Email in use)
  - `PeerAdmins_EmailIsRefused_NameIsAllowed_AndAnAdminMayChangeTheirOwnEmail_SigningThemOut` (AC Peer admins)
  - `InvalidValues_AreA400_MoreThanOneChangeIsInvalidRequest_AndANoOpWritesNothing` (ACs Clearing an email, One change)
  - `ANameOrEmailChange_OfAnotherCustomersPerson_IsTheSameBare404AsAMissingId_AndChangesNothing` (AC Isolation)
- Locking (AC Locking), each with a mutation check:
  - `PersonRowSerializationTests` / `...LockingReadCommittedTests`, arm `email-change`: a sign-in that verified the old
    address, in both orders (mutation: drop the mint's email condition).
  - `OrgStaffLoginServiceTests.ACredentialChangeBetweenTheConsumeAndTheMint_StillRefusesTheChoice` (mutation: drop the
    choose re-check of the candidate).
  - `OrgStaffLoginServiceTests.AnEmailChangeWhileTheChoiceIsBeingVerified_RefusesTheSignIn_AndWritesNoCandidate`
    (review W-1; mutation: write the candidates without the conditional lock).
  - `OrgPeopleEmailRaceTests` (RCSI): an address claimed after the pre-check is `409 email-in-use`, nothing lands
    (mutation: drop the unique-index mapping).
  - `OrgPeopleStaleCallerTests`: an admin demoted or disabled mid-request is refused for a name or email change.
- RTL, `pages/OrgDirectoryPage.test.tsx` "edit details (#884)" and `services/orgPeopleService.test.ts` (AC UI,
  Accessibility): prefill and focus, validation, one PATCH per changed field, partial-save message, code mapping in
  `role="alert"`, invalid field tied to the alert and focused, case-only email as no change, peer-admin email locked
  with a reason, own-row sign-out line, success announced.
