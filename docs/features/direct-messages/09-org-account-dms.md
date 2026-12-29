# Story: DMs as an organization account

**Feature:** Direct messages  ·  **Epic:** E2  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** SOC-006, COR-018 (SOC-060)   ·  **Design decisions:** D1-007   ·  **Issue:** —
**Release scope:** Later

## Context
Org-grant holders DM as their organization. **Multi-identity grants do not exist yet**
(identity-auth-roles/09, posts/06). Until then a participant has one persona; if several accounts are bound
to one org persona they already share its inbox, each message recording the human.

## Acceptance Criteria
- [ ] A grant holder sees the conversations of each identity they hold and switches one at a time.
- [ ] A reply goes out as the identity the thread belongs to; the acting human is recorded (XC-004).
- [ ] Revoking a grant removes read and send access to that identity's conversations at once.
- [ ] Without a grant the org inbox is 404 (COR-001, per-conversation access).

## Out of Scope
JIC drafting presence, assignment or handoff (Phase 3).

## Technical Notes
Widen story 01's `IDmIdentityResolver`; no schema change.

## Dependencies
identity-auth-roles/09, posts/06, stories 01 and 04.

## Tests
`DmAccessTests`: `RevokedGrant_Returns404`, `SharedOrgInbox_AttributesEachHuman`.
