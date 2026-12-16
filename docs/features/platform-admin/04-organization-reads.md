# Story: Organization reads (who am I, list, detail)

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079  ·  **Design decisions:** PLATFORM-ADMIN §6.1 (P1–P3), §6.2, §7.2  ·  **Issue:** #916
**Stack:** backend  ·  **Review tier:** Tier-1 (+ isolation checks)  ·  **Wave:** P3  ·  **Effort:** M

## Context
A platform admin needs to see which organizations exist, whether each is in use, and who its admins are,
without seeing anything inside it.

## Acceptance Criteria
- [ ] `GET /api/platform/me` → `{displayName, email, sessionExpiresAt}`.
- [ ] `GET /api/platform/organizations?search=&status=active|disabled&page=&pageSize=` (page size ≤ 100) → items
      `{name, slug, createdAt, status, disabledAt?, peopleCount, orgAdminCount, exercises: {build, staged, live,
      paused, completed, archived}}`, sorted by name. `search` matches name or slug (case-insensitive).
- [ ] `GET /api/platform/organizations/{slug}` → the list fields plus `disabledReason?`, `orgAdmins: [{displayName,
      email, status: invited|active|disabled, lastSignInAt?}]` and `isUnused` (no exercises and no active person: the P5 condition), `recentPlatformActions` (last 20
      `PlatformAuditEvent` rows for that org: kind, outcome, actor display name, reason, time). Unknown slug → bare
      404.
- [ ] **Never returned:** any exercise name, hostname, id or setting; any `Person` who is not an org admin; any
      participant, persona or content. A **DTO field allow-list test** fails if a field is added to these DTOs
      without updating the allow-list.
- [ ] Org-admin `status`: `invited` = no password and Pulse-local subject; `active` = has a password or a non-Pulse
      subject; `disabled` = `DisabledAt` set. Soft-deleted people (`DeletedAt`) are excluded.
- [ ] Every cross-tenant read uses explicit `InOrganization(orgId)` with the `PlatformScope` marker; counts come
      from a projection of `Exercise.Status` grouped by organization.
- [ ] Foreign-org test: detail for org A never includes a row from org B (seed two orgs with overlapping emails).
- [ ] Query cost: the list issues a bounded number of queries regardless of page size (no N+1; a test counts
      commands).
- [ ] **Reads of customer data are audited:** P3 writes `platform.org.viewed` at most once per admin per
      organization per hour (test: two views in an hour write one row).
- [ ] User guide: no guide impact (the console guide is story 11).

## Out of Scope
Writes (05–07); org rename (D6).

## Technical Notes
Reads only; `AsNoTracking`. Reuse `OrganizationSlug` normalization for the route value.

## Dependencies
03.

## Tests
`PlatformOrganizationQueriesTests`, `PlatformOrganizationDtoAllowListTests`, `PlatformOrganizationEndpointsTests`.
