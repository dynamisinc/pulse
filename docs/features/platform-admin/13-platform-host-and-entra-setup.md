# Story: Platform host and Entra setup (infra, runbook)

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §3.1, §5, §9, §10.1, §13 D1, D3, D5  ·  **Issue:** —
**Stack:** infra + docs  ·  **Review tier:** Tier-2 (hosting, identity)  ·  **Wave:** P1 (lead time)  ·  **Effort:** M

## Context
The console needs a host, DNS, two Entra app registrations and a conditional-access policy per environment.
Much of it is Dynamis IT's work and has lead time, so it starts in the first wave.

## Acceptance Criteria
- [ ] **Entra (per environment, Dynamis tenant), documented step by step in the runbook:**
      - API app registration "Pulse Platform API (UAT|Prod)": exposes scope `platform.access`, defines app role
        `Pulse.PlatformAdmin` (assignable to users and groups), access-token version 2, single tenant.
      - SPA app registration "Pulse Platform Console (UAT|Prod)": SPA platform, redirect URI
        `https://<platform-host>/`, delegated permission to `platform.access`, no client secret.
      - App role assigned to a security group (`Pulse Platform Admins – UAT|Prod`); with PIM if D3 = (a).
      - Conditional-access policy targeting the API app: require MFA (phishing-resistant if available); the
        `amr` claim is verified in a UAT smoke test.
- [ ] **Hosting:** the platform host (name agreed with #836's, for example `platform-pulse-uat.cobrasoftware.com`)
      as a custom domain on the Static Web App with TLS, after #322's linked backend; SWA route config serves the
      platform CSP (story 10) on that host.
- [ ] **Config** in `infrastructure/parameters/*.bicepparam` and the app settings: `PlatformConsole:Host`,
      `PlatformConsole:Entra:TenantId`, `:ApiAppId`, `:RequiredAppRole`, optional `:RequiredAuthContext`; frontend
      build vars for the SPA. None is a secret. Production values left empty until sign-off of go-live.
- [ ] **Network readiness (COR-009):** the platform host and `login.microsoftonline.com` are in the published
      allowlist for Dynamis staff networks (not customer networks).
- [ ] **Runbook:** `docs/OPERATE.md` "Platform console" section: setup, how to grant and remove the role (Entra),
      the three revocation levels (§3.3), the break-glass routes (09), and the post-deploy check (sign in, list,
      a refused sign-in for a user without the role, a platform token rejected on the console host).
- [ ] **Smoke test on UAT** recorded on the feature issue: sign-in with MFA succeeds; without the role refused;
      `amr` present.

## Out of Scope
Production go-live (a separate checklist once #895 is on, per D1).

## Dependencies
Sign-off; Dynamis IT; #322 for the hosting part.

## Tests
Manual checks above; a bicep what-if in CI.
