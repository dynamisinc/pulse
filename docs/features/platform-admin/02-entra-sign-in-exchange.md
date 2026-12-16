# Story: Entra sign-in exchange

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §3.1, §4, §10, §13 D1  ·  **Issue:** —
**Stack:** backend  ·  **Review tier:** Tier-2 (authentication)  ·  **Wave:** P2  ·  **Effort:** M

## Context
Platform admins sign in with their Dynamis Entra ID account (D1). This story turns a valid, fresh, delegated
Entra access token into a Pulse `platform` session, and provides the step-up validator.

## Acceptance Criteria
- [ ] `POST /api/auth/platform/exchange` (`Authorization: Bearer <entra token>`): pre-auth, `no-store`, 10/min per
      IP, answered only on the platform host (03's middleware).
- [ ] `EntraTokenValidator` enforces every §4.1 rule, **one failing test each**: RS256 only (`alg: none`/HS256
      refused); bad signature; unknown `kid` (metadata refreshed at most once per 5 min); `ver` ≠ 2.0; wrong
      `iss`/`tid`; wrong `aud`; `azp` ≠ SPA client id; missing `scp platform.access`; `idtyp == app`; `acct` ≠ 0
      (guest); missing role; `acrs` lacking the MFA context; expired / not yet valid; `iat` older than 5 min; a
      reused `uti`.
- [ ] Every refusal → identical `401 {"error":"platform-sign-in-refused"}`. The reason goes to the application log,
      aggregated per source; **no database row** for refusals (§8.2).
- [ ] Success: upsert `PlatformAdmin` by `(tid, oid)`; first time → `platform.admin.created`; disabled →
      refused; else revoke the admin's earlier platform sessions, mint a new one, return `{token, expiresAt}`, write
      `platform.signin.succeeded`.
- [ ] The `uti` replay cache holds each token id until the token's `exp` (in memory is acceptable for a single
      instance; the story notes the scale-out follow-up).
- [ ] No authentication scheme is registered: an Entra token sent to `GET /api/session` or `/api/org/people` is an
      invalid Pulse token (401).
- [ ] `POST /api/auth/logout` with a platform session revokes it (backend test).
- [ ] The Entra token and the Pulse token never appear in logs (scrubbing test over request logging).
- [ ] `PlatformConsoleOptions` binds the §9 keys; any required key unset → the route is a bare 404, with one
      startup log line.
- [ ] `ValidateStepUp(token, expectedOid)` checks §10.2 (`acrs` has the step-up context, `oid` match, `iat` ≤ 5 min,
      single-use `uti`), for 06 and 07.
- [ ] User guide: no guide impact (the console guide is story 10).

## Out of Scope
The SPA (10); Entra registrations (13); the kill switch (07).

## Technical Notes
`Microsoft.IdentityModel.Protocols.OpenIdConnect` + `Microsoft.IdentityModel.JsonWebTokens`; tests sign tokens
with a local key and a fake metadata document; no network.

## Dependencies
01.

## Tests
`EntraTokenValidatorTests`, `PlatformSignInServiceTests`, `PlatformExchangeEndpointTests`, `StepUpValidatorTests`.
