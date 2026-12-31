/**
 * features/evaluator/hooks/useCanAddNotes.ts
 * ---------------------------------------------------------------------------
 * Whether the signed-in user writes and sees evaluator notes (evaluator-tools story 02). The rule
 * is `canUseNotes` in `services/notesService.ts`. Fails closed with no session. STAFF world.
 */

import { useOptionalSession } from '@/core/auth'
import { canUseNotes } from '../services/notesService'

export function useCanAddNotes(): boolean {
  return canUseNotes(useOptionalSession()?.role)
}
