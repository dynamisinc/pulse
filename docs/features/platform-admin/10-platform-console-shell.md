# Story: Platform console shell and sign-in

**Feature:** Platform administration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Not Started
**Requirements:** COR-078  ·  **Design decisions:** PLATFORM-ADMIN §4, §5, §10.2  ·  **Issue:** #922
**Stack:** frontend  ·  **Review tier:** Tier-2 (auth, two-worlds)  ·  **Wave:** P5  ·  **Effort:** M

## Context
The platform console is a staff surface on its own host. It must look like COBRA staff tooling, never be
mistaken for an organization's console, and never mount anything else.

## Acceptance Criteria
- [ ] **Host switch (orchestrator wires it in `App.tsx`):** on `VITE_PLATFORM_HOST` the app mounts **only** the
      platform tree (`/`, `/organizations`, `/organizations/:slug`, `/admins`, `/audit`, `/signed-out`); elsewhere it
      is never mounted. On start it calls `GET /api/platform-config` and refuses to run (an error page) if the host
      or client id differs from its build values.
- [ ] **Sign-in:** MSAL with `cacheLocation: 'sessionStorage'`, auth code + PKCE, redirect flow, the MFA auth
      context requested via `claims`; then the exchange. The Pulse token lives in `sessionStorage` under a
      platform-only key; staff and participant stores are never touched.
- [ ] **Renewal:** 5 minutes before expiry, `acquireTokenSilent({ forceRefresh: true })` and exchange again; on
      failure, "Session ended — sign in again".
- [ ] **Step-up helper** `requestStepUp()`: an interactive token request with the step-up auth context (`claims`),
      returned for `X-Platform-Step-Up` and used once; `401 step-up-required` re-runs it once.
- [ ] **Sign-out:** `POST /api/auth/logout`, clear the platform key and MSAL's cache for the account.
- [ ] **No token in URLs or logs:** a test asserts neither token appears in `window.location`, history state or
      `console.*` output during sign-in, renewal and step-up.
- [ ] **Chrome:** COBRA theme; a persistent band "Pulse Platform — Dynamis staff only" with icon and text (never
      colour alone), the environment name, and the signed-in name. No exercise switcher, no org header, no staff
      launcher entries.
- [ ] Sign-in refused → one neutral message ("Your account can't use the platform console. Contact Dynamis IT.").
- [ ] **CSP and headers for the platform host** (SWA config): `default-src 'self'; script-src 'self'; style-src 'self'
      'nonce-…'` (emotion configured with the nonce) `; img-src 'self' data:; connect-src 'self'
      https://login.microsoftonline.com; frame-src https://login.microsoftonline.com; object-src 'none'; base-uri
      'none'; form-action 'self'; frame-ancestors 'none'`, plus `X-Content-Type-Options: nosniff`,
      `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`. A test loads the shell under the CSP
      with no violations.
- [ ] `@azure/msal-browser` and `@azure/msal-react` pinned; lockfile change reviewed.
- [ ] WCAG 2.1 AA: keyboard path through sign-in and the band; axe check.
- [ ] User guide: new internal page `docs/guide/platform-console.md` (sign-in, renewal, step-up), with screenshot list.

## Out of Scope
Page content (11, 12).

## Technical Notes
COBRA components only, FontAwesome icons, MUI 9 `sx`. Feature folder `src/frontend/src/features/platformAdmin/`.
Config through `validateEnv.ts`; unset → the platform tree is never mounted.

## Dependencies
02, 03, 13. Deploys only once #322 and 03's forwarded-host work are live on the environment.

## Tests
`platformHostSwitch.test.tsx`, `platformSession.test.ts` (exchange, renewal, step-up, no-token-leak),
`PlatformShell.test.tsx` (band, a11y, CSP).
