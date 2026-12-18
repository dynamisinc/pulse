/**
 * features/controller/identity/controllerIdentity.ts
 * ---------------------------------------------------------------------------
 * The controller console's operator-identity seam (feature: console-shell,
 * story 01 -- "Toolstrip + flyouts"; COR-018 attribution; see
 * docs/features/console-shell/01-toolstrip-flyouts.md AC "Mock controller
 * identity").
 *
 * `useControllerIdentity()` returns the operating staff member's exercise-scoped
 * identity -- `{ actingHumanId, callSign, role, roleLabel, operatorLabel }` --
 * that every console action attributes itself to (COR-018) and that the staff
 * header / console chrome print. Other Wave-1 stories consume it as an INPUT
 * passed in as props at integration; they never import this module.
 *
 * ## Two sources, one signature
 *  - REAL SESSION (any staff-world session: controller, evaluator, planner, or
 *    an org admin at org scope): the role comes from `Session.role`, the lead flag from
 *    `Session.isLead` (so "Lead controller" is shown only to the lead), and
 *    `actingHumanId` from `Session.actingHumanId`. The header can therefore
 *    never name a role the person does not hold.
 *  - MOCK FALLBACK (no session, or the participant-world session the local
 *    dev mock mints): the fixed Phase-1 mock (`SIMCELL-1`, controller), so
 *    `npm run dev` and the existing suites keep a console to render.
 *
 * ## The person's NAME (#886)
 * The session projection (`SessionDto`) carries no display name; the person's
 * own profile (`GET /api/staff/me`, `features/staffAccount`) does. For a real
 * session `callSign` is that name (`useStaffDisplayName`), so every consumer
 * (header badge "PLANNER · Jane Doe", console chrome, composer origin line)
 * shows it, and follows an "Edit my name" save at once (the save writes the
 * profile cache). While the name is unknown (loading, failed, or no
 * `QueryClientProvider`) `callSign` is EMPTY and `operatorLabel` falls back to
 * the role label, as before.
 *
 * ## Server attribution does not depend on this
 * `actingHumanId` is sent in several request bodies, but the server derives the
 * attribution from the authenticated session and ignores the body value (it
 * only requires it to be non-empty). It must therefore stay a non-empty string.
 *
 * ## `isLead` is NOT on the identity (identity-auth-roles story 17)
 * Lead status for gating is `usePermissions().can('raiseAutonomy')`
 * (`core/auth/rolePermissions.ts`); the identity only uses it for the label.
 *
 * ## Exercise-scoped, mirroring `useExerciseContext()` (COR-001)
 * The mock identity is derived from the exercise scope read via
 * `useExerciseContext()`, so a remount for a DIFFERENT exercise re-scopes it,
 * with no module-global state. Calling this hook outside an
 * `<ExerciseContextProvider>` throws (fail-closed).
 *
 * World: staff (COBRA/Cadence). Pure hook -- no UI, no participant surface
 * (XC-002): the acting human and operator label are never participant-visible.
 */

import { useMemo } from 'react'
import { useResolvedScope } from '@/core/exerciseContext'
// Deep imports (not the `@/core/auth` barrel): suites that mock the barrel narrowly stay valid.
import { isParticipantRole } from '@/core/auth/roles'
import type { SessionRole } from '@/core/auth/roles'
// The staff chrome's existing wording for a role ("org admin"); reused, not re-spelled.
import { STAFF_ROLE_WORDS } from '@/features/app-shell/staffRoleWords'
import { useOptionalSession } from '@/core/auth/session'
import type { Session } from '@/core/auth/sessionResolver'
import { useStaffDisplayName } from '@/features/staffAccount/hooks/useStaffProfile'

/**
 * The operating staff member's identity for a given exercise (COR-018). `role`
 * is the console operator's own role -- not a persona they post as (that is
 * `authorPersonaId` on a post, a separate concept).
 */
export interface ControllerIdentity {
  /**
   * The individual human operating the console -- sent as `actingHumanId` on
   * persona-op posts and engine actions, and stamped on client telemetry. NEVER
   * participant-visible (SOC-003/XC-002). Server attribution ignores it.
   */
  readonly actingHumanId: string
  /**
   * The operator/cell call sign (e.g. 'SIMCELL-1') or, for a real session, the
   * person's name once the session carries one; EMPTY until then.
   */
  readonly callSign: string
  /** The operator's role: the session's (incl. `orgAdmin`), or `'controller'` for the mock. */
  readonly role: SessionRole
  /**
   * Human label for the role: Controller / Lead controller / Planner / Evaluator. Always set by
   * this module; OPTIONAL in the type only so hand-built test doubles that predate it still
   * type-check. Read it through {@link roleLabelOf}.
   */
  readonly roleLabel?: string
  /**
   * What the console chrome prints for the operator: `callSign`, else `roleLabel`. Same
   * optionality as `roleLabel`; read it through {@link operatorLabelOf}.
   */
  readonly operatorLabel?: string
}

/**
 * The wording the staff chrome uses for a role. Lead controller is its own label; org admin reuses
 * `STAFF_ROLE_WORDS` (capitalised), the same words the "not allowed" page and the People badge use.
 */
export function staffRoleLabel(role: SessionRole, isLead: boolean): string {
  if (role === 'controller') return isLead ? 'Lead controller' : 'Controller'
  if (role === 'planner') return 'Planner'
  if (role === 'evaluator') return 'Evaluator'
  if (role === 'orgAdmin') {
    const words = STAFF_ROLE_WORDS.orgAdmin
    return words.charAt(0).toUpperCase() + words.slice(1)
  }
  return role
}

/** The role label to print for `identity` (falls back for a hand-built double without one). */
export function roleLabelOf(identity: ControllerIdentity): string {
  return identity.roleLabel ?? staffRoleLabel(identity.role, false)
}

/** The operator label to print for `identity`: its call sign, else its role label. */
export function operatorLabelOf(identity: ControllerIdentity): string {
  return identity.operatorLabel ?? (identity.callSign || roleLabelOf(identity))
}

const MOCK_CALL_SIGN = 'SIMCELL-1'

function buildIdentity(
  actingHumanId: string,
  callSign: string,
  role: SessionRole,
  isLead: boolean,
): ControllerIdentity {
  const roleLabel = staffRoleLabel(role, isLead)
  return { actingHumanId, callSign, role, roleLabel, operatorLabel: callSign || roleLabel }
}

/**
 * Phase-1 mock lookup -- the fixed identity used when there is no real staff
 * session. The mock exercise (`ex-mock-0001`) gets a named operator; any other
 * exercise id derives a distinct, exercise-scoped mock so the scoping is
 * observable.
 */
const MOCK_ACTING_HUMAN_IDS: Readonly<Record<string, string>> = {
  'ex-mock-0001': 'human-controller-01',
}

/**
 * Resolves the mock identity for `exerciseId`. Deterministic + pure: the same
 * exercise always yields the same identity, a different one yields a different
 * `actingHumanId` (COR-001).
 */
export function resolveMockControllerIdentity(exerciseId: string): ControllerIdentity {
  const actingHumanId = MOCK_ACTING_HUMAN_IDS[exerciseId] ?? `human-controller-${exerciseId}`
  return buildIdentity(actingHumanId, MOCK_CALL_SIGN, 'controller', false)
}

/**
 * The identity of a real STAFF-WORLD session, or `null` when there is none (no session, or the
 * participant-world session the local dev mock mints), in which case the caller uses the mock.
 *
 * Every staff-world session shape gets a session-derived identity, never the mock:
 *  - exercise scope, controller / planner / evaluator: that role (Lead controller when `isLead`);
 *  - org scope, `orgAdmin` (People, Exercise Management, Participant Admin pages): "Org admin".
 * The test is the ROLE (participant / pio => mock), not `world`: session validation
 * (`normalizeBody`) derives world from role, so they agree for every real session. It admits no
 * other staff-world shape: a staff account with no assignment gets no session at all, so there is
 * nothing else to label.
 */
export function resolveSessionControllerIdentity(
  session: Session | undefined,
  displayName = '',
): ControllerIdentity | null {
  if (session === undefined || isParticipantRole(session.role)) {
    return null
  }
  return buildIdentity(session.actingHumanId, displayName, session.role, session.isLead === true)
}

/**
 * Returns the operating staff member's exercise-scoped identity (COR-018):
 * from the real staff session when one is bound, else the mock. Throws outside
 * an `<ExerciseContextProvider>` (fail-closed, via `useResolvedScope()`), and at
 * org scope without a staff session (there is no exercise to key the mock on).
 */
export function useControllerIdentity(): ControllerIdentity {
  // #967: an org-scope session has no exercise. Its identity comes from the session ("Org
  // admin"); the exercise id is only the MOCK fallback's key, and there is no mock at org scope.
  const resolvedScope = useResolvedScope()
  const exerciseId = resolvedScope.kind === 'exercise' ? resolvedScope.scope.exerciseId : null
  const session = useOptionalSession()
  const displayName = useStaffDisplayName()
  return useMemo(() => {
    const fromSession = resolveSessionControllerIdentity(session, displayName)
    if (fromSession !== null) return fromSession
    // No staff session to name, and no exercise to key a mock on: fail closed, never a default.
    if (exerciseId === null) {
      throw new Error('useControllerIdentity(): org scope without a staff session (COR-001).')
    }
    return resolveMockControllerIdentity(exerciseId)
  }, [exerciseId, session, displayName])
}
