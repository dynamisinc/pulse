# Story: Break-glass ops routes

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §3.3, §8.1, §13 D4, D9, T10  ·  **Issue:** #921
**Stack:** backend + docs  ·  **Review tier:** Tier-2 (pre-auth, secret-gated)  ·  **Wave:** P4  ·  **Effort:** M

## Context
The console depends on Entra, the platform host and at least one working platform admin. When any of those
fails, or a platform admin is compromised, Dynamis still needs a way in. This story adds the break-glass routes
behind their own secret (D9). Switching off the existing ops routes that write inside customer exercises
(review, cold #4) is **not** in this story: it affects shipped code and is tracked as #911.

## Acceptance Criteria
- [ ] New `Authentication:BreakGlass:Secret` (Key Vault; empty by default → every break-glass route is a bare 404),
      checked with `BootstrapSecretGate`'s constant-time comparison before the body; pre-auth; `no-store`; own limiter.
- [ ] Every break-glass request requires `ticket` (1–100 chars, an out-of-band incident or ticket id), stored in the
      audit row.
- [ ] Routes:
      - `POST /api/ops/platform-sessions/revoke-all` → `200 {revoked: n}`, `platform.session.revoked-all`;
      - `POST /api/ops/platform-admins/{tid}/{oid}/disable {reason, ticket}` / `…/enable` → 07's service with
        `Actor.OpsSecret`; may disable the last admin; an admin who never signed in gets a **disabled stub row**, so
        their first exchange is refused;
      - `POST /api/ops/organizations/{slug}/disable {reason, confirmSlug, ticket, force?}` / `…/enable {reason, ticket}`
        → 06's service with `Actor.OpsSecret` (ops enable lifts any disable, including `disabled-by-ops`).
- [ ] **`force: true`:** each `live`/`paused` exercise of the org is paused by the lifecycle service as a **system**
      actor in the same transaction (normal `exercise.lifecycle.transitioned` telemetry, `reason: org-disabled`),
      then the org is disabled. Nothing else in the exercises is touched.
- [ ] **The bootstrap-secret routes' off switch is #911, not this story** (an environment-name gate would break UAT,
      which runs as `Production`). This story does not depend on it. It checks that the break-glass routes are **not**
      under that switch, and that **the two secrets never cross**: the bootstrap secret opens no break-glass route and
      the break-glass secret opens no bootstrap route (tests both ways).
- [ ] Each break-glass route is a `PreAuthAllowlist` entry (inventory test updated).
- [ ] **`force` runs in one transaction:** each pause runs in its own exercise-scoped `PulseDbContext` that shares the
      disable's `DbConnection` and transaction (`Database.UseTransaction`), so pauses, disable and audit commit together
      or not at all; telemetry and SignalR pause broadcasts are emitted only after commit (test with an injected
      failure: nothing paused, nothing broadcast). This needs a **deferred-event seam** in the lifecycle transition
      service (it emits telemetry and SignalR itself today), the whole unit inside `strategy.ExecuteAsync` if EF's
      retrying execution strategy is on, and the list of live/paused exercises read **inside** that transaction.
- [ ] Every successful break-glass call writes a `PlatformAuditEvent` (`ActorKind = opsSecret`, ticket, salted IP
      hash); wrong-secret attempts are aggregated in logs only (08).
- [ ] `docs/OPERATE.md`: a **"Unexpected platform-admin disable"** response (re-enable the victims via ops; disable the
      actor via ops if a takeover is suspected; ask Dynamis IT to check the actor's Entra sign-ins).
- [ ] `docs/OPERATE.md`: a **Break-glass** section with when to use each route, the alert it fires, the ticket
      requirement, and "rotate the secret in Key Vault after use". Day-to-day provisioning points at the console. The
      limiter's per-IP partition is meaningful only once forwarded headers are configured (03); the runbook says so.
- [ ] User guide: no customer guide impact; runbook as above.

## Out of Scope
Adding an org admin to a used org (D2).

## Technical Notes
New slice `Features/Ops/Platform/` (never `Features/Platform/`: these routes see no platform session).

## Dependencies
05, 06, 07. Related, not blocking: #911 (the bootstrap-route off switch; D14 records the assumption about the
provisioning routes).

## Tests
`OpsPlatformEndpointsTests`, `OpsOrganizationDisableForceTests`, `OpsProductionGateTests`.
