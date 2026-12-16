# Story: Disable and re-enable an organization

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §6.4, §10.2, §13 D4, T4, T12  ·  **Issue:** —
**Stack:** backend  ·  **Review tier:** Tier-2 (session revocation, every sign-in path)  ·  **Wave:** P3  ·  **Effort:** L

## Context
Dynamis must be able to suspend a customer organization (end of contract, abuse, a security incident) without
deleting its data, and to undo that. Disable has to close every way in, including the ones a participant
uses, and must not race a sign-in.

## Acceptance Criteria
- [ ] `POST /api/platform/organizations/{slug}/disable {reason, confirmSlug}` with a valid step-up token
      (`X-Platform-Step-Up`, ≤ 10 min, same `oid`; else `401 step-up-required`). `reason` required (1–500);
      `confirmSlug` must equal the slug (else 400 `confirm-mismatch`). Already disabled → 409
      `organization-disabled`.
- [ ] **Precondition (D4):** any exercise of the org in `live` or `paused` → `409 {"error":
      "organization-has-active-exercise","count":n}`, audited as `platform.org.disable-refused`.
- [ ] **One transaction under an exclusive lock on the `Organization` row:** stamp `DisabledAt`, reason, actor;
      revoke every live session of the org's people (staff, org-scope) and on its exercises (participant,
      readonly); write `platform.org.disabled` + the dual `OrgAuditEvent`. After commit, abort those sessions'
      SignalR connections through `SessionConnectionRegistry`.
- [ ] **Sign-in refusals while disabled, each with a test:**
      - staff sign-in with the org's slug → uniform 401;
      - slugless staff sign-in → the org is dropped before verification (a person in a disabled org and an
        active org gets the active org alone, no choice prompt; a person only in the disabled org gets 401);
      - `login/choose` with a candidate in a disabled org → uniform 401;
      - participant password, personal link, day word and view-only code on the org's exercise hosts → uniform 401;
      - `POST /api/auth/refresh` for any session of the org → 401;
      - invite and reset redemption → the generic invalid-link response, tokens **not** voided;
      - forgot-password → 202, nothing sent;
      - `GET /api/exercise-context` on the org's exercise hosts → bare 404 (as an unknown host).
- [ ] **Race:** session minting (staff and participant) takes a **shared** lock on the `Organization` row, in the
      order organization → person (extending `PersonSessionLock`'s order), and disable takes an exclusive one.
      Tests run both orderings with a barrier: sign-in-commits-first ends revoked; disable-first ends refused.
      A deadlock retries once, then 409 (the #858 rule).
- [ ] Scheduled jobs that iterate exercises (engine, reaction loop rehydrate, cleanup) skip exercises of a
      disabled org; a test covers the rehydrate path after restart.
- [ ] **Abuse cap (T4):** at most 5 disables per platform admin per rolling hour → 429 `disable-rate-limited`.
- [ ] `POST /api/platform/organizations/{slug}/enable {reason}` clears the three columns, audited
      (`platform.org.enabled` + dual write). Not disabled → 409 `organization-not-disabled`. No step-up. Sessions
      are not restored; a test shows staff and participants can sign in again.
- [ ] `OrganizationDisableService` takes an `Actor` and a `force` flag; **`force` is rejected unless the actor is
      `OpsSecret`** (story 09 uses it). A unit test proves a platform actor cannot pass `force`.
- [ ] Guide: `docs/guide/` gains no customer page (customers never see this); `OPERATE.md` notes what disable does.

## Out of Scope
Deleting or exporting an organization (D6); the ops `force` path (09); the UI (11).

## Technical Notes
- `IOrganizationStanding.IsDisabledAsync(orgId)` is the one check every path calls; keep it a single indexed read.
- Staff sign-in already reads the org via slug; participant sign-in resolves the exercise from the host, then
  its `OrganizationId`.
- Coordinate with any open work in `OrgStaffLoginService`, `ParticipantLoginService` and `PasswordResetService`
  (#835, #576 follow-ups).

## Dependencies
03; 02 (step-up validator).

## Tests
`OrganizationDisableServiceTests`, `OrganizationDisableSignInMatrixTests` (one case per path above),
`OrganizationDisableRaceTests` (SQL-backed, CI), `OrganizationEnableTests`.
