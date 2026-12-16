# Story: Disable and re-enable an organization

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §6.4, §10.2, §13 D4, T4, T12  ·  **Issue:** #918
**Stack:** backend  ·  **Review tier:** Tier-2 (every session path)  ·  **Wave:** P3  ·  **Effort:** L

## Context
Dynamis must be able to suspend a customer organization without deleting its data, and undo it. Disable must
close every way in. Following #839, the primary control is a **per-request** organization-standing check, so a
session minted by any path, or one that slipped past the revoke, dies on its next request (review H-3).

## Acceptance Criteria
- [ ] **Per-request standing:** the session standing statement (01) also joins to the organization — staff via the
      person's org, participant and read-only via the exercise's org — and refuses the session when it is disabled.
      Test: a session that exists before the disable (not revoked, simulating a missed sweep) is refused on its
      next request.
- [ ] **Mint-time check in `ISessionIssuer`:** every `ISessionIssuer` call site refuses to mint for a disabled org,
      **one test per call site**: staff slug, slugless, `login/choose`, org-scope mint, `active-exercise` switch,
      participant password (person-linked and one-off), personal link (`JoinLoginService`), day word
      (`WordLoginService`), view-only code (`SharedReadOnlyLoginService`), and any post-redemption sign-in. A
      reflection test fails if a new `ISessionIssuer` caller is added without a disabled-org test.
- [ ] `POST /api/platform/organizations/{slug}/disable {reason, confirmSlug}` with a step-up token (02's
      `ValidateStepUp`; else `401 step-up-required`). Reason rules per §6.1; `confirmSlug` mismatch → 400; already
      disabled → 409 `organization-disabled`.
- [ ] **Precondition without a race:** disable takes an update lock on the `Organization` row, then counts `live`
      and `paused` exercises (any → `409 organization-has-active-exercise {count}`); every lifecycle transition into
      `live` takes the same lock and refuses with `409 organization-disabled`. A barrier test interleaves StartEx and
      disable both ways.
- [ ] **Effects, one transaction:** stamp `DisabledAt`, reason, `DisabledByKind`, actor; revoke the org's live
      sessions; write `platform.org.disabled` + the dual `OrgAuditEvent`. After commit, abort their SignalR
      connections.
- [ ] **While disabled:** slugless sign-in drops the org before verification (a person in a disabled and an active
      org gets the active one, no choice prompt); `LoginChoiceCandidate` rows for it are ignored; invite and reset
      redemption → generic invalid link (tokens kept); forgot-password → 202, nothing sent; outbound mail jobs skip
      it; `GET /api/exercise-context` on its hosts → bare 404; engine, reaction loop and scheduled jobs check
      standing **every tick** (test with a disable mid-run of a staged dry run's loop).
- [ ] **Abuse cap:** 5 disables per admin per rolling hour, counted atomically → 429 `disable-rate-limited`.
- [ ] `POST /api/platform/organizations/{slug}/enable {reason}` with step-up: clears the columns, audited. Not
      disabled → 409 `organization-not-disabled`; **disabled by ops → 409 `disabled-by-ops`**. Sessions are not
      restored; sign-in works again (test).
- [ ] `OrganizationDisableService(actor, force)`: `force` is rejected unless the actor is `OpsSecret` (unit test).
- [ ] User guide: no customer guide impact; `OPERATE.md` describes what disable does and how to lift an ops disable.

## Out of Scope
Delete/export (D6); the ops `force` path and ops enable (09); the UI (11).

## Technical Notes
`IOrganizationStanding.IsDisabledAsync(orgId)` for the mint-time and job checks; the per-request check lives in the
standing statement, not a second query. Coordinate with open work in the sign-in services (#835, #576 follow-ups).

## Dependencies
01, 02 (step-up), 03.

## Tests
`OrganizationStandingPerRequestTests`, `SessionIssuerDisabledOrgTests` (one per call site + reflection guard),
`OrganizationDisableServiceTests`, `OrganizationDisableStartExRaceTests` (SQL-backed, CI), `OrganizationEnableTests`.
