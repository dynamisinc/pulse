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
 *  1. `realtimeConnection.beginExerciseSwitch()` - stops the hub AND makes `start()` reject
 *     quietly, so a consumer that re-attaches on a deliberate stop (the feed, a channel stream)
 *     cannot reopen it on the old principal while the POST is in flight, and stays degraded
 *     rather than believing it is live. One-way: the success and ambiguous paths reload (the page
 *     unloads, nothing needs ending); only a refusal, or the session reset, ends it.
 *  2. POST the switch. There is NO client-side timeout: abandoning a POST that is still alive
 *     and then reading the scope is exactly what desynchronised client and server. A POST that
 *     hangs leaves the mutation pending, as it always has.
 *  3. Success -> reload to `STAFF_ROOT_PATH` (`/staff`, which redirects to the role's default
 *     surface; the role can differ per exercise).
 *  4. A DEFINITE refusal (the server answered 4xx: it did not switch) ->
 *     `endExerciseSwitch()` (which announces a deliberate stop, so every consumer re-attaches
 *     through its own path, falling back to polling if the hub is down) and surface the error, as
 *     before. No reload, and no bare `start()` from here.
 *  5. An AMBIGUOUS failure (a 5xx, or no answer at all: the switch may have landed) -> reload as
 *     well, so boot re-reads whatever the server decided. Because the reload would otherwise
 *     hide that the outcome is unknown, a one-shot `sessionStorage` flag is set first and
 *     `useSwitchUnconfirmedNotice` shows a toast once after boot.
 *
 * ### Once a reload has started, nothing settles
 * After `reloadIntoStaffRoot()` (success AND ambiguous paths) the mutation returns a promise that
 * NEVER settles - unless the page is still alive after `RELOAD_FALLBACK_MS` (20 s: the navigation
 * may just be slow, e.g. a cold start), in which case it only SURFACES the error: it REJECTS with
 * `RELOAD_FAILED_MESSAGE` ("Reload the page to finish switching") so the pending state ends. The
 * `reloading` latch and the connection's switch guard stay ON: the navigation may still be in
 * flight, so further switches stay no-ops and the hub stays down until the user reloads (clearing
 * them would restart the hub on the old exercise and let a second POST leave the dying page, the
 * #866 hazard). A module-level `reloading` flag turns any later `mutationFn` into a no-op.
 * Settling EARLY would release the scope queue and let a queued second switch POST from the
 * dying page (the in-page form of #866). The callers' `onSuccess` therefore never runs; the
 * switcher stays in its pending state until the page is gone (or the 20 s message appears).
 *
 * ### A hung POST blocks later switches (accepted)
 * There is no client timeout, so a POST that hangs blocks every later switch (they queue behind
 * it in the scope) until the user reloads manually. Accepted: abandoning a live POST is what
 * desynchronised client and server, and the residual risk is tracked in #866.
 *
 * ### A session that ends mid-switch
 * A sign-out (and sign-in) while the POST is in flight bumps a session epoch (and clears the
 * unconfirmed-switch flag). When the POST then settles, a changed epoch means the switch belongs
 * to the previous session: no reload, no flag, no hub restart. The session reset also lifts the
 * connection's switch guard, so the new identity's hub starts normally.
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
 * ### Back to organization (#835)
 * `mutate(null)` returns an org admin's session to org scope (`POST /api/staff/org-scope`). It
 * is the same kind of server-side re-scope as a switch, so it takes exactly the same path: the
 * same mutation scope (one at a time with every switch), the hub guard, the reload on success or
 * an ambiguous failure, and the error on a definite refusal (403: no longer an org admin).
 *
 * World: STAFF. Pure data hook — no UI, no COBRA.
 */

import { useMutation, type UseMutationResult } from '@tanstack/react-query'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { realtimeConnection } from '@/core/realtime/connection'
import { STAFF_ROOT_PATH } from '@/features/app-shell/staffRouting'
import {
  returnToOrgScope,
  setActiveExercise,
  StaffAssignmentError,
} from '../services/staffAssignmentsService'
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

/** A flag older than this (the time it takes to reload and boot, with slack) is stale: ignored. */
export const SWITCH_NOTICE_MAX_AGE_MS = 60_000

/** True once a reload has been started: every later switch is a no-op that never settles. */
let reloading = false

/** Bumped by the session reset: a switch that outlives its session must do nothing. */
let sessionEpoch = 0

/** Test-only: forgets the reload latch and the session epoch between tests. */
export function resetSetActiveExerciseForTests(): void {
  reloading = false
  sessionEpoch = 0
}

/** Removes the one-shot flag. Never throws. */
export function clearSwitchUnconfirmedFlag(): void {
  try {
    window.sessionStorage.removeItem(SWITCH_UNCONFIRMED_FLAG)
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

// A new session (sign-out, or any sign-in) invalidates in-flight switches and the notice.
registerSessionReset(() => {
  sessionEpoch += 1
  clearSwitchUnconfirmedFlag()
}, import.meta.hot)

/** The toast shown once after boot when the switch outcome could not be confirmed. */
export const SWITCH_UNCONFIRMED_MESSAGE =
  "We couldn't confirm the change. Check the exercise or organization shown in the header."

/** Sets the one-shot flag before an ambiguous-failure reload. Storage may be unavailable. */
function flagUnconfirmedSwitch(): void {
  try {
    window.sessionStorage.setItem(SWITCH_UNCONFIRMED_FLAG, String(Date.now()))
  } catch {
    // Private mode / storage disabled: the reload still happens, just without the notice.
  }
}

/**
 * Reads AND clears the one-shot flag; true when a notice is owed. A flag older than
 * `SWITCH_NOTICE_MAX_AGE_MS` (or unreadable) is stale - cleared, but no notice. Never throws.
 */
export function consumeSwitchUnconfirmedFlag(now: number = Date.now()): boolean {
  try {
    const raw = window.sessionStorage.getItem(SWITCH_UNCONFIRMED_FLAG)
    if (raw === null) return false
    window.sessionStorage.removeItem(SWITCH_UNCONFIRMED_FLAG)
    const setAt = Number(raw)
    return Number.isFinite(setAt) && now - setAt >= 0 && now - setAt <= SWITCH_NOTICE_MAX_AGE_MS
  } catch {
    return false
  }
}

/** If the page is still alive this long after `location.assign`, the reload did not happen. */
export const RELOAD_FALLBACK_MS = 20_000

/** The error copy when the reload did not happen. */
export const RELOAD_FAILED_MESSAGE =
  "Couldn't reload the console. Reload the page to finish switching."

/**
 * Reloads the page into the staff root and returns a promise that never settles - unless the
 * page is STILL here after `RELOAD_FALLBACK_MS`. Then it only SURFACES the error: the promise
 * REJECTS with `RELOAD_FAILED_MESSAGE`, so the mutation's pending state ends and the copy shows.
 * It deliberately leaves the `reloading` latch set and the connection's switch guard on (a slow
 * but successful navigation may still be in flight; the user is told to reload anyway).
 * When the page does unload, the timer dies with it. Kept as its own function so a test can
 * observe it by stubbing `window.location`.
 *
 * The error carries status 0 and a `serverMessage` so the switcher shows this copy (an error
 * with no status would be rendered as "Could not reach the server").
 */
export function reloadIntoStaffRoot(): Promise<never> {
  reloading = true
  window.location.assign(STAFF_ROOT_PATH)
  return new Promise<never>((_resolve, reject) => {
    setTimeout(() => {
      reject(
        new StaffAssignmentError(RELOAD_FAILED_MESSAGE, {
          status: 0,
          serverMessage: RELOAD_FAILED_MESSAGE,
        }),
      )
    }, RELOAD_FALLBACK_MS)
  })
}

/** A promise that never settles: what a mutation returns once the page is reloading. */
function neverSettles(): Promise<never> {
  return new Promise<never>(() => {})
}

/** The `mutate` target that returns the session to org scope instead of an exercise (#835). */
export const ORG_SCOPE_TARGET = null

/** An exercise id, or {@link ORG_SCOPE_TARGET} for org scope. */
export type ActiveExerciseTarget = string | typeof ORG_SCOPE_TARGET

/**
 * Switches the caller's active exercise. `mutate(exerciseId)` / `mutateAsync(exerciseId)` run
 * the switch; on success the page reloads (see the module header), so callers' `onSuccess`
 * handlers only run for the instant before it does. The returned result exposes `isPending` /
 * `isError` / `error` for the switcher to render against; a refused switch rejects with the
 * `StaffAssignmentError` as before.
 */
export function useSetActiveExercise(): UseMutationResult<
  Enrollment | null,
  StaffAssignmentError,
  ActiveExerciseTarget
> {
  return useMutation<Enrollment | null, StaffAssignmentError, ActiveExerciseTarget>({
    // One switch at a time across every instance of this hook (see "Overlapping switches").
    scope: { id: 'staff-active-exercise' },
    mutationFn: async (exerciseId: ActiveExerciseTarget) => {
      // A reload is already under way: this switch (queued behind the one that reloads) must
      // never POST, and must never settle (see "Once a reload has started, nothing settles").
      if (reloading) return neverSettles()
      const epoch = sessionEpoch

      // 1. The old exercise's frames stop now, and nothing may reopen the hub until we say so.
      void realtimeConnection.beginExerciseSwitch()

      // 2. No client timeout, on purpose (see the header).
      let enrollment: Enrollment | null
      try {
        if (exerciseId === ORG_SCOPE_TARGET) {
          await returnToOrgScope()
          enrollment = null
        } else {
          enrollment = await setActiveExercise(exerciseId)
        }
      } catch (error) {
        // The session ended while the POST was in flight: this switch is not ours to handle.
        if (epoch !== sessionEpoch) throw error
        if (isDefiniteRefusal(error)) {
          // 4. Still on the old exercise: lift the guard. That announces `Disconnected('stopped')`,
          // so every consumer re-attaches through its own path (polling if the hub is down).
          realtimeConnection.endExerciseSwitch()
          throw error
        }
        // 5. The switch may have landed: let the server's truth be re-read at boot, and tell the
        // human once that we could not confirm it. Never settle: the page is going away.
        flagUnconfirmedSwitch()
        return reloadIntoStaffRoot()
      }

      // The session ended mid-switch: the switch belongs to the previous identity. No reload.
      if (epoch !== sessionEpoch) return enrollment

      // 3. Boot re-resolves the scope from the server and builds everything fresh. Never settle.
      return reloadIntoStaffRoot()
    },
  })
}
