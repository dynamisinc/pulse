# Story: Console: portal setup

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Done
**Requirements:** PRT-002, PRT-003, PRT-022, COR-041, XC-004  ·  **Design decisions:** D5 (console conventions via F17)  ·  **Issue:** #780
**Stack:** frontend (staff)  ·  **World:** staff (COBRA)  ·  **Wave:** 3  ·  **Effort:** L

## Context
The planner's/controller's screen for everything portal-specific that is not content: the masthead (city, name, tagline, logo), which modules show and in what order, and the Resources shelf. Staff world: COBRA, dense, keyboard-first, desktop-first, never confusable with a participant view; the participant rendering is shown only through preview-as-participant (COR-041). The module order/toggle UI is cut-order item 6: without it the layout is fixed and channels still hide via enablement.

## Acceptance Criteria
- [x] **Masthead form.** Given the surface at `/staff/portal-setup`, when a controller or planner edits city, portal name, tagline and logo (image upload through the media pipeline), then it saves via `PUT /api/portal/config` with `version`; the live default is shown as "Atlanta Today" style from the city; a blank city shows a visible "City not set: participants will see 'Local Today'" notice (text, not color-only; Q-E3-1).
  - Evidence: `PortalSettingsForm`; `PortalSetup.settings.test.tsx` ("saves the whole config with the version it read", "shows the live default name", the logo upload / remove / stored-id tests). With a portal name set and no city, the notice names that name instead of 'Local Today', because that is what participants see.
- [x] **Modules.** Given the five module rows (Top Stories, Social Stream, Press Room, Weather, Trending), then each has an on/off switch and Move up / Move down buttons (keyboard-operable, no drag-only), a row whose source channel is disabled is shown disabled with the reason ("Press Room channel is off"), and order and flags save as one change.
  - Evidence: `ModuleRows`; "saves order and flags as one PUT, using buttons", "disables a row whose channel is off and says why". Channel status comes from `GET /api/channel-nav-config`. The whole row (switch and both move buttons) is disabled; its stored flag is kept.
- [x] **Resources manager.** Given the Resources section, then the user can add, edit (title, summary, rich body, optional image), reorder, hide and delete resources (soft delete with confirm), within the 25 limit, with server validation errors shown inline.
  - Evidence: `ResourcesManager` / `ResourceEditor`; `PortalSetup.resources.test.tsx` (add, edit, inline errors, reorder, hide, delete with confirm, 25 limit).
- [x] **Concurrency.** Given a stale `version` (`409`), then the surface shows the "changed by someone else" conflict with a reload-and-reapply option and loses no typed input.
  - Evidence: the 409 tests for the config ("keeps typed input on a 409, then reloads and reapplies", "names a field both people changed") and for a resource (reload and reapply; deleted meanwhile; stale row action).
- [ ] **Preview-as-participant (COR-041).** Given unsaved or saved settings, then a "Preview as participant" action renders the real participant portal in the staff frame's read-only stage; the preview is never restyled by COBRA and never leaks staff chrome into it.
  - **NOT MET: covered by [story 24](24-staff-portal-preview.md), the staffShell preview host for the portal (shared with 22).** `PreviewAsParticipant` / `PreviewChannelHost` mount Social only. The portal (17) and its modules (09-15) are now merged, but there is still no portal preview host. Only the resolved masthead name is shown as text. Tracked in [story 24](24-staff-portal-preview.md) with 22's Participant parity (see 22's Closeout).
- [x] **Two worlds and roles.** Given the surface, then every control is a `@/theme/styledComponents` COBRA component, it is registered via the staff route registry (orchestrator seam) for `controller` / `planner` only, and a participant or evaluator cannot reach it; a static test forbids participant-world imports.
  - Evidence: `portalSetup.static.test.ts`; `staffRouteRegistry.portalSetup.test.tsx` (controller and planner; evaluator and org admin refused; no entry while Portal is hidden). COBRA has no switch or dialog component: the switches are MUI `Switch` under the COBRA theme (as `PersonaCastToggle`), and the delete confirmation is the shared `ContentDialog`.
- [x] **A11y.** Given the surface, then every field is labelled, errors are announced, focus order is logical, status chips carry text, and axe is clean (NFR-001; the evaluator/staff-side gate).
  - Evidence: the axe test (page, editor open, delete dialog; colour contrast is off in jsdom), labelled fields, `role="alert"` / `role="status"` messages, focus moves tested. No browser or screen-reader pass was done.

## Out of Scope
Display control (20, Deferred post-December), pinning stories (F17, 22), enabling channels (exercise settings), `band`/`grid` layouts and skin editing beyond logo (the token overrides stay API-only in December).

## Technical Notes
Files: `features/controller/portalSetup/**`. COBRA only; React Query against the axios client with the PC-3 guards (fixtures until 03/04 are live); FontAwesome icons; MUI 9 `sx`-only. Orchestrator adds the registry entry.

## Dependencies
03, 04, 07 (module ids), F17 (console conventions, preview frame). Can run with 09-15.

## Build notes (#780)
- Built stacked on story 03 (PR #813, since merged). Files: `features/controller/portalSetup/**`, plus one conditional entry in `staffRouteRegistry.tsx` (orchestrator-owned).
- **Gated with Portal.** The route is declared only while `isChannelOffered('portal')`. Tom turned Portal on for the January training (2026-12-24), so it is offered.
- **Roles** match the server: 03 and 04 writes are `PlannerOrController`, so both roles edit everything. Evaluators are not offered the surface.
- Masthead and modules are one form and one `PUT`; `layoutKey` and `skinOverrides` are echoed. Query keys are `['portal-setup', exerciseId, …]`, separate from the participant `GET /api/portal`.
- No client telemetry; the server emits `portal_config_changed`. No preview is rendered, so no `portal_view` can come from this screen. **For the preview follow-up:** `PreviewTelemetryMute` mutes participant-kind actors only, so the portal preview must be checked to emit `portal_view` / `portal_module_click` / `resource_view` with a participant actor (or not at all).

## Follow-ups (not built)
- Preview host for the portal in `staffShell` (with 22): [story 24](24-staff-portal-preview.md).
- **API (04), additive (separate backend branch `claude/portal04-resource-media-id`):** `PortalResourceStaffDto` needs `mediaAssetId`. The console already reads `mediaAssetId ?? media.id`, so the fix works fully only once the backend field lands. Until then, a media URL signing fault still returns `media: null` and the next edit, hide or show removes the attachment. That PR should also move the field from the console's local `StaffResource` type into the PC-3 type and `portalWireContract.json` (the C# parity test reads that file, so it cannot be added from the client alone).
- **API:** resource writes emit no telemetry or audit event (04 logs them only), and `DELETE` carries no `version`.
- Authored alt text for resource images (Tom accepted title-as-alt for January).
- A leave-page guard for unsaved changes (not in the ACs).
