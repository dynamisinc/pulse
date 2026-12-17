# Story: Staff zone admin

**Feature:** Weather source  ·  **Epic:** E6  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Built (branch `claude/weather-13-zone-admin`; pending the story 12 link)
**Requirements:** WX-004  ·  **Design decisions:** D4-009  ·  **Issue:** #764
**Stack:** frontend  ·  **World:** staff (COBRA)  ·  **Wave:** 5  ·  **Effort:** S

## Context
Controllers define the exercise's named locations (city/county zones) before authoring weather. A small admin panel over the zone API (02): list, add, rename, reorder, set default, delete.

## Acceptance Criteria
- [x] **List and create.** Given a controller, then the zone panel lists zones in order (name, slug, kind, default marker as icon + text) and "Add zone" creates one with name + kind (slug auto-derived, editable until first use); an empty state explains that weather products need at least one zone.
- [x] **Edit, reorder, default.** Given a zone, then rename, change kind/description, reorder (keyboard-operable up/down controls, not drag-only) and "Make default" work, with `version` conflicts (409) prompting a reload.
- [~] **Delete with consequence.** (Built and tested: the count and the explicit confirmation, and the delete is refused while a product is in force. Partly met: historic products keep their zone only as a tidied-up slug on the permalink, not the stored name; see deviation 2.) Given a zone referenced by published items, then delete shows how many it affects and requires one explicit confirmation; after delete it disappears from participant selectors but historic products keep their zone names (XC-010, per story 02).
- [x] **Access and staff world.** Controllers can mutate; read-only roles see the list only; every control uses `@/theme/styledComponents` + FontAwesome, is keyboard-operable with visible focus, never color-only, axe clean.
- [~] **Placement.** The editors' "add a zone first" prompt has a "Manage zones" button that opens `ZoneAdminDialog` inside the console, and the page is a staff-registry entry (`weather-zones`, `/staff/weather-zones`, any assigned staff role; commit `215dba96`). After any write the whole weather read root is invalidated, so the editors' picker (and the participant zone list and site reads) refresh with no reload. Still open (`[~]`): the link from the timeline panel, because story 12 is not built.

**Delete guard (review CR-001, cold review H-1/H-2).** Deleting a zone hides it from the weather site, widget and permalinks while the alert bar still shows a warning in force. So: (a) the server refuses a delete while any `weather_product` naming the zone is a draft, scheduled or published (not retracted or deleted) with an expiry after scenario now or unreadable, whatever its publish time (409 with `detail`, `item` and `inForceCount`; a stale-version 409 has `item` but no `inForceCount`); (b) the dialog reads `GET /weather/timeline?zone={slug}` fresh when it opens and counts the same products: draft, scheduled or published, not retracted, not known expired (the timeline has no expiry and sets `state` only on published rows, so drafts and scheduled items always count). If any, "Delete zone" is disabled and the dialog says "N products still use this zone. Retract or delete them, move them to another zone, or let them expire, first." (A cancelled warning and its cancel notice keep blocking until they expire or are retracted, so cancelling does not unblock a delete.) with headlines marked "(draft)" or "(scheduled)". A failed or truncated read refuses too. The client may refuse a little more than the server (a published product with a `cancelled` state still counts, as it does on the server); the server's 409 is the source of truth.

**Deviations.**
1. **Slug is editable only while adding.** The story says "editable until first use". Story 02's API refuses any slug change after create, so the edit dialog shows the slug read-only with the reason. On add, the slug follows the name until you edit it by hand.
2. **Delete is refused while a product still uses the zone** (above), which the story did not say. Forecasts do not block it, and the dialog says a current forecast for the zone drops off the site. Products no longer in force keep working but the participant permalink may show a tidied-up slug instead of the zone name once the zone is gone (`zoneNamesFor`), so the copy promises no more than that.
3. **No reorder or set-default routes.** Both are a PUT with `sortOrder` / `isDefault`. A move rewrites only the zones whose order changes (two for a swap), one after another. If one fails midway the panel says so ("Some zones may have moved: the order can show by name until your next move") and reloads the list; there is no rollback.
4. **Deleting the last zone** is allowed; the dialog says the participant weather site will show "not found" and the editors are blocked until a zone is added.
5. **User guide:** no weather guide page exists yet, so the zone-setup section is not written (AC left open).
6. **Planners** can open the page read-only but cannot change zones: the server's write routes are controller-only.
7. **Mock drift.** The mock zone store is keyed by exercise and reset with the session, reserves deleted slugs, bumps the version of a zone that loses the default, and refuses a delete with a product in force. The site and summary mocks stay fixture-driven (a created mock zone has no site fixture).

**Follow-ups.** Pushing a zone change to open participant pages (they refresh on their own read) predates this story and is not done here.
