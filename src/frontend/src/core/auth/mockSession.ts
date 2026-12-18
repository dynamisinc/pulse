/**
 * core/auth/mockSession.ts
 * ---------------------------------------------------------------------------
 * The one fixed mock session (dev/test only). `sessionResolver.ts`'s mock adapter serves it as
 * the `/session` answer, and `exerciseContextResolver.ts`'s mock adapter reads its `scope` so
 * that, like the server, an ORG-SCOPE session gets `404` from `/exercise-context` instead of the
 * canned exercise (#967).
 *
 * It lives in its own module, not in `sessionResolver.ts`, because many tests replace
 * `sessionResolver` with a mock factory; the exercise-context mock must not depend on that.
 *
 * ## Viewing a staff page on mock data
 * Edit `world` and `role` TOGETHER (a staff role in the participant world fails `normalizeBody`):
 *  - exercise scope: `world: 'staff'`, `role: 'controller'` (or planner / evaluator);
 *  - org scope (#967): `world: 'staff'`, `scope: 'org'`, `exerciseId: null`, `role: 'orgAdmin'`.
 * Revert before committing.
 */
import type { ExerciseRole, OrgRole, SessionScope } from './roles'

/** The `/session` wire body minus `expiresAt` (stamped fresh per resolve). */
export interface MockSessionBody {
  readonly exerciseId: string | null
  readonly personId: string | null
  readonly world: 'staff' | 'participant'
  readonly scope: SessionScope
  readonly isLead: boolean
  readonly accountId: string
  readonly role: ExerciseRole | OrgRole
  readonly personaId?: string
  readonly actingHumanId: string
  readonly isReadOnly: boolean
}

/**
 * The current participant is Dana Reyes, a citizen bound to the mock exercise `ex-mock-0001`;
 * `personaId`/`actingHumanId` line up with the persona cast and telemetry attribution the sibling
 * seed stories reference.
 */
export const MOCK_SESSION_BASE: MockSessionBody = {
  exerciseId: 'ex-mock-0001',
  personId: null,
  world: 'participant',
  scope: 'exercise',
  isLead: false,
  accountId: 'acct-dreyes',
  role: 'participant',
  personaId: 'persona-dreyes_fh',
  actingHumanId: 'human-dreyes',
  isReadOnly: false,
}

/** Whether the mock session is an org-scope one (no exercise bound). */
export function isMockSessionOrgScope(): boolean {
  return MOCK_SESSION_BASE.scope === 'org'
}
