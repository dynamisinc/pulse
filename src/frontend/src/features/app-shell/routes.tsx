/**
 * features/app-shell/routes.tsx
 * ---------------------------------------------------------------------------
 * The route-table CONTRIBUTION that replaces the five flat routes
 * (`/`, `/evaluator`, `/console`, `/shell`, `*`) with the role-aware entry
 * (feature: app-shell, story 01; COR-004/COR-005) plus the two real login
 * routes (feature: login, story 04; see `docs/features/login/`). It is a
 * React Router 7 `RouteObject[]` factory the ORCHESTRATOR splices into
 * `App.tsx`'s `createBrowserRouter(...)`. This story does NOT edit `App.tsx`
 * itself — that route-table swap is the orchestrator-owned integration seam
 * (implementation.md).
 *
 * ## Provider structure this contribution establishes (world-neutral at root)
 * The entry element mounts the two world-neutral core seams ABOVE
 * `RoleAwareEntry` so it can read the resolved role/scope to branch:
 *
 *     ExerciseContextProvider            (exercise scope — fail-closed, XC-001)
 *       > SessionProvider                (bound session — fail-closed, COR-012)
 *         > RoleAwareEntry               (branches on the resolved role only)
 *
 * Both providers are pure `core/` seams — NO COBRA, NO participant skin — so
 * mounting them at the root keeps the root theme-free (D0 §2). They also
 * fail closed to `null` while resolving / on hard failure, so an UNRESOLVED
 * session or scope can never render a default or cross-world surface; a
 * resolved-but-invalid case (expired / unsupported role) is redirected to the
 * login entry by `RoleAwareEntry`.
 *
 * ## Route matching
 *   - `/login`       -> `ParticipantSignInPage` (feature: login, story 02) —
 *                        the participant sign-in form. Also the universal
 *                        fail-closed landing (see `constants.ts`'s
 *                        `LOGIN_PATH` doc comment for why it stays
 *                        world-neutral rather than role-aware).
 *   - `/staff/login` -> `StaffSignInPage` (feature: login, story 03) — the
 *                        staff/controller sign-in form, linked from
 *                        `ParticipantSignInPage`.
 *   - `/join/:token` -> `JoinPage` (feature: easy-login, story 08) — a participant
 *                        taps their personal link; the page exchanges the token
 *                        for a session and replaces itself with `/`.
 *   - `/join`        -> `JoinPage` again, with no token (what is left after the
 *                        page scrubbed the address bar and the tab was reloaded).
 *   - `*`            -> the role-aware entry. A catch-all — deliberately NOT a
 *                        flat staff route table — so the browser routes on the
 *                        resolved ROLE first and only then, for STAFF, on the
 *                        typed path (COR-004): a participant typing
 *                        `/staff/console` still lands on their participant
 *                        surface, because `RoleAwareEntry`'s participant branch
 *                        never reads the location at all. Staff deep links
 *                        (`/staff/console`, `/staff/evaluate`, `/staff/plan`, …)
 *                        are matched by the nested `StaffRouteTree` INSIDE this
 *                        catch-all, after the role has decided the world.
 *                        Because the tree is a DESCENDANT `<Routes>`, this
 *                        catch-all must stay a splat (`*`) route: its
 *                        `pathnameBase` of `/` is what the registry's absolute
 *                        paths are matched against.
 *
 * ## The login routes and the join routes (pre-auth, PRE-`RoleAwareEntry`)
 * All four are SIBLINGS of the `*` catch-all, mounted OUTSIDE
 * `SessionProvider`/`ExerciseContextProvider` — they run before a session can
 * be resolved (that's the point: `/login` is where a fail-closed session
 * lands, and `/join` is where a personal link signs someone in), so each page
 * self-resolves whatever it needs (`resolveExerciseContext` directly, never
 * through the fail-closed providers hoisted below). Mounting participant
 * pages and a staff page at this world-neutral layer does
 * NOT breach the two-worlds routing rule: each page encapsulates its own world
 * entirely on its own (`ParticipantSignInPage`'s CSS-module brand-neutral skin;
 * `StaffSignInPage`'s own `cobraTheme` mount) — this file itself imports no
 * COBRA and no participant skin, exactly as before.
 *
 * NOTE for future staff surfaces: `/staff/login` is matched HERE, before the
 * catch-all, so it can never be reached by the nested staff route tree. A
 * registry entry claiming that exact path would be dead — the registry's own
 * test asserts none does.
 *
 * World: routing glue — world-neutral. The only world-specific mounting lives
 * inside `RoleAwareEntry` at the staff hand-off, and inside the two login pages
 * themselves.
 */

import type { RouteObject } from 'react-router-dom'
import { ExerciseContextProvider } from '@/core/exerciseContext'
import { SessionProvider } from '@/core/auth'
import { ServerClockSync } from '@/core/clock/ServerClockMount'
import { RoleAwareEntry, type RoleAwareEntryProps } from './RoleAwareEntry'
import { ParticipantSignInPage } from '@/features/login/pages/ParticipantSignInPage'
import { StaffSignInPage } from '@/features/login/pages/StaffSignInPage'
import { DeviceCheckPage } from '@/features/deviceCheck/DeviceCheckPage'
import { GuestJoinPage } from '@/features/login/pages/GuestJoinPage'
import { JoinPage } from '@/features/login/pages/JoinPage'
import { StaffCadenceSignOnPage } from '@/features/login/pages/StaffCadenceSignOnPage'
import { StaffWorkAccountPage } from '@/features/login/pages/StaffWorkAccountPage'
import {
  StaffInvitePage,
  StaffSetPasswordPage,
} from '@/features/staffPasswordReset/pages/StaffSetPasswordPage' // #576
import { StaffForgotPasswordPage } from '@/features/staffPasswordReset/pages/StaffForgotPasswordPage' // #576
import { ParticipantForgotPasswordPage } from '@/features/participantPasswordReset/pages/ParticipantForgotPasswordPage' // #576
import { ParticipantResetPasswordPage } from '@/features/participantPasswordReset/pages/ParticipantResetPasswordPage' // #576
import {
  DEVICE_CHECK_PATH,
  GUEST_JOIN_PATH,
  JOIN_PATH,
  LOGIN_PATH,
  PARTICIPANT_FORGOT_PATH,
  PARTICIPANT_RESET_PATH,
  STAFF_FORGOT_PATH,
  STAFF_INVITE_PATH,
  STAFF_LOGIN_PATH,
  STAFF_ORG_LOGIN_PATH,
  STAFF_RESET_PATH,
  STAFF_SIGN_ON_PATH,
  STAFF_WORK_ACCOUNT_PATH,
} from './constants'

/**
 * Builds the role-aware route table. The orchestrator passes the concrete
 * surfaces (which live in `App.tsx`) and spreads the result into
 * `createBrowserRouter([...])`.
 */
export function createRoleAwareRoutes(surfaces: RoleAwareEntryProps): RouteObject[] {
  return [
    {
      path: LOGIN_PATH,
      element: <ParticipantSignInPage />,
    },
    {
      path: STAFF_LOGIN_PATH,
      element: <StaffSignInPage />,
    },
    { path: STAFF_ORG_LOGIN_PATH, element: <StaffSignInPage /> }, // #835 org address (/o/{slug})
    { path: STAFF_SIGN_ON_PATH, element: <StaffCadenceSignOnPage /> }, // opened from Cadence
    { path: STAFF_WORK_ACCOUNT_PATH, element: <StaffWorkAccountPage /> }, // back from Microsoft
    { path: STAFF_RESET_PATH, element: <StaffSetPasswordPage /> }, // #576 pre-auth set-password
    { path: STAFF_INVITE_PATH, element: <StaffInvitePage /> }, // #575b pre-auth invite
    { path: STAFF_FORGOT_PATH, element: <StaffForgotPasswordPage /> }, // #576 staff forgot password
    // #576 participant forgot / reset (brand skin, pre-auth; the reset token is a fragment or
    // router state, never a query string).
    { path: PARTICIPANT_FORGOT_PATH, element: <ParticipantForgotPasswordPage /> },
    { path: PARTICIPANT_RESET_PATH, element: <ParticipantResetPasswordPage /> },
    // Group link (easy-login 15): one link for everyone, the guest types a name. The static
    // `guest` segment outranks `/join/:token` below.
    { path: `${GUEST_JOIN_PATH}/:token`, element: <GuestJoinPage /> },
    { path: GUEST_JOIN_PATH, element: <GuestJoinPage /> },
    { path: DEVICE_CHECK_PATH, element: <DeviceCheckPage /> }, // exercise-isolation 09, no sign-in
    // Personal-link sign-in (easy-login 08). Pre-auth like the two above. The bare
    // path is the scrubbed address after a reload (the token is gone by then).
    {
      path: `${JOIN_PATH}/:token`,
      element: <JoinPage />,
    },
    {
      path: JOIN_PATH,
      element: <JoinPage />,
    },
    {
      path: '*',
      element: (
        <ExerciseContextProvider>
          <SessionProvider>
            {/* The ONE server scenario clock, keyed by the exercise (no-op on mock data). */}
            <ServerClockSync />
            <RoleAwareEntry {...surfaces} />
          </SessionProvider>
        </ExerciseContextProvider>
      ),
    },
  ]
}
