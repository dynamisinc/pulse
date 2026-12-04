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
 *  1. `realtimeConnection.beginExerciseSwitch()` - stops the hub AND turns `start()` into a quiet
 *     no-op, so a consumer that re-attaches on a deliberate stop (the feed, a channel stream)
 *     cannot reopen it on the old principal while the POST is in flight. One-way: the success
 *     and ambiguous paths reload (the page unloads, nothing needs ending); only a refusal ends it.
 *  2. POST the switch. There is NO client-side timeout: abandoning a POST that is still alive
 *     and then reading the scope is exactly what desynchronised client and server. A POST that
 *     hangs leaves the mutation pending, as it always has.
 *  3. Success -> reload to `STAFF_ROOT_PATH` (`/staff`, which redirects to the role's default
 *     surface; the role can differ per exercise).
 *  4. A DEFINITE refusal (the server answered 4xx: it did not switch) ->
 *     `endExerciseSwitch()` and restart the hub on the current scope, and surface the error, as
 *     before. No reload.
 *  5. An AMBIGUOUS failure (a 5xx, or no answer at all: the switch may have landed) -> reload as
 *     well, so boot re-reads whatever the server decided. Because the reload would otherwise
 *     hide that the outcome is unknown, a one-shot `sessionStorage` flag is set first and
 *     `useSwitchUnconfirmedNotice` shows a toast once after boot.
 *
 * ### Overlapping switches
 * The header badge and `ExerciseSwitcher` each own a mutation, so two switches could overlap:
 * A's POST succeeds and the page starts to reload while B's POST lands afterwards (the in-page
 * form of #866). `scope: { id }` makes React Query run switch mutations one at a time, so B's
 * POST is not even sent until A has settled.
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

/** The `sessionStorage` key of the one-shot "the switch outcome is unknown" notice. */
export const SWITCH_UNCONFIRMED_FLAG = 'pulse.staff.exerciseSwitchUnconfirmed'

/** The toast shown once after boot when the switch outcome could not be confirmed. */
export const SWITCH_UNCONFIRMED_MESSAGE =
  "We couldn't confirm the exercise switch. Check the exercise shown in the header."

/** Sets the one-shot flag before an ambiguous-failure reload. Storage may be unavailable. */
function flagUnconfirmedSwitch(): void {
  try {
    window.sessionStorage.setItem(SWITCH_UNCONFIRMED_FLAG, '1')
  } catch {
    // Private mode / storage disabled: the reload still happens, just without the notice.
  }
}

/** Reads AND clears the one-shot flag; true when a notice is owed. Never throws. */
export function consumeSwitchUnconfirmedFlag(): boolean {
  try {
    const flagged = window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG) !== null
    if (flagged) window.sessionStorage.removeItem(SWITCH_UNCONFIRMED_FLAG)
    return flagged
  } catch {
    return false
  }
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
    // One switch at a time across every instance of this hook (see "Overlapping switches").
    scope: { id: 'staff-active-exercise' },
    mutationFn: async (exerciseId: string) => {
      // 1. The old exercise's frames stop now, and nothing may reopen the hub until we say so.
      void realtimeConnection.beginExerciseSwitch()

      // 2. No client timeout, on purpose (see the header).
      let enrollment: Enrollment
      try {
        enrollment = await setActiveExercise(exerciseId)
      } catch (error) {
        if (isDefiniteRefusal(error)) {
          // 4. Still on the old exercise: let the hub start again, and reconnect on it.
          realtimeConnection.endExerciseSwitch()
          void realtimeConnection.start().catch(() => {
            // The consumers' own recovery (polling fallback, retry on Disconnected) owns it.
          })
        } else {
          // 5. The switch may have landed: let the server's truth be re-read at boot, and tell
          // the human once that we could not confirm it.
          flagUnconfirmedSwitch()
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
