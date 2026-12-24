# Story: Resources API

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Complete
**Requirements:** PRT-022, NFR-004, XC-001, XC-002, XC-010  ·  **Design decisions:** D2-007  ·  **Issue:** #770
**Stack:** backend  ·  **World:** foundation (non-fiction content; staff write, participant read)  ·  **Wave:** 2  ·  **Effort:** M

## Context
PRT-022: an optional Resources area for exercise-supplied non-fiction materials (quick-start guide, ground rules), kept visually and structurally separate from fictional content. Resources are **not** `ContentItem`s (they must never enter the fiction pipeline, the alert source or E10 signal/noise); they are `PortalResource` rows with their own small API.

## Acceptance Criteria
- [x] **Staff CRUD.** Given a controller or planner, when they create, edit, reorder (`/reorder`) or delete a resource, then `Title` (≤ 120), `Summary` (≤ 300), `Visible` and `SortOrder` persist, a stale `version` is `409`, and the exercise holds at most 25 resources (`400` beyond).
- [x] **Sanitization (NFR-004).** Given `bodyHtml`, then it is sanitized once server-side with the F04 rich-body profile (script, handlers, `javascript:` URLs, forms and iframes stripped; links must be host-relative, so external `https://` links are removed, Q-E3-8); a stored script never executes in another session.
- [x] **Media.** Given `mediaAssetId`, then it must be an image in this exercise through the existing media pipeline (sniffer, size cap, malware path); a `document` (PDF) asset is accepted only once press 02 lands — **press 02 is now the download-only attachment kind (Q-03, Tom 10/29), which is exactly what a resource needs** — behind a feature flag in this story (default off), otherwise `400`; the shelf links it as a download, never inline.
- [x] **Participant read.** Given a participant session, when `GET /api/portal/resources` is called, then only `Visible`, non-deleted rows of **this** exercise return in `SortOrder`, as `PortalResourceDto` (no `version`, no staff fields, no wall clock); `GET /{id}` for a hidden, deleted or other-exercise id is the same 404.
- [x] **Gate.** Given the `portal` channel is disabled, then participant reads are 404 while staff authoring still works.
- [x] **Soft delete (XC-010).** Given a delete, then the row is retained and excluded from participant and default staff lists.

## Out of Scope
The shelf UI (15), the console manager (16), external links, versions of a resource, and any in-fiction content.

## Technical Notes
Files: `Features/Portal/Resources/**`. Reuse `PostSanitizer` via the F04 profile mechanism (do not fork), `Features/Media/*`, the staff filter pair from 03. Tests in the standing isolation suite style.

**As built (#770).** `GET /api/portal/resources[/{id}]` is ONE route per path for both worlds (PC-4 puts the staff GET on the participant path): a caller with no staff session gets `PortalResourceDto` (visible only, behind `RequireChannelEnabled('portal')`); any enrolled staff role gets `PortalResourceStaffDto` (hidden rows included). **For 15/16:** a staff session previewing the participant shelf therefore receives the staff shape, so 16's preview-as-participant (or 15's shelf) must filter on `visible` itself; a reorder bumps `version` on every moved row, so 16's manager reloads versions after a reorder. The PDF flag is `Portal:Resources:DocumentAttachmentsEnabled` (default false); the body profile is `portal-resource` (F04 rich-basic, host-relative links only).

**Build note (story 16 Gate-1 W-2).** Staff DTO gains `mediaAssetId` (story 16 Gate-1 W-2), mirroring 03's `logoMediaId`: `PortalResourceStaffDto.mediaAssetId` is the STORED asset id, set whether or not `media` could be signed, so 16's full-replace `PUT` that echoes it never erases an attachment after a signing fault. When signing succeeds the participant `PortalResourceDto` already carries the asset id as `media.id` (FC-3, by design); what is staff-only (XC-002) is the `mediaAssetId` key and an id with no signed media behind it, so a participant read names no unsigned attachment. `PortalResourceDto` is unchanged. Additive in `portalWireContract.json` and `types.ts` (optional in TS). Tests: `PortalResourceEndpointsTests.ASignerFault_KeepsTheStoredMediaAssetIdOnTheStaffRead_AndNeverOnTheParticipantRead`, `PortalResourceEndpointsTests.AnImageOfThisExercise_IsAttached_AsInlineMedia`, `PortalContractParityTests.SerializedKeys_EqualTheGoldenKeySet`.

## Dependencies
01, 02, F04 (sanitizer profile), F08. PDF attachments: press 02 (flagged off until then). Can run with 03, 06, 07.
