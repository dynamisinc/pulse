# Story: Platform host and Entra setup (infra, runbook)

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §3.1, §4.1, §5, §9, §10, §13 D1, D3, D5, D9  ·  **Issue:** #925
**Stack:** infra + docs  ·  **Review tier:** Tier-2 (hosting, identity)  ·  **Wave:** P1 (lead time)  ·  **Effort:** M

## Context
The console needs a host, DNS, Entra app registrations and conditional-access policies per environment. Much of
it is Dynamis IT's work with lead time, so it starts in the first wave.

## Acceptance Criteria
- [ ] **Entra (per environment, Dynamis tenant), step by step in the runbook:**
      - API registration "Pulse Platform API (UAT|Prod)": single tenant; scope `platform.access`; app role
        `Pulse.PlatformAdmin` with `allowedMemberTypes: ["User"]`; **assignment required = Yes**; access-token
        version 2; optional claims `acct`, `auth_time`, `xms_cc`/`acrs` as needed for §4.1.
      - SPA registration "Pulse Platform Console (UAT|Prod)": SPA platform, redirect `https://<platform-host>/`,
        delegated `platform.access`, no secret.
      - Authentication contexts `c1` ("Pulse platform") and `c2` ("Pulse platform step-up").
      - Conditional access: `c1` → MFA (phishing-resistant where available), sign-in frequency 8 h, compliant device
        if Dynamis uses it for admin tools; `c2` → MFA with sign-in frequency **every time**.
      - Role assigned to a security group (`Pulse Platform Admins – UAT|Prod`), PIM-eligible if D3 = (a).
- [ ] **Hosting:** the platform host as a custom domain on the SWA with TLS (after #322), its CSP and headers (10).
- [ ] **Host trust root (D12), verified on UAT and written up:** does the SWA linked backend restrict the App Service
      to that static web app and give the API an unforgeable signal? If yes, record the signal for story 03. If not,
      put Front Door in front (App Service access restriction on the `AzureFrontDoor.Backend` service tag, and the
      Front Door id for `X-Azure-FDID` validation) or a private endpoint. Evidence: a direct request to the App
      Service default hostname with a forged `X-Forwarded-Host` is refused or ignored, **and** SWA (or Front Door)
      overwrites a client-supplied `X-Forwarded-Host` rather than passing it through.
- [ ] **Instance count pinned to 1** in bicep (the App Service plan's maximum), with a comment referencing #860: the
      SignalR revocation registry is per instance (design T12).
- [ ] **Config** (`infrastructure/parameters/*.bicepparam`, app settings): the §9 keys; `Authentication:BreakGlass:Secret`
      as a Key Vault reference. Production values empty until go-live sign-off.
- [ ] **Network readiness (COR-009):** the platform host and `login.microsoftonline.com` on the allowlist for Dynamis
      staff networks only.
- [ ] **Runbook** (`docs/OPERATE.md` "Platform console"): setup; granting and removing the role (Entra); the three
      revocation levels; break-glass (09); the support-by-invitation policy (design §6.3); the post-deploy check.
- [ ] **UAT smoke test** recorded on the feature issue: MFA sign-in succeeds with `acrs` present; a user without the
      role is refused; a guest is refused; a platform token is refused on the console host; step-up prompts every time.
- [ ] User guide: no customer guide impact; runbook as above.

## Out of Scope
Production go-live (its own checklist once #895's mailer is on, D1).

## Dependencies
Design decisions accepted (Tom, 2026-12-16); design PR merged; Dynamis IT; #322 for hosting.

## Tests
The smoke test above; bicep what-if in CI.
