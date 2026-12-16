# Story: Platform audit read and out-of-database copy

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-080  ·  **Design decisions:** PLATFORM-ADMIN §8.2, §8.3, §13 D7, T11  ·  **Issue:** —
**Stack:** backend + infra  ·  **Review tier:** Tier-1  ·  **Wave:** P4  ·  **Effort:** M

## Context
Platform actions need to be reviewable by Dynamis, and the record must survive someone tampering with the
database.

## Acceptance Criteria
- [ ] `GET /api/platform/audit?org={slug}&kind=&actor={platformAdminId|ops|system}&from=&to=&page=&pageSize=`
      (page size ≤ 200, newest first) → `{occurredAt, kind, outcome, actorKind, actorDisplayName?,
      organization?: {name, slug}, targetAdminDisplayName?, reason?, correlationId}`. Payload fields are
      projected through an allow-list; the raw JSON is never returned.
- [ ] No route updates or deletes `PlatformAuditEvent`; a route-table test asserts it.
- [ ] Every `PlatformAuditWriter` write also emits a structured log event in category `PlatformAudit` with the
      same fields (no token, link, secret or password; the 01 denylist test covers the log too).
- [ ] Infra (`infrastructure/modules/alerts.bicep`): App Insights alert rules for any `platform.org.disabled`,
      any `ActorKind = opsSecret`, any `platform.admin.*`, and more than 5 `platform.signin.refused` in 10
      minutes, routed to the Dynamis ops action group. Parameterized per environment.
- [ ] `OPERATE.md`: where the platform audit is, how to query it in App Insights, and who receives the alerts.

## Out of Scope
Exporting the audit; customer-facing audit UI changes beyond the actor label (05).

## Dependencies
03 (gate), 01 (writer).

## Tests
`PlatformAuditQueriesTests`, `PlatformAuditLogMirrorTests`; manual check of alert rules on UAT after deploy.
