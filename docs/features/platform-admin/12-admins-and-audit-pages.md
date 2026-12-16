# Story: Platform admins and audit pages

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078, COR-080  ·  **Design decisions:** PLATFORM-ADMIN §3.3, §8  ·  **Issue:** #924
**Stack:** frontend  ·  **Review tier:** Tier-1  ·  **Wave:** P6  ·  **Effort:** M

## Context
Platform admins need to see who else holds the role, cut off a compromised colleague, and review what has
been done.

## Acceptance Criteria
- [ ] **Admins** (`/admins`): table of name, email, status, last sign-in. A note explains that access is granted
      in Entra by Dynamis IT, not here.
- [ ] **Disable** (not on the caller's own row): reason, step-up, P8. `cannot-disable-self` message; the dialog warns
      that the person is paged and only ops can undo an abuse. **Enable** on disabled rows: reason, confirm, step-up.
      The 429 cap message explains the hourly limit.
- [ ] **Audit** (`/audit`): filters for organization (search by slug), kind, actor, date range; newest first;
      paged. Each row shows time (viewer's local zone, with UTC on hover), kind as a readable label, outcome,
      actor, organization, reason. Actor `ops` reads "Break-glass (ops secret)".
- [ ] WCAG 2.1 AA as in 11.
- [ ] Guide: sections in `docs/guide/platform-console.md`.

## Out of Scope
Granting the role; exporting the audit.

## Dependencies
07, 08, 10.

## Tests
`PlatformAdminsPage.test.tsx`, `PlatformAuditPage.test.tsx`.
