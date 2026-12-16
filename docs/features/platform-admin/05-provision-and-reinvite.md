# Story: Provision and re-invite from the platform

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §6.1 (P4, P5), §6.3, §8.1, §8.2, T2  ·  **Issue:** —
**Stack:** backend  ·  **Review tier:** Tier-2 (invite authority, CR-001)  ·  **Wave:** P3  ·  **Effort:** M

## Context
Creating an organization and re-issuing its first admin's invite are the two things Dynamis does today with
`curl`. This story moves their logic into one actor-aware service, called by both the new platform routes
and the unchanged ops routes, so the rules cannot drift.

## Acceptance Criteria
- [ ] **Refactor, no contract change:** `OrganizationProvisioningService.CreateAsync(request, actor)` and
      `.ReissueAdminInviteAsync(slug, adminEmail, actor)` hold the logic now in `OpsOrganizationService`. The ops
      endpoints keep their exact responses (all existing `OpsOrganization*Tests` pass unmodified, apart from
      construction), with `actor = Actor.OpsSecret`.
- [ ] `POST /api/platform/organizations {name, adminEmail, adminDisplayName?}` → the same validation, 201 body
      and errors as the ops route (`invalid-name`, `invalid-admin-email`, `invalid-admin-display-name`,
      `organization-exists`, `invite-link-unavailable`), with `actor = Actor.PlatformAdmin(id)`.
- [ ] `POST /api/platform/organizations/{slug}/admin-invite {adminEmail}` → #847's rules exactly: only a named org
      admin of that org who has never activated (no password, Pulse-local subject) and is not disabled;
      `already-active` / `person-disabled` (409); bare 404 for an unknown slug or a non-admin email. **No route
      takes an email that is not already an org admin of that org** (§6.3); a test tries a fresh address and
      gets 404.
- [ ] **CR-001 unchanged:** `inviteUrl` is in the response only while `IPulseMailer.IsConfigured` is false; with a
      mailer it is null and the invite goes by email using #895's `FirstAdminInvite` template with the org name.
- [ ] The invite token keeps `IssuedByPersonId = null` (no person issued it). The W5 "dies with issuer's
      authority" check stays skipped for a null issuer; the platform-admin kill switch does **not** void
      outstanding first-admin invites (recorded in §6 of the design; test documents it).
- [ ] **Audit:** `platform.org.created` / `platform.org.invite-reissued` with the actor, and the dual-written
      `OrgAuditEvent` (`org.organization.created`, `org.invite.issued`) whose payload now names the actor
      (`{actor: "platform", platformAdminDisplayName}` or `{actor: "ops"}`). Ops calls also write the platform
      audit row with `ActorKind = opsSecret`.
- [ ] Refused attempts (409, 404) write `platform.*` rows with `Outcome = refused`; the payload never contains
      the invite link or token (denylist test from 01).
- [ ] The org's own audit view (People → audit, if shown) renders the platform actor as "Dynamis (name)".

## Out of Scope
Adding an org admin to an existing org (D2); email change of the named admin; org rename.

## Technical Notes
- `Actor` comes from story 01. Platform endpoints live in `Features/Platform/Organizations/`; they must not
  reference `BootstrapSecretGate`.
- The pre-auth allowlist entries stay only on the ops routes.

## Dependencies
03 (gate), 01 (audit writer). #895 for the emailed path (the code handles both).

## Tests
Existing `OpsOrganizationServiceTests` (unchanged behaviour), `OrganizationProvisioningServiceTests` (actor,
audit), `PlatformProvisioningEndpointsTests`.
