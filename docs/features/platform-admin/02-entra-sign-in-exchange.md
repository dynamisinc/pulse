# Story: Entra sign-in exchange

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §3.1, §4, §10.1, §13 D1  ·  **Issue:** —
**Stack:** backend  ·  **Review tier:** Tier-2 (authentication)  ·  **Wave:** P2  ·  **Effort:** M

## Context
Platform admins sign in with their Dynamis Entra ID account (D1). The SPA gets an Entra access token with
MSAL; this story turns a valid one into a Pulse `platform` session, so every later route authorizes from a
revocable `Session` row like the rest of Pulse.

## Acceptance Criteria
- [ ] `POST /api/auth/platform/exchange` with `Authorization: Bearer <entra access token>`: pre-auth (on
      `PreAuthAllowlist`), `no-store`, its own per-IP limiter (10/min), and answered **only on the platform host**
      (bare 404 elsewhere; story 03 provides the host check, this story uses it).
- [ ] The token is validated by `EntraTokenValidator` against the configured tenant's OIDC metadata: signature
      (keys cached, refreshed once on an unknown `kid`), `iss` and `tid` = configured tenant, `aud` = configured
      API app id, `exp`/`nbf` with 2 min skew, `iat` within 10 min, `roles` contains the configured app role,
      and `amr` contains `mfa` (or `acrs` contains the configured auth context when one is set).
- [ ] **Each failure is a separate test** (wrong tenant, wrong audience, expired, old `iat`, missing role,
      missing MFA, bad signature, `alg: none`, unknown `kid` after refresh) and every one returns the identical
      `401 {"error":"platform-sign-in-refused"}`. The internal reason is written to `platform.signin.refused`
      audit and the log, never the response.
- [ ] On success: upsert `PlatformAdmin` by `(tid, oid)` (create on first sign-in, update `DisplayName`,
      `Email`, `LastSignInAt`); if `DisabledAt` is set → the uniform 401 and `platform.signin.refused`
      (`reason: disabled`); else mint the `platform` session (story 01) and return `{token, expiresAt}`, and write
      `platform.signin.succeeded`.
- [ ] **No authentication scheme is registered** for Entra; a test proves an Entra token presented to any other
      route (for example `GET /api/session`, `/api/org/people`) is treated as an invalid Pulse token (401).
- [ ] The Entra token is never stored or logged (log scrubbing test).
- [ ] `PlatformConsoleOptions` binds `PlatformConsole:{Host, Entra:TenantId, Entra:ApiAppId, Entra:RequiredAppRole,
      Entra:RequiredAuthContext}`. **Any required value unset → the route is a bare 404** (fail closed), with a
      startup log line saying the platform console is disabled.
- [ ] `EntraTokenValidator` also exposes `ValidateStepUp(token, expectedOid, maxAge)` (checks `auth_time`),
      used by stories 06 and 07.

## Out of Scope
The SPA side (10); Entra registrations (13); the kill switch (07).

## Technical Notes
- Libraries: `Microsoft.IdentityModel.Protocols.OpenIdConnect`, `Microsoft.IdentityModel.JsonWebTokens`.
  Tests sign tokens with a local test key and a fake metadata document; no network in tests.
- v2.0 access tokens: `iss` is `https://login.microsoftonline.com/{tid}/v2.0`. Pin the token version in the
  app manifest (13) and assert it.

## Dependencies
01.

## Tests
`EntraTokenValidatorTests`, `PlatformSignInServiceTests`, `PlatformExchangeEndpointTests`.
