# Story: Staff zone admin

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Built (branch `claude/weather-13-zone-admin`; pending review and the registry entry)
**Requirements:** WX-004  ·  **Design decisions:** D4-009  ·  **Issue:** #764
**Stack:** frontend  ·  **World:** staff (COBRA)  ·  **Wave:** 5  ·  **Effort:** S

## Context
Controllers define the exercise's named locations (city/county zones) before authoring weather. A small admin panel over the zone API (02): list, add, rename, reorder, set default, delete.

## Acceptance Criteria
- [x] **List and create.** Given a controller, then the zone panel lists zones in order (name, slug, kind, default marker as icon + text) and "Add zone" creates one with name + kind (slug auto-derived, editable until first use); an empty state explains that weather products need at least one zone.
- [x] **Edit, reorder, default.** Given a zone, then rename, change kind/description, reorder (keyboard-operable up/down controls, not drag-only) and "Make default" work, with `version` conflicts (409) prompting a reload.
- [x] **Delete with consequence.** Given a zone referenced by published items, then delete shows how many it affects and requires one explicit confirmation; after delete it disappears from participant selectors but historic products keep their zone names (XC-010, per story 02).
- [x] **Access and staff world.** Controllers can mutate; read-only roles see the list only; every control uses `@/theme/styledComponents` + FontAwesome, is keyboard-operable with visible focus, never color-only, axe clean.
- [~] **Placement.** The panel is reachable from the weather timeline panel (12) and the product editor's "add a zone first" prompt (11) without leaving the console; it is also a staff-registry entry the orchestrator adds.
- [ ] **User guide.** Adds a zone-setup section to the weather guide page or states "no guide impact".

## Out of Scope
Geometry, import, per-zone styling, zone templates by scenario (parked; see story 15 stretch for a seeded sample).

## Technical Notes
Files: `src/frontend/src/features/weather/staff/zones/**`. `useZones` (read) is owned by story 03; this story owns only `useZoneAdmin.ts*` (mutations).

## Dependencies
02 (API; mock until live), 03 (`useZones`), F17 (staff registry). Can run with 08, 09, 10, 12.

## Delivery notes

**Built.** `src/frontend/src/features/weather/staff/zones/`: `ZoneAdminPanel` (list, add, edit, move up/down, make default, delete), `ZoneFormDialog`, `ZoneAdminDialog` (the panel in a dialog), `WeatherZoneAdminRoute` (a standalone page, not registered), `useZoneAdmin` (read + mutations), `zoneAdminService`, `zoneAdminTypes`. Controllers get the controls (`useCanControl`); other roles see the list only. The mock adapter now serves a stateful zone store (`mocks/weatherZoneStore.ts`) so the participant list, the staff list and the admin agree.

**Placement.** The editors' "add a zone first" prompt now has a "Manage zones" button that opens `ZoneAdminDialog` inside the console. After any write the whole weather read root is invalidated, so the editors' picker (and the participant zone list and site reads) refresh with no reload. Not done (ticked `[~]`): the link from the timeline panel (story 12 is not built) and the staff-registry entry, which is orchestrator-owned. The entry to add in `features/staff/staffRouteRegistry.tsx` points `element` at `<WeatherZoneAdminRoute />` (from `@/features/weather/staff/zones`) with `allowedRoles: ['controller', 'evaluator', 'planner']` (read-only for non-controllers), `group: 'conduct'`.

**Deviations.**
1. **Slug is editable only while adding.** The story says "editable until first use". Story 02's API refuses any slug change after create (`SlugImmutableMessage`), so the edit dialog shows the slug read-only with the reason. On add, the slug follows the name until you edit it by hand.
2. **No usage count on delete.** Story 02 has no count of items that use a zone, so the confirmation cannot say "affects N". It says the count is not available, and what does happen (participants and editors can no longer pick the zone; existing products and forecasts keep the name; deleting the default promotes the next zone). `WeatherZoneStaff.usageCount` is optional and, when the server starts sending it, the dialog shows it. The delete is not refused, because the server allows it and historic products keep their names (XC-010). Open: add `usageCount` to `WeatherZoneStaffDto`.
3. **No reorder or set-default routes.** Both are a PUT with `sortOrder` / `isDefault`. A move rewrites only the zones whose order changes (two for a swap), one after another; a failure midway stops and the list is reloaded.
4. **User guide:** no weather guide page exists yet, so the zone-setup section is not written (AC left open).
5. **Planners** can open the registry entry read-only but cannot change zones: the server's write routes are controller-only.
