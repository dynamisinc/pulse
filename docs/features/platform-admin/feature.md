# Feature: Platform administration (Dynamis platform-admin console)

**Epic:** E1 — Platform Core & Exercise Isolation  ·  **Phase:** 1  ·  **Feature ref:** F1.8 (new)
**World:** staff (a third, platform scope above organizations)  ·  **Issue:** #896
**Status:** Design draft for Tier-2 sign-off. **No story is ready to build until Tom signs off
[`PLATFORM-ADMIN.md`](../../design/PLATFORM-ADMIN.md) and its §13 decisions.** Stories are mirrored to GitHub
only after that (`docs/GITHUB_TRACKER.md`).

## Summary
Dynamis staff get a console of their own, above every customer organization, to list organizations, create
one with its first org admin, re-issue that admin's invite, and disable or re-enable an organization. Today
all of that is a `curl` to a bootstrap-secret ops route with no recorded actor. The platform role grants
nothing inside an organization: no people beyond the org-admin list, no exercises, no content. The ops routes
stay as break-glass over the same services.

## Requirements covered
COR-078 (platform scope), COR-079 (organization provisioning and management), COR-080 (platform audit), all
new in E1 §F1.8. Closes the gap COR-077 left open (first org admin in production). Bears on COR-001/COR-010
(isolation, tenant boundary), XC-002 (no participant exposure of platform administration), NFR-009 (abuse
resistance).

## Design references
- [`docs/design/PLATFORM-ADMIN.md`](../../design/PLATFORM-ADMIN.md) — this feature's design (draft). Section
  numbers below (§n) refer to it.
- [`docs/design/ADMIN-IDENTITY-MODEL.md`](../../design/ADMIN-IDENTITY-MODEL.md) §1.2, §7, §8.2 (amended with
  pointers to the above).
- Decision record: #896 (Tom, 2026-12-15, option 2).

## Stories
| # | Story | Requirement(s) | Status | Issue |
|---|-------|----------------|--------|-------|
| 01 | [Platform-admin foundation: principal, session kind, schema, closed-by-default guards](01-platform-admin-foundation.md) | COR-078, COR-080 | Not Started | — |
| 02 | [Entra sign-in exchange](02-entra-sign-in-exchange.md) | COR-078 | Not Started | — |
| 03 | [Platform route gate, host binding and isolation proofs](03-platform-route-gate-and-isolation.md) | COR-078 | Not Started | — |
| 04 | [Organization reads](04-organization-reads.md) | COR-079 | Not Started | — |
| 05 | [Provision and re-invite from the platform](05-provision-and-reinvite.md) | COR-079, COR-080 | Not Started | — |
| 06 | [Disable and re-enable an organization](06-disable-enable-organization.md) | COR-079, COR-080 | Not Started | — |
| 07 | [Platform-admin kill switch](07-platform-admin-kill-switch.md) | COR-078, COR-080 | Not Started | — |
| 08 | [Platform audit read and out-of-database copy](08-platform-audit.md) | COR-080 | Not Started | — |
| 09 | [Break-glass ops routes](09-break-glass-ops-routes.md) | COR-079, COR-080 | Not Started | — |
| 10 | [Platform console shell and sign-in](10-platform-console-shell.md) | COR-078 | Not Started | — |
| 11 | [Organizations pages](11-organizations-pages.md) | COR-079 | Not Started | — |
| 12 | [Platform admins and audit pages](12-admins-and-audit-pages.md) | COR-078, COR-080 | Not Started | — |
| 13 | [Platform host and Entra setup (infra, runbook)](13-platform-host-and-entra-setup.md) | COR-078 | Not Started | — |

**Estimate:** about **52 developer-days** (≈ 10–11 developer-weeks, ±25%), excluding Dynamis IT's Entra and DNS
lead time. With the waves in `implementation.md` fanned out over two builders, about **6 calendar weeks**
from sign-off, of which the console waves wait on #322 being live on UAT. Per-story sizes are in
`implementation.md`.

## Dependencies
- **Sign-off** of `PLATFORM-ADMIN.md` and its §13 decisions (D1 changes stories 02, 10 and 13 substantially
  if Tom picks password + TOTP instead of Entra).
- **#322** (same-origin) before stories 10–12 deploy anywhere: the host binding (§5.2) needs the API to see the
  real host, safely (story 03 adds the trusted forwarded host on top of identity-auth-roles 18 / #480).
- **#895** (staff email through ACS) before any *production* organization is provisioned through the console
  (D1, T2): with a mailer configured, first-admin invites are emailed only.
- **#836** is not a dependency, but story 13 should be done alongside it (same SWA, same DNS owner).
- Dynamis IT: two Entra app registrations per environment, an app role, a conditional-access policy, and
  optionally PIM (D3).

## Design notes
- **Staff world, COBRA, but never confusable with an org console.** The platform console uses the COBRA staff
  theme with a persistent, labelled "Pulse Platform — Dynamis" band (text plus colour, never colour only,
  NFR-001), on a different host.
- **Isolation is the feature.** Every boundary (identity table, session kind, host, route family, code
  namespace) fails closed on its own, and each one has a test (§7). The architecture test that keeps
  exercise-scoped types out of `Features/Platform/` is as important as any endpoint.
- **No participant exposure** (XC-002): nothing about the platform tier reaches a participant DTO or page. A
  disabled org's exercise host answers like an unknown host.
- **Telemetry:** platform actions are not exercise telemetry (XC-004 events need an exercise). They go to
  `PlatformAuditEvent` and, for org-affecting actions, `OrgAuditEvent` (§8).
- **Scenario time:** not applicable; every platform time is wall-clock UTC, shown in the viewer's local zone.
