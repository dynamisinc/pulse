# Story: Resources shelf

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** In Review
**Requirements:** PRT-022, PRT-021, NFR-001, NFR-004, XC-001, XC-004  ·  **Design decisions:** D2-007  ·  **Issue:** #779
**Stack:** frontend  ·  **World:** participant (the sanctioned out-of-fiction shelf)  ·  **Wave:** 3  ·  **Effort:** M

## Context
PRT-022: an optional area for exercise-supplied non-fiction materials (quick-start guide, ground rules), "the one sanctioned immersion-adjacent surface, kept visually separate from fictional content". D2-007: it drops the news costume (system-ui, exercise-green framing, "EXERCISE MATERIALS" badge); the entry is a quiet hairline link plus a footer link, never a module competing with the news. It is the one place the fourth wall officially thins.

## Acceptance Criteria
- [x] **Entry points.** Given `hasResources: true`, then the portal shows a quiet hairline link and a footer link to `/portal/resources`; given `false` (no visible resources) or the portal disabled, then neither link renders and the route is `ChannelNotFound`.
  - *Evidence:* Component level: `resources/resources.test.tsx` "entry points" (link with/without resources, empty shelf and bare 404 are `ChannelNotFound`). On the portal (story 17 mount): `PortalChannel.mount.test.tsx` "Resources shelf" (both links with resources, neither link nor an empty footer without, disabled portal is `ChannelNotFound`). End-to-end against the live API is story 23.
- [x] **Separate look (D2-007).** Given the shelf page, then it renders in system-ui with exercise-green framing and an "EXERCISE MATERIALS" badge, **outside** the portal skin scope (no masthead, no module styling), so it can never be mistaken for in-fiction content; it imports no COBRA and no default MUI look.
  - *Evidence:* `resources/resources.test.tsx` "separate look" (badge, no banner, import/static scan, system-ui). Outside the skin scope, masthead and world-state frame on the real router: `PortalChannel.mount.test.tsx` "Resources shelf".
- [x] **Content.** Given `GET /api/portal/resources`, then it lists resources in order with title and summary; a resource opens in place (or a sub-route) with its sanitized body through `SanitizedBody` and an optional image with authored `alt`; a hidden or unknown id shows participant-world not-found.
  - *Evidence:* `resources/resources.test.tsx` "content" (order, title/summary, sub-route, `SanitizedBody`, image alt, hidden/unknown/malformed not-found, fail-closed guards, no cached copy before a fresh read, absolute signed media URLs), "freshness" (a hidden resource goes, within the app's 60 s `staleTime`, when the tab becomes visible again or the connection returns) and "offline". The "image with authored `alt`" clause: Tom 2026-12-22: title-as-alt accepted for January.
- [x] **No platform time (COR-053 boundary, C-4).** Given the page, then the platform renders no date or time of its own; any real-world times are only inside the planner's authored body text.
  - *Evidence:* `resources/resources.test.tsx` "no platform time".
- [x] **Content security (NFR-004).** Given a body that contained script or an external link at write time, then nothing executes or links out here (defense in depth with 04); no `dangerouslySetInnerHTML` outside `SanitizedBody`.
  - *Evidence:* `resources/resources.test.tsx` "content security" (script, event handlers, iframe, https / protocol-relative / mailto / tel / javascript links).
- [x] **Telemetry.** Given a resource is opened, then one `resource_view` is emitted (PC-6) per session per resource.
  - *Evidence:* `resources/resources.test.tsx` "telemetry: resource_view" (once per session + resource; list views emit nothing; shared view-only is session-level).
- [x] **Compliance chrome and nav.** Given the shelf, then the shell's compliance chrome and alert bar still frame it (PRT-021) and the shelf is **not** a channel in the nav (it is reached from the portal only).
  - *Evidence:* The folder registers no channel and renders no chrome of its own (static scan). Through the real router and shell, `PortalChannel.mount.test.tsx` "Resources shelf" finds both compliance banners and the one alert bar around the shelf, and no shelf entry in the nav. A real browser pass is story 23.
- [ ] **Mobile and a11y.** Given 320 px, then one column, 16 px minimum body, targets ≥ 44 px, correct heading order, axe clean; the badge is text, not color.
  - *Evidence:* `resources/resources.test.tsx` "mobile and accessibility" (axe, h1 focus, one heading level; 16 px / 44 px / one column pinned from the stylesheet). Real 320 px layout is end-to-end only (story 23); jsdom does no layout.

## Out of Scope
Authoring (16), the API (04), PDF viewing (until press 02), external links, kiosk display of resources (the kiosk never shows non-fiction).

## Technical Notes
Files: `features/portal/resources/**`. Reuse `SanitizedBody` (F14), `ChannelNotFound` (F12). System fonts only for the shelf.

## Dependencies
02, 04 (route; fixtures until live), F14. Can run with 09-14, 16.

## Build notes
- `features/portal/resources/`: `ResourcesPage` (mount at `resources/*`; index + `:resourceId`), `ResourcesLink` (`placement="hairline" | "footer"`), `useResources` / `useResource`. Story 17 mounted it (`PortalChannel.tsx`); see its README.
- A resource opens on a sub-route (`/portal/resources/{id}`), not in place.
- The shelf unwraps every non-in-sim link before `SanitizedBody`, which by itself keeps https / mailto / tel.
- A staff session gets hidden rows from the same routes (story 04); the shelf drops them.
- The shelf re-reads on every mount, when the tab becomes visible again (`visibilitychange`, not every window focus) and on reconnect, whatever the app's 60 s `staleTime` says. A cached resource is not shown on mount until that read answers. There is no live push, so a resource hidden while the tab stays visible remains on screen until one of those. When the tab becomes visible again, the last read stays on screen for up to one round trip while the re-read runs, so a resource hidden meanwhile is still readable for that long (accepted; being raised with the PO).
- Opening offline (the read is paused) shows the error state with "Try again" and "You appear to be offline", never a cached copy. A view already open when the connection drops keeps what it last read.
- Media URLs are the signer's absolute URLs (exempt from FC-9.3); `ContentMedia` / `resolveSafeMediaUrl` owns URL safety. Only image and document kinds are kept.
- Query keys: `['portal', exerciseId, 'resources', 'shelf']` and `[..., 'shelf', id]`.
- Each view opens scrolled to the top.

## Deviations
- **Image alt is not authored.** Tom 2026-12-22: title-as-alt accepted for January. `PortalResource` has no alt column; the server sends the resource title as `media.alt` (story 04). A screen reader therefore hears the title twice (`h1`, then the image). A decorative `alt=""` was not used: `ContentMedia` has no decorative mode (it replaces an empty alt with "Image").
- **PDF (cut-order item 4):** the DTO has no separate document field. A PDF would arrive as `media.kind: 'document'` and renders as a download-only link through `ContentMedia`. The server rejects PDF attachments unless `Portal:Resources:DocumentAttachmentsEnabled` is on (off by default), and one `media` slot means a resource has an image or a PDF, not both.
- **D2-007 copy** ("the schedule is the only page with real wall-clock time") is not rendered: the platform cannot know a planner's text holds a schedule. Open for Tom.

## Follow-ups
- **Post-January:** authored image alt. Needs a column and API field in portal 04, and an editor field in portal 16.
