# Story: Organizations pages

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-079  ·  **Design decisions:** PLATFORM-ADMIN §6  ·  **Issue:** #923
**Stack:** frontend  ·  **Review tier:** Tier-1  ·  **Wave:** P6  ·  **Effort:** L

## Context
The screen that replaces `curl`: find an organization, see whether it is in use, create one, re-send its
first admin's invite, and disable or re-enable it.

## Acceptance Criteria
- [ ] **List** (`/organizations`, the landing page): search box (name or slug), status filter, paged table with
      name, slug, status (text + icon), created, people, org admins, and exercise counts with `live`/`paused`
      called out. Row → detail.
- [ ] **Create** dialog: organization name, first admin email, optional display name. On 201: if `inviteUrl` is
      present show it once with Copy and the warning "Send this link only to {email}. It sets their password.";
      otherwise "Invite emailed to {email}". Each 4xx error code maps to a field message.
- [ ] **Detail** (`/organizations/:slug`): the list fields, disabled banner with reason and date when disabled,
      the org-admin table (name, email, status, last sign-in), and recent platform actions.
- [ ] **Re-send invite** on an `invited` admin row, shown only while the organization is unused (no exercises and
      no active admins; the detail DTO says so): confirm, call P5, show the link once or "emailed" as for create;
      `organization-in-use`, `already-active` and `person-disabled` show plain explanations ("The customer's own
      admin can re-invite from their People page").
- [ ] **Disable**: dialog explains the effects (everyone signed out, no one can sign in, data kept), requires a
      reason and typing the slug, runs step-up, then calls P6. `organization-has-active-exercise` shows "This
      organization has {n} exercise(s) live or paused. Ask the customer to end them first." `disable-rate-limited`
      shows its own message.
- [ ] **Re-enable**: reason, confirm, step-up, call P7. `disabled-by-ops` shows "This organization was suspended
      through break-glass; it can only be re-enabled the same way."
- [ ] Reasons are entered and displayed as plain text (max 500).
- [ ] No exercise names anywhere (the API never sends them; the page has no field for them).
- [ ] Every action's success shows a toast and refreshes the detail via React Query invalidation.
- [ ] WCAG 2.1 AA: table semantics, dialog focus management, status never colour-only.
- [ ] Guide: `docs/guide/platform-console.md` sections for each action, with screenshots.

## Out of Scope
Rename, delete, export (D6); adding an org admin (D2).

## Dependencies
04, 05, 06, 10.

## Tests
`OrganizationsListPage.test.tsx`, `CreateOrganizationDialog.test.tsx` (link shown once, email path),
`OrganizationDetailPage.test.tsx`, `DisableOrganizationDialog.test.tsx` (typed slug, step-up, 409 messages).
