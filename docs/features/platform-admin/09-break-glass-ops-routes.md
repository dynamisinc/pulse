# Story: Break-glass ops routes

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §3.3, §8.1, §13 D4, T10  ·  **Issue:** —
**Stack:** backend + docs  ·  **Review tier:** Tier-2 (pre-auth, secret-gated)  ·  **Wave:** P4  ·  **Effort:** M

## Context
The console depends on Entra, the platform host and at least one working platform admin. When any of those
fails, or a platform admin is compromised, Dynamis still needs a way in. The bootstrap-secret ops routes are
that way; this story adds the few that the platform tier needs and makes every ops call loud.

## Acceptance Criteria
- [ ] New routes, each pre-auth (on `PreAuthAllowlist`), gated by `BootstrapSecretGate` (bare 404 on a wrong or
      unset secret, checked before the body), the shared `ops-organizations` limiter, and `no-store`:
      - `POST /api/ops/platform-sessions/revoke-all` → revokes every live `platform` session; `200 {revoked: n}`;
      - `POST /api/ops/platform-admins/{entraObjectId}/disable {reason}` and `…/enable {reason}` → the 07 service
        with `Actor.OpsSecret`; **ops may disable the last admin**; unknown id → 404;
      - `POST /api/ops/organizations/{slug}/disable {reason, confirmSlug, force?}` and `…/enable {reason}` → the
        06 service with `Actor.OpsSecret`.
- [ ] **`force: true`** (ops only): each `live` or `paused` exercise of the org is first transitioned to `paused`
      in the same transaction, and then the org is disabled. Pausing is done by the lifecycle service as a **system** actor and emits the
      normal `exercise.lifecycle.transitioned` telemetry with `actor: system, reason: org-disabled`, so the
      customer's exercise record shows why. No other exercise data is touched.
- [ ] Every ops call (success or refusal past the secret gate) writes a `PlatformAuditEvent` with
      `ActorKind = opsSecret` and the caller's IP hash; the existing ops org routes gain this too (05 provides
      the writer call for those two).
- [ ] `docs/OPERATE.md`: the ops organization recipes move under a **"Break-glass"** heading, with: when to use
      them, the alert that will fire, and "rotate `Authentication:Bootstrap:Secret` in Key Vault after use".
      Day-to-day provisioning points at the console.
- [ ] Tests for each route: wrong secret → 404 before validation; unset secret → 404; happy path; audit row.

## Out of Scope
Adding an org admin to an existing org (D2); `bootstrap-exercise` (unchanged, non-production only).

## Technical Notes
Map these in a new `Features/Ops/Platform/` slice, not in `Features/Platform/` (they never see a platform
session; the namespace rule in 03 should stay simple).

## Dependencies
05, 06, 07.

## Tests
`OpsPlatformEndpointsTests`, `OpsOrganizationDisableForceTests`.
