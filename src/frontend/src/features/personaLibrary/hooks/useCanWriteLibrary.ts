/**
 * features/personaLibrary/hooks/useCanWriteLibrary.ts
 * ---------------------------------------------------------------------------
 * Whether the signed-in staff session should be OFFERED the persona-library write controls
 * (create, edit, clone, archive, restore). STAFF world, no UI.
 *
 * The server's gate (persona-management story 01, decision 2): an `orgAdmin` session, or a staff
 * user holding a `planner` assignment on ANY exercise of the organization; every other live staff
 * session reads only. The session the frontend holds carries ONE role (the role in the current
 * exercise, or `orgAdmin`), so it cannot know about a planner assignment on a DIFFERENT exercise:
 *
 *   orgAdmin, planner  -> controls shown (the gate is certainly met)
 *   controller         -> controls shown: they MAY hold a planner assignment elsewhere, and
 *                         hiding the controls would lock them out. If they do not, the server
 *                         answers 403 and the dialogs show clear copy.
 *   evaluator, none    -> read-only (no write controls at all; absent, never disabled)
 *
 * THIS HIDES CONTROLS; IT AUTHORIZES NOTHING. The server is the authority.
 */

import { usePermissions } from '@/core/auth'

/** True when the session is offered the library's write controls. See the module header. */
export function useCanWriteLibrary(): boolean {
  const { role } = usePermissions()
  return role === 'orgAdmin' || role === 'planner' || role === 'controller'
}
