/**
 * core/auth — public barrel.
 *
 * The Wave-1 identity seam (COR-010/COR-012; feature: identity-auth-roles,
 * stories 01 Roles + 03 Sessions; the token store + `logout()` are feature:
 * login, story 01 — "Frontend session & token wiring"). Foldered like its
 * Wave-0 siblings (`core/exerciseContext`, `core/clock`, `core/telemetry`)
 * because it spans more than one file (role model + session resolver +
 * provider/hook + token store + logout).
 *
 * Consumers import from `@/core/auth`. Note: the session's `exerciseId` is a
 * display/attribution field, NOT a client query-scoping param — query
 * isolation is enforced server-side (COR-001).
 */

export type { ExerciseRole, OrgRole, SessionRole, SessionScope } from './roles'
export {
  PARTICIPANT_ROLES,
  STAFF_ROLES,
  isParticipantRole,
  isStaffRole,
  canWriteInSim,
  isExerciseRole,
  isOrgRole,
  isSessionRole,
  ORG_ROLES,
  useRole,
} from './roles'

export { SessionProvider, useSession } from './session'
export type { SessionProviderProps } from './session'
// demo-polish C6 (the staff preview): a read-only narrowing of the surrounding session.
export { ReadOnlySessionScope, useOptionalSession } from './session'
export type { ReadOnlySessionScopeProps } from './session'

export { resolveSession, isSessionExpired, isSessionOver, SESSION_TTL_MS } from './sessionResolver'
export type { Session, ExerciseSession, OrgSession, SessionWorld } from './sessionResolver'
export { SessionExpiredError } from './sessionExpiredError'

export { getAccessToken, getRefreshToken, setTokens, clearTokens } from './tokenStore'
export type { TokenPair } from './tokenStore'

export { logout } from './logout'
export { endSession, resetClientSession } from './endSession'

// identity-auth-roles/17: the client mirror of the backend role matrix.
export { can, usePermissions, LEAD_ONLY_RAISE_REASON } from './rolePermissions'
export type { StaffAction, PermissionSubject, Permissions } from './rolePermissions'
export { rememberReturnTo, takeReturnTo, clearReturnTo, isSafeReturnToPath } from './returnTo'
