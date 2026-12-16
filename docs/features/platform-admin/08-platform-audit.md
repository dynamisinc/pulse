# Story: Platform audit read, log copy and alerts

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-080  ·  **Design decisions:** PLATFORM-ADMIN §8.2, §8.3, §13 D7, T11, T16  ·  **Issue:** #920
**Stack:** backend + infra  ·  **Review tier:** Tier-1  ·  **Wave:** P4  ·  **Effort:** M

## Context
Platform actions must be reviewable by Dynamis, survive tampering with the database, and raise an alarm when
they matter, without letting unauthenticated traffic flood either the table or the alerts.

## Acceptance Criteria
- [ ] `GET /api/platform/audit?org={slug}&kind=&actor={platformAdminId|ops|system}&from=&to=&page=&pageSize=`
      (≤ 200, newest first) → `{occurredAt, kind, outcome, actorKind, actorDisplayName?, organization?: {name,
      slug}, targetAdminDisplayName?, reason?, ticket?, correlationId}` through a field allow-list; raw payload never
      returned.
- [ ] No route updates or deletes `PlatformAuditEvent` (route-table test); the `DENY` from 01 is re-asserted here.
- [ ] Every `PlatformAuditWriter` write is also a structured `PlatformAudit` log event (same fields, denylist applies).
- [ ] **Pre-auth refusals are logs only, aggregated:** exchange refusals, other kinds probing platform routes and
      wrong ops secrets are counted per source per minute in the log, never one database row per request (test: 100
      refused exchanges add zero rows).
- [ ] **Alert rules** (`infrastructure/modules/alerts.bicep`, per environment, to the Dynamis ops action group): any
      `platform.admin.created`; any `platform.admin.disabled`/`enabled`; any `platform.org.disabled`; any break-glass
      call; a burst of wrong ops secrets; exchange refusals for tokens from the right tenant.
- [ ] `OPERATE.md`: where the audit is, how to query it in App Insights, who receives which alert.
- [ ] User guide: no customer guide impact (the console guide is story 12).

## Out of Scope
Exporting the audit.

## Dependencies
01, 03.

## Tests
`PlatformAuditQueriesTests`, `PlatformAuditLogMirrorTests`, `PreAuthRefusalAggregationTests`; alert rules checked
manually on UAT.
