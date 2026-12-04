/**
 * features/staff/hooks/useSetActiveExercise.ts
 * ---------------------------------------------------------------------------
 * React Query 5 mutation wrapper around the staff active-exercise switch seam
 * (feature: exercise-isolation, story 05 — staff cross-exercise switcher; COR-005;
 * #856 — switching reloads the console).
 *
 * A mutation (not a query) because switching is an explicit, staff-triggered write that must NOT
 * auto-fire, refetch, or dedupe.
 *
 * ## A switch is a full page reload (#856)
 * `POST /api/staff/active-exercise` moves the session's scope SERVER-SIDE and rewrites its
 * principal. Everything the console holds in memory - the resolved scope, the React Query cache,
 * the module stores (feed baseline, review queue, pause/pin/overlay state, composer drafts) and
 * the SignalR connection - belongs to the exercise it was built for. Keeping all of that correct
 * across a LIVE switch proved to be an endless source of races (a hub that rejoins as the new
 * exercise before the scope is committed, long-poll/SSE requests refused with 403 once the user
 * changed, a POST that lands after a client timeout, overlapping switches ...). So on success the
 * page reloads into the staff root: boot re-resolves the scope from the server and builds every
 * store and the connection fresh. The server is the only authority on which exercise this
 * session is in, and a reload is the only way to be sure nothing of the old exercise survives.
 *
 * ### The flow
 *  1. `realtimeConnection.stop()` - plain stop, so the old connection's frames stop at once.
 *     (Consumers that re-attach on a deliberate stop may reopen it; that is harmless because the
 *     page is about to reload, and a refused switch restarts it below anyway.)
 *  2. POST the switch. There is NO client-side timeout: abandoning a POST that is still alive
 *     and then reading the scope is exactly what desynchronised client and server. A POST that
 *     hangs leaves the mutation pending, as it always has.
 *  3. Success -> reload to `STAFF_ROOT_PATH` (`/staff`, which redirects to the role's default
 *     surface; the role can differ per exercise).
 *  4. A DEFINITE refusal (the server answered 4xx: it did not switch) -> restart the hub on the
 *     current scope and surface the error, as before. No reload.
 *  5. An AMBIGUOUS failure (a 5xx, or no answer at all: the switch may have landed) -> reload as
 *     well, so boot re-reads whatever the server decided.
 *
 * ### Residual risk
 * A POST that hangs and lands AFTER the user manually reloads (or opens another tab) can still
 * leave a page that booted on the old exercise talking to a server session already on the new
 * one. That needs a server-side fix (a per-page scope assertion), tracked as a follow-up.
 *
 * ### Unsaved composer text (a known trade-off, accepted)
 * The persona composer's drafts live in module memory keyed by exercise (`useComposeAsPersona`),
 * so a reload DROPS unsent composer text, and any "did that post go out?" question. They are
 * deliberately NOT mirrored to `sessionStorage` here: a persisted draft without its
 * "unconfirmed / in flight" companions would come back as a plain Post for a request that may
 * already be live (the double-post hazard that store exists to prevent), and persisting those
 * too means persisting request state across a page life. Revisit if controllers report lost text.
 *
 * World: STAFF. Pure data hook — no UI, no COBRA.
 */

import { useMutation, type UseMutationResult } from '@tanstack/react-query'
import { realtimeConnection } from '@/core/realtime/connection'
import { STAFF_ROOT_PATH } from '@/features/app-shell/staffRouting'
import { setActiveExercise, StaffAssignmentError } from '../services/staffAssignmentsService'
import type { Enrollment } from '../types'

/**
 * True only when the server ANSWERED with a client error: the switch was refused, so the
 * session is still on the old exercise. Anything else (no response, a timeout, a 5xx) is
 * ambiguous: the switch may have landed.
 */
function isDefiniteRefusal(error: unknown): boolean {
  if (!(error instanceof StaffAssignmentError)) return false
  const status = error.status
  return status !== undefined && status >= 400 && status < 500 && status !== 408
}

/**
 * Reloads the page into the staff root. Kept as its own function so a test can observe it by
 * stubbing `window.location`.
 */
export function reloadIntoStaffRoot(): void {
  window.location.assign(STAFF_ROOT_PATH)
}

/**
 * Switches the caller's active exercise. `mutate(exerciseId)` / `mutateAsync(exerciseId)` run
 * the switch; on success the page reloads (see the module header), so callers' `onSuccess`
 * handlers only run for the instant before it does. The returned result exposes `isPending` /
 * `isError` / `error` for the switcher to render against; a refused switch rejects with the
 * `StaffAssignmentError` as before.
 */
export function useSetActiveExercise(): UseMutationResult<
  Enrollment,
  StaffAssignmentError,
  string
> {
  return useMutation<Enrollment, StaffAssignmentError, string>({
    mutationFn: async (exerciseId: string) => {
      // 1. The old exercise's frames stop now.
      void realtimeConnection.stop()

      // 2. No client timeout, on purpose (see the header).
      let enrollment: Enrollment
      try {
        enrollment = await setActiveExercise(exerciseId)
      } catch (error) {
        if (isDefiniteRefusal(error)) {
          // 4. Still on the old exercise: reconnect on it.
          void realtimeConnection.start().catch(() => {
            // The consumers' own recovery (polling fallback, retry on Disconnected) owns it.
          })
        } else {
          // 5. The switch may have landed: let the server's truth be re-read at boot.
          reloadIntoStaffRoot()
        }
        throw error
      }

      // 3. Boot re-resolves the scope from the server and builds everything fresh.
      reloadIntoStaffRoot()
      return enrollment
    },
  })
}
