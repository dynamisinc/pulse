# Story: Waiting for access after a work account sign-in

**Feature:** Identity, auth & roles  ·  **Epic:** E1  ·  **Status:** In Review
**Requirements:** COR-010, COR-018
**Stack:** fullstack  ·  **Review tier:** Tier-2 (isolation)  ·  **Follows:** 19 (people directory), 32 (work account sign-in)

## Context
Before this, an administrator had to invite every staff member first. Now somebody from a trusted organization signs in with
their work account and waits for a role, as in Cadence.

## Acceptance Criteria
- [x] **No access until somebody acts.** A person without a role gets no session. They read "Your account is waiting for
  access" and what happens next.
- [x] **In their own organization only.** Somebody new is listed where an enabled administrator has an address in the same email
  domain. With several such organizations the address (`/o/:slug` or an exercise's) decides, and with none nobody is created.
- [x] **An administrator sees them.** People lists them first, marked **Waiting for access** in words and with an icon.
- [x] **An administrator decides.** A role in an exercise or **Make admin** lets them in without a password.
- [x] **Disable and delete last.** Neither lets the same work account come back by itself. Enabling or inviting them does.
- [x] **Once each.** Signing in again, or in two tabs, adds nobody twice.

## Out of scope
- An open sign-up form, and participants (COR-011).
- Telling administrators by email that somebody waits.
