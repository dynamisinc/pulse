# Story: Portal mount, landing and telemetry

**Feature:** Exercise portal  ·  **Epic:** E3  ·  **Phase:** 3 — December release (Tom, 10/21)  ·  **Status:** Done
**Requirements:** PRT-001, PRT-006, PRT-020, PRT-021, XC-001, XC-004, COR-053, NFR-001, NFR-008  ·  **Design decisions:** D2-001, D2-004, D7-001  ·  **Issue:** #781
**Stack:** frontend  ·  **World:** participant  ·  **Wave:** 4  ·  **Effort:** L

## Context
Assembles the portal: registers the `portal` channel with F12's router, fetches `PortalDto`, and composes skin → world-state → masthead (+ alerts entry) → layout with the registered modules. F12 already decides *where* a login lands (portal if enabled, else Social, PRT-001); this story supplies the surface it lands on and proves the whole front door end to end. **Pilot mode is untouched**: with only `social` enabled nothing here is reachable.

## Acceptance Criteria
- [x] **Registration.** Given `registerChannel({ id: 'portal', pathPrefix: '/portal', element: createElement(PortalChannel), themeScope: PortalThemeScope }, import.meta.hot)`, when the channel is enabled, then `/portal` mounts `PortalChannel` and the shell's nav lists "Portal"; when disabled, `/portal` renders `ChannelNotFound` (participant world) and Social stays the landing exactly as in pilot mode. *(Amended 12/22, see Build notes.)*
  - `PortalChannel.mount.test.tsx` "registers portal once ...", "pilot mode (social only) ...", and the enabled-set matrix.
- [x] **Landing (PRT-001).** Given a participant signs in (personal link, day word, password) on a portal-enabled exercise, then they arrive at `/portal`; a deep link they opened before sign-in (e.g. a news permalink) wins over the landing (F12 rule); a read-only shared session also lands on `/portal` and sees no affordances; a Staged exercise renders the portal with whatever is published.
  - `PortalChannel.mount.test.tsx` "lands on /portal from /" (participant and read-only), "offers no write affordance" (the portal frame only, with fixture modules; the real modules are covered in 23), "a deep link wins" (an in-session deep link only, not sign-in plus return-to; covered in 23). Return-to after sign-in is F12's (`completeSignIn`, `returnTo` tests), unchanged: all three sign-in methods go to the remembered path or `/`.
  - A Staged exercise: the portal has no status branch, so it renders what the server and modules publish (the `normalDay` fixtures are the Staged shape). Not separately exercised with a Staged clock or status.
- [x] **Assembly.** Given `GET /api/portal`, then the page renders masthead, then the modules in server order, inside `WorldStateFrame`; while loading it shows a skeleton in the portal's tokens; on error or an out-of-shape payload it shows a calm in-fiction "temporarily unavailable" with a retry, never a COBRA error and never a blank page.
  - `PortalChannel.mount.test.tsx` "assembly": server order, skin overrides, skeleton, the three failure shapes with retry.
- [x] **Chrome and nav (PRT-020/021).** Given the portal, then compliance chrome and the single alert bar frame it (shell-owned, unchanged), the shell strip is the cross-channel nav, and the portal adds no second nav; module "See all →" links appear only for enabled channels; the nav, the module list and the routes agree (an integration test over the enabled-set matrix).
  - `PortalChannel.mount.test.tsx` "one alert bar ... no second nav" and the matrix over all 16 source-channel subsets (nav, module headings, "See all" hrefs, every channel route). Compliance chrome is the shell's and untouched.
- [x] **Telemetry (XC-004).** Given the portal is mounted, then one `portal_view` is emitted per session per mount (actor incl. the human behind a shared org account, scenario + wall time, channel `portal`); remounts within the session do not re-emit; read-only sessions emit through the existing envelope rules.
  - `PortalChannel.mount.test.tsx` "portal_view": once under StrictMode and remounts, again after a session reset, read-only as `system` + `sessionId`; nothing while loading or unavailable, exactly one once a retry shows the page. `hooks/usePortalViewTelemetry.test.tsx`: a failed build does not use up the view.
- [ ] **Live updates (PRT-006).** Given the page is open, then new content, retractions, alerts and the clock all update the visible modules without refresh (verified by a stream-driven integration test across 09-14); a reconnect converges to the server state.
  - **Partly, by design.** `PortalChannel.live.test.tsx`: publish, retraction, alert (mood, bar, entry count), clock and reconnect reach the open page through a fixture module on the real `useContentList`. Modules 09-12 are on this branch. "Across 09-14" is story 23.
- [ ] **Focus, title, two worlds.** Given a route change into the portal, then focus moves to the `h1` and `document.title` is the masthead name; a static import test asserts no COBRA and no default MUI look anywhere under `features/portal/` outside tests.
  - **Partly.** Focus and the two-worlds rule are covered; `document.title` can lose to the PWA brand head (build note "Title race"). `PortalChannel.mount.test.tsx` "focus and title" and the unavailable/retry cases. Two worlds: `staffShell/twoWorldsSeparation.test.ts` (COBRA ban already covered `portal/**`; extended with a no-`@mui/*` rule outside tests). The title tests run without `ManifestHead`.
- [ ] **Mobile-first and isolation.** Given a phone at 320 px, then the portal is a usable home screen in one column; every request goes through the host-scoped API with no exercise id, and a session of exercise B on host A never renders A's data (covered in 23).
  - **Partly.** One column below 1024 px and no fixed widths are 06/07's static rules; the request carries no exercise id (`PortalChannel.mount.test.tsx` "XC-001"). A real 320 px browser pass and the cross-exercise host test are story 23.

## Closeout (2026-12-24)
Merged (#1030). Three ACs are part-met by design and their remainder is carried by [story 23](23-portal-conformance.md) (#786, Not Started):
- **Live updates (PRT-006):** the stream-driven proof across all of 09-14 on the real modules.
- **Focus, title, two worlds:** `document.title` against the PWA brand head ("Title race").
- **Mobile-first and isolation:** a real 320 px browser pass and the cross-exercise host test.

## Out of Scope
The kiosk-lite frame (18; its `KioskGate` is wired by the orchestrator above this channel at `/portal`, `PortalChannel` itself has no `display=1` logic), F12's router internals, the module implementations, console surfaces, the `band` / `grid` layouts.

## Technical Notes
Files: `features/portal/PortalChannel.tsx`, `features/portal/hooks/usePortal.ts*`, `features/portal/index.ts`. The orchestrator owns `features/portal/modules/index.ts` (registrations) and the single `registerChannel()` line in F12's registry. Reuse F15 telemetry emitter conventions and `RouteFocusScope`.

## Dependencies
03, 06, 07, 13, 14, F08, F12, F15, modules 09-12 (via the registration seam; fixtures otherwise). Can run with 18, 19, 21, 22.

## Build notes
- **Files** (`features/portal/`): `index.ts`, `PortalChannel.tsx`, `PortalStates.tsx`, `PortalChannel.module.css`, `hooks/{usePortal, usePortalViewTelemetry, useFocusOnSettle}.ts`; test-only `layout/testing/portalFixtureModules.tsx`. `App.tsx` gained one line, `import './features/portal'`.
- **Registration AC amended:** `themeScope` is the pass-through `PortalThemeScope`, not `PortalSkinScope`. The router renders a theme scope with no props, so a `PortalSkinScope` there would drop the server's `skinOverrides`. The page mounts `PortalSkinScope` itself once it has the DTO. Loading and unavailable use the default portal tokens.
- **Resources shelf (story 15) mounted:** `PortalChannel` routes `/portal` (home), `/portal/resources/*` (`ResourcesPage`, outside the skin, world-state frame and masthead, D2-007) and `*` (`ChannelNotFound`). When `hasResources`, the home page has the hairline link (`PortalLayout`'s `after` slot) and a `<footer>` link inside the world-state frame; otherwise there is no footer element. The shelf makes no `GET /portal` read and emits no `portal_view` (it has `resource_view`). Covered by `PortalChannel.mount.test.tsx` "Resources shelf".
- **For story 18 (kiosk):** the kiosk never shows non-fiction (15, Out of Scope). `KioskGate` wraps the whole channel element, so it must also keep `display=1` from showing the two shelf links or `/portal/resources`.
- **Module registrations:** `modules/index.ts` (orchestrator-owned) registers stories 09 (top stories), 10 (social stream, trending), 11 (press latest) and 12 (weather), and `features/portal/index.ts` imports it. `PortalChannel.modules.test.tsx` renders the real modules through the mount.
- **Telemetry:** `portal_view` is emitted once the page has its data, and is deduplicated per exercise + account in module memory and cleared by `registerSessionReset`. A full page reload counts again.
- **Focus:** a channel switch is the router's `useChannelSwitchFocus`; `useFocusOnSettle` moves to the `h1` when data lands and focus is on `body` or on a scope containing the portal (the `/` landing).
- **Watermark (NFR-008, D2-008):** 17 draws no hero, so it adds no slot. The masthead keeps 06's slot for a `hero`, and the lead hero's chip is story 09's.
- **Title race (follow-up):** `useChannelTitle` can save `Pulse` as the previous title before `ManifestHead`'s async `applyBrandHead` sets the brand title. The brand title then overwrites the masthead name, and leaving the portal restores the stale `Pulse`. The fix is order-independent title ownership in shared code; neither file is changed here.
- **`portal_view` scenario time (follow-up):** `scenarioNow()` is the wall clock until the first `GET /clock` lands, and the one-shot view can be stamped before it does. The clock layer has no "first read settled" signal (`isSynced` stays false for an unstarted clock, and an unchanged state notifies nobody), so the hook does not wait. Follow-up: expose that signal in `core/clock` and add it to the hook's `enabled` gate.
- **Live config:** there is no push for the portal config. `GET /portal` is re-read on every mount; a changed masthead or a newly enabled module appears on the next visit (a disabled channel's module drops live, 07).

## Browser check (mock dev server)
Temporary edits; revert them all afterwards.
1. `participant-shell/channelNavConfig.ts`, `MOCK_CHANNEL_NAV_CONFIG`: `enabled: true` for `portal` (and `news`, `press`, `weather` for the full nav).
2. `core/auth/mockSession.ts` stays `participant`; set `isReadOnly: true` to check read-only.
3. The real modules render on the mock dev server once Portal is enabled (step 1); a module shows only while its channel is enabled too. No code changes are needed. On the default mocks, Top Stories and Latest from Pulse show; Press latest and Trending have nothing to show and stay hidden. Weather shows while the Weather channel is enabled too.
4. `npm --prefix src/frontend run dev`, open `http://localhost:5198/`: it redirects to `/portal`. Check 320 px too.

## Deviations
1. **Social "See all" (07's `layout/channelHome.ts`):** was `/`, which is the landing entry and so returned to the portal. Now `/home`, the same path as the shell nav. Found by the enabled-set matrix.
2. **Focus:** `RouteFocusScope` itself is not mounted inside the channel (it focuses its own wrapper on mount and would take focus from the `h1`). The app's existing one is used with the router's hook, as News does.
