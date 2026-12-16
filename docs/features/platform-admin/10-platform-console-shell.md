# Story: Platform console shell and sign-in

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §4, §5, §10.2  ·  **Issue:** —
**Stack:** frontend  ·  **Review tier:** Tier-2 (auth, two-worlds)  ·  **Wave:** P5  ·  **Effort:** M

## Context
The platform console is a staff surface on its own host. It must look like COBRA staff tooling and yet never
be mistaken for an organization's console, and it must never mount anything else.

## Acceptance Criteria
- [ ] **Host switch (orchestrator wires it in `App.tsx`):** when `window.location.host` equals the configured
      platform host, the app mounts **only** the platform route tree (`/`, `/organizations`, `/organizations/:slug`,
      `/admins`, `/audit`, `/signed-out`); participant and staff trees are not mounted and their routes 404.
      On any other host the platform tree is not mounted. Tests cover both.
- [ ] **Sign-in:** MSAL (`@azure/msal-browser` + `@azure/msal-react`), auth code + PKCE, redirect flow, scope
      `VITE_PLATFORM_API_SCOPE`; then `POST /api/auth/platform/exchange`. The Pulse token is held in
      `sessionStorage` under a platform-only key; the staff/participant token stores are never read or written.
- [ ] **Renewal:** 5 minutes before `expiresAt`, acquire a token silently and exchange again; on failure
      (interaction required, 401) go to a "Session ended — sign in again" page. No Pulse refresh token is used.
- [ ] **Step-up helper** `requestStepUp()`: acquires a fresh token with `prompt=login` (or `max_age=600`) and
      returns it for the `X-Platform-Step-Up` header; a `401 step-up-required` from the API re-runs it once.
- [ ] **Sign-out:** `POST /api/auth/logout`, clear the platform key, MSAL `logoutRedirect` scoped to the local
      account only.
- [ ] **Chrome:** COBRA theme; a persistent top band reading **"Pulse Platform — Dynamis staff only"** with an
      icon and text (not colour alone, NFR-001), the environment name (UAT/Production), and the signed-in name.
      No exercise switcher, no org name in the header, no launcher entries from the staff registry.
- [ ] Error states: sign-in refused (`platform-sign-in-refused`) shows one neutral message ("Your account
      can't use the platform console. Contact Dynamis IT.") with no reason.
- [ ] CSP for the platform host (served by SWA config for that host): `default-src 'self'`, `connect-src 'self'
      https://login.microsoftonline.com`, `frame-ancestors 'none'`, no `unsafe-inline` scripts.
- [ ] WCAG 2.1 AA: keyboard path through sign-in and the band; axe check in the page test.
- [ ] Guide: a new staff-only page `docs/guide/platform-console.md` (internal audience), plus screenshot list.

## Out of Scope
The pages' content (11, 12).

## Technical Notes
- Use COBRA components only (`CobraPrimaryButton`, …), FontAwesome icons, MUI 9 `sx`.
- Feature folder `src/frontend/src/features/platformAdmin/` with `auth/`, `shell/`, `services/`, `types/`.
- Config via `validateEnv.ts`: `VITE_PLATFORM_HOST`, `VITE_PLATFORM_ENTRA_CLIENT_ID`,
  `VITE_PLATFORM_ENTRA_TENANT_ID`, `VITE_PLATFORM_API_SCOPE`; when unset, the platform tree is never mounted.

## Dependencies
02, 03, 13. Deploys only once #322 is live on the environment.

## Tests
`platformHostSwitch.test.tsx`, `platformSession.test.ts` (exchange, renewal, step-up retry), `PlatformShell.test.tsx` (band, a11y).
