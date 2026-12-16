# Story: Provision and re-invite from the platform

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §6.1 (P4, P5, invite authority, reasons), §6.3, §8.1, §8.2, §13 D10, D11, T2  ·  **Issue:** #917
**Stack:** backend  ·  **Review tier:** Tier-2 (invite authority, take-over path)  ·  **Wave:** P3  ·  **Effort:** M

## Context
Creating an organization and re-issuing its first admin's invite are what Dynamis does today with `curl`.
This story moves the logic into one actor-aware service shared by the new platform routes and the ops routes,
and **narrows re-issue to unused organizations**: today it reaches any never-activated org admin, which, while
no mailer is configured, hands the caller a link to a seat in a live customer org (review H-2).

## Acceptance Criteria
- [ ] **Refactor:** `OrganizationProvisioningService.CreateAsync(request, actor)` and
      `.ReissueAdminInviteAsync(slug, adminEmail, actor)` hold the logic now in `OpsOrganizationService`; the ops
      endpoints become thin callers with `Actor.OpsSecret`. Existing ops tests pass, except the re-issue cases the
      new rule below changes (updated deliberately, noted in the PR).
- [ ] `POST /api/platform/organizations {name, adminEmail, adminDisplayName?}` → the ops route's validation, body
      and errors, `actor = Actor.PlatformAdmin(id)`.
- [ ] `POST /api/platform/organizations/{slug}/admin-invite {adminEmail}` and the ops route both apply the
      **unused-organization rule**: succeed only when the org owns **no exercise** in any state **and** no `Person`
      in it has a password or a non-Pulse subject; otherwise `409 organization-in-use`. Plus #847's existing
      refusals and the bare 404 for an unknown slug or an email that is not an org admin there. Tests: an org with one
      exercise → 409; an org where a second admin activated → 409; an email that is not an org admin → 404.
- [ ] P4/P5 on a disabled organization → `409 organization-disabled`.
- [ ] **CR-001 unchanged:** `inviteUrl` only while `IPulseMailer.IsConfigured` is false; otherwise emailed with
      #895's `FirstAdminInvite` template.
- [ ] **Invite authority:** platform-issued tokens set `IssuedByPlatformAdminId`; `IssuedByPersonId` stays null.
      (Voiding on the admin's disable is story 07.)
- [ ] **Audit:** `platform.org.created` / `platform.org.invite-reissued` / `platform.org.refused` (with the error
      code) for platform callers, and the same kinds with `ActorKind = opsSecret` for ops callers. The dual-written
      `OrgAuditEvent` (`org.organization.created`, `org.invite.issued`) carries `{actor: "dynamis"}` (D10). No
      payload contains a link or token.
- [ ] The customer's org audit view (where shown) renders the actor as "Dynamis".
- [ ] User guide: the org-admin guide page that shows the audit names the "Dynamis" actor; `OPERATE.md` notes the
      new `organization-in-use` refusal on the ops route.

## Out of Scope
Adding an org admin to a used org (D2); org rename.

## Technical Notes
Platform endpoints live in `Features/Platform/Organizations/` and never reference `BootstrapSecretGate`.

## Dependencies
01, 03. #895 for the emailed path (the code handles both).

## Tests
`OrganizationProvisioningServiceTests` (actor, unused rule, audit), `OpsOrganizationServiceTests` (updated
re-issue cases), `PlatformProvisioningEndpointsTests`.
