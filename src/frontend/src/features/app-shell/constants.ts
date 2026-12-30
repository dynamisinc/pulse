/**
 * features/app-shell/constants.ts
 * ---------------------------------------------------------------------------
 * Shared constants for the role-aware app shell (feature: app-shell, story 01
 * — role-aware global nav; COR-004/COR-005). Kept in their own tiny module so
 * both `RoleAwareEntry.tsx` (which redirects here on a fail-closed decision)
 * and `routes.tsx` (which mounts the real login routes at these paths) can
 * import them without a `RoleAwareEntry <-> routes` import cycle, and so
 * `RoleAwareEntry.tsx` stays a component-only module (react-refresh clean).
 *
 * World: routing glue — world-neutral, no COBRA, no participant skin.
 */

/**
 * Where every fail-closed routing decision lands (an unresolved / expired
 * session, an unsupported role, or a staff role with no built surface). Matches
 * the destination the composed participant guard (`exercise-isolation/04`) and
 * the login feature (`docs/features/login/`) use, so the whole app fails closed
 * to ONE entry. `routes.tsx` mounts the real participant sign-in page here
 * (feature: login, story 02, wired by story 04) — the majority-case form; a
 * staff/controller signs in at {@link STAFF_LOGIN_PATH} instead (see
 * `ParticipantSignInPage`'s link to it).
 */
export const LOGIN_PATH = '/login'

/**
 * The personal-link sign-in route's base (feature: easy-login, story 08).
 * `routes.tsx` mounts `JoinPage` at `${JOIN_PATH}/:token` (a participant tapped
 * their link or scanned their card) and at bare `JOIN_PATH` (what the address bar
 * shows once the page has scrubbed the token, e.g. after a reload). Pre-auth, like
 * {@link LOGIN_PATH}; `public/staticwebapp.config.json` sends no-referrer / no-store
 * for everything under it.
 */
export const JOIN_PATH = '/join'

/**
 * The group-link page (easy-login story 15): `${GUEST_JOIN_PATH}/:token`, and bare once the page
 * has taken the token out of the address bar. Under {@link JOIN_PATH} so it gets the same
 * no-referrer / no-store headers.
 */
export const GUEST_JOIN_PATH = `${JOIN_PATH}/guest`

/**
 * The device check (exercise-isolation story 09): opened days before an exercise, with no sign-in,
 * to learn whether this device and network will work.
 */
export const DEVICE_CHECK_PATH = '/check'

/**
 * Where a staff/controller member signs in (feature: login, story 03, wired by
 * story 04). Deliberately a SEPARATE path from {@link LOGIN_PATH} rather than a
 * role-aware redirect target: a fail-closed case fires precisely when the role
 * can no longer be trusted, so `/login` stays the one universal fail-closed
 * landing (hosting the participant form directly, the majority case) with a
 * single, clearly-labelled link to this path for the staff minority — see
 * `docs/features/login/04-wire-login-routes-and-logout.md`'s "Why `/login`
 * stays world-neutral" note.
 */
export const STAFF_LOGIN_PATH = '/staff/login'

/** Pre-auth landing of "Open in Pulse" in Cadence (`#<one-time code>`). */
export const STAFF_SIGN_ON_PATH = '/staff/sign-on'

/** Where staff come back to after signing in with a work account. The server knows this path. */
export const STAFF_WORK_ACCOUNT_PATH = '/staff/sso'

/** Pre-auth set-password landing for a copied reset/invite link (`#token=...`; #576). */
export const STAFF_RESET_PATH = '/staff/reset'

/** Pre-auth invite landing for a copied invite link (`#token=...`; #575b). */
export const STAFF_INVITE_PATH = '/staff/invite'

/**
 * Org address of the staff sign-in page (`/o/:slug`, identity-auth-roles/27, #835): pre-fills the
 * organization so the sign-in sends `orgSlug` and a bookmarked address skips the org choice.
 */
export const STAFF_ORG_LOGIN_PATH = '/o/:slug'

/**
 * Pre-auth "Forgot password?" page for staff (`/staff/forgot`; #576, signin-polish). An org
 * address carries its slug as `?org=slug` (validated with the sign-in page's slug pattern).
 */
export const STAFF_FORGOT_PATH = '/staff/forgot'

/** Pre-auth "Forgot password?" page for participants (`/forgot`; #576, signin-polish). */
export const PARTICIPANT_FORGOT_PATH = '/forgot'

/**
 * Pre-auth participant set-password page (`/reset#token=...`, or a token passed in router
 * navigation state after a temporary-password sign-in; #576). Never a query string.
 */
export const PARTICIPANT_RESET_PATH = '/reset'
