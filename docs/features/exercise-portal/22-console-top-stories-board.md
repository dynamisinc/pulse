# Story: Console: Top Stories board

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Done
**Requirements:** PRT-004, COR-041, XC-004  ·  **Design decisions:** D5 (console conventions via F17)  ·  **Issue:** #785
**Stack:** frontend (staff)  ·  **World:** staff (COBRA)  ·  **Wave:** 4  ·  **Effort:** S  ·  **Priority:** Could (cut order 1)

## Context
PRT-004 and E3 §3: "controllers use featured-story pinning (E7) to steer what the 'public' is seeing first". F17 already lets a controller set a featured rank per item. What is missing is **one place to see and order what the portal leads with right now**, across all news outlets: the board. If it slips, per-item pinning in F17 still satisfies the requirement.

## Acceptance Criteria
- [x] **Board.** Given `/staff/top-stories`, then it lists published news items currently featured in rank order, followed by the automatic fallback the portal will use (most recent), with a divider and a text label so the controller sees exactly what participants see first; the first row is marked "Lead" in text.
  - Evidence: `features/controller/topStoriesBoard/TopStoriesBoard.test.tsx` "order"; `boardModel.test.ts` (rank, ties by recency, recency fallback, one Lead, disabled outlet, 7 slots).
- [x] **Pin and unpin.** Given a published news item in the add list, when the controller pins it, then it receives the next rank through F07 `feature`; unpin clears it; retracted items cannot be pinned and fall off the board when retracted.
  - Evidence: `TopStoriesBoard.test.tsx` "pin and unpin" and "retracted items" (a pin of a just-retracted story is refused; a retracted story is never listed; a `ContentRetracted` frame drops the row from the open board); "live frames" (cache filter, in-flight read, throttle).
- [x] **Reorder.** Given the featured list, then rows reorder with Move up / Move down (keyboard-operable, drag optional) and the change persists through F07's atomic `POST /api/content-items/feature/reorder { ids[] }` (FU-8 resolved); a `409` (an item was retracted or re-ranked by another controller) applies nothing, refetches and shows a visible message.
  - Evidence: `TopStoriesBoard.test.tsx` "reorder" (Enter / Space, disabled ends, focus kept, 409 applies nothing + refetch + visible polite message); `reorderService.test.ts` (live route, body, 409). See the build note on what the server 409 does not cover.
- [ ] **Participant parity.** Given any change, then "Preview as participant" shows the real portal's Top Stories module via preview-as-participant (COR-041) and its order matches the board; the board itself never renders participant styling.
  - NOT MET. The only COR-041 mechanism on main (`features/staffShell/components/PreviewAsParticipant`) stages the Social channel only; it cannot be pointed at `/portal`. The portal module (09) and the mount (17) are merged. No preview button is offered. The board's order rule is tested against the F06 ordering it mirrors, not against the module. Covered by [story 24](24-staff-portal-preview.md) (see Closeout).
- [x] **Staff-only fields.** Given the board, then rank and `background` are shown to staff (the `background` tag is read-only here; F17 owns editing); neither is ever sent to a participant.
  - Evidence: `TopStoriesBoard.test.tsx` "shows rank and background"; `topStoriesBoard.static.test.ts` (no participant content key list, portal / news / channel-data module reads `featuredRank` or `background`).
- [x] **Roles, two worlds, a11y.** Given the surface, then it is COBRA components only, controller/planner only, status shown as text + icon, labelled controls, announced results, clean axe (NFR-001); each pin/unpin is a server-audited command (F07).
  - Evidence: `features/staff/staffRouteRegistry.topStories.test.tsx` (controller and planner only); `topStoriesBoard.static.test.ts` (only MUI `Box`, no MUI icons, no participant imports); `TopStoriesBoard.test.tsx` "roles and accessibility" (axe, colour contrast off under jsdom). The audit event is emitted by F07 on the server (not re-tested here).

## Closeout (2026-12-24)
Merged (#1017). **Participant parity** stays unticked: staff cannot preview the portal as a participant, because the preview host (`staffShell/components/PreviewAsParticipant`) stages Social only. Tracked in [story 24](24-staff-portal-preview.md) (a portal preview host for 16 and 22), not part of story 23. Until then, staff check the portal from a participant or view-only session.

## Out of Scope
Authoring and the `background` toggle (F17), scheduling a pin for a scenario time, pinning press/weather items (Q-E3-9), the participant module (09).

## Technical Notes
Files: `features/controller/topStoriesBoard/**`. React Query on F07 list/feature endpoints with guards; reuse F17 list row components. Orchestrator adds the registry entry.

## Dependencies
F07 (`feature`, list), F17. Uses F07's `feature/reorder`. Can run with 17-19, 21.

## Build notes
- **Superseded 2026-12-31:** a planner may pin and reorder while the exercise is in build (ADMIN-IDENTITY-MODEL §8.2).
- **Planner is view-only.** F07's `feature` and `feature/reorder` are controller-only on the server (`EngineCockpitControllerRoleFilter`), so a planner sees the board with no buttons (`useCanControl()`).
- **Hidden with Portal.** The registry entry is declared only while `isChannelOffered('portal')` (`core/config/offeredFeatures.ts`). Tom turned Portal on for the January training (2026-12-24), so the nav item and route are offered.
- **Lost-update window (open).** `feature/reorder` has no order version: it answers 409 for a retracted item or a concurrent save, not for a list built from an old view. The board re-reads before a reorder and sends nothing if the pinned order changed, but a change by another controller between that read and the server applying the reorder is lost: a story they pinned in that window is unfeatured, and a story they unpinned in that window is featured again. Nobody is told. **Backend follow-up:** an optional `expectedIds` (or a featured-order version) on `ContentFeatureReorderRequest`, answering 409 on a mismatch.
- **Page size.** The staff list returns at most 200 published news items, the most recently *created* (not published). At that raw count the board says the Lead and order may be wrong and refuses pin and reorder. It also refuses a reorder when a returned row could not be read, or a featured row is not one the board shows. More than 50 pinned stories cannot be reordered (server 400); the board says so.
- **Pin does not compare order.** A pin re-reads for the story's status and the next rank only.
- **Live.** A retraction arrives on the channel stream; another controller's pin or reorder arrives on the 4 s poll (F07 broadcasts no frame for a featured change).
- **Mock.** `contentMock.mockReorderFeatured` mirrors the live reorder.
