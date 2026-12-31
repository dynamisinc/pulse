/**
 * core/exerciseContext.tsx
 * ---------------------------------------------------------------------------
 * Wave-0 foundation seam: the single-exercise scope every participant-facing
 * module needs before it can render anything (COR-001, COR-004; see
 * docs/features/exercise-isolation/10-exercise-context-provider-mock.md).
 *
 * `ExerciseContextProvider` resolves exactly ONE exercise's scope via the
 * mock `resolveExerciseContext()` (`./exerciseContextResolver.ts`, itself
 * routed through the shared axios client) and exposes it through
 * `useExerciseContext()`.
 *
 * Fail-closed, by construction:
 *   - No provider mounted            -> useExerciseContext() THROWS.
 *   - Resolution in flight           -> the provider renders nothing (no
 *                                        children are mounted, so nothing can
 *                                        call the hook) until a scope
 *                                        resolves.
 *   - Resolution fails / empty scope -> NO CHILD IS MOUNTED and no default,
 *                                        unscoped, or aggregate scope is ever
 *                                        produced. The provider renders only
 *                                        the recovery notice below (WR-007) —
 *                                        which carries no scope at all.
 *
 * ## WHY THE ERROR STATE IS NOT A BLANK PAGE (WR-007, NFR-001)
 * Failing closed is right; failing closed SILENTLY is not. This provider sits
 * above the whole app (`features/app-shell/routes.tsx`), so `error` -> `null`
 * unmounted every surface AND every control that could have reacted — including
 * the switcher mutation's own caller. `RootFailClosedBoundary` (a React error
 * boundary, inside these children) only catches THROWS, so nothing redirected
 * and nothing rendered: a white screen the user had to guess their way out of.
 * The `error` branch therefore renders `ExerciseScopeUnavailable` — a minimal,
 * WORLD-NEUTRAL `role="alert"` panel with a real Reload control. It is
 * deliberately plain HTML: no COBRA (this must never leak the staff look onto a
 * participant path) and no brand skin (this module cannot know the brand), and
 * it states the situation in TEXT, never by color. It exposes NO exercise
 * identity — a scope we could not confirm must not be presented as current.
 *
 * ## THE FIRST REQUEST AT PAGE LOAD (easy-login Gate-2 W2-3)
 * This provider makes the very first request of the app (`GET /exercise-context`), before the
 * session provider below it exists. A signed-in participant whose phone dropped that one
 * request used to land on the dead-end notice above ("Session unavailable") although their
 * sign-in was fine, which is the same bounce `SessionProvider` was fixed for (W-5). So when a
 * pair is STILL STORED (`getAccessToken() !== null`) and the MOUNT resolution failed without a
 * definite answer, the provider renders the same neutral `ReconnectingState` with a Try again
 * button instead, and the retry re-runs the same resolution. Definite answers keep today's
 * behaviour: a `403` (the server refuses this account), a `404` (no such exercise for this
 * host) and a missing token (signed out, or the refresh was refused and cleared it) all still
 * land on `ExerciseScopeUnavailable`. A FAILED REFRESH after a switch is unchanged too: it
 * fails closed to that notice, because a scope the server may have moved away from must never
 * be served while the person waits.
 *
 * There is no exercise list, no picker, and no simulation-status/admin
 * surface here (COR-004, XC-002) - `useExerciseContext()` returns exactly one
 * bound scope, never a collection. Story 04 later EXTENDS this same module
 * with host/auth-resolved scope and a participant route guard; it does not
 * replace it.
 *
 * PRECEDENT - this session-scope gate is DELIBERATELY hand-rolled
 * (useState/useEffect), not React Query, even though React Query is the default
 * server-state pattern elsewhere. React Query's cache / staleTime / background
 * refetch / retry fight fail-closed semantics (a failed refetch would keep
 * serving the last scope instead of failing closed). React Query stays the
 * default for ordinary cacheable data; the isolation gate is the exception.
 * `status` is not a render-safety signal (see ExerciseScope) - lifecycle gating
 * is story 04/06.
 *
 * ## RE-RESOLUTION (`useExerciseScopeRefresh`, staff-navigation/04, COR-073)
 * The scope is resolved on mount AND re-resolvable on demand. Some actions change the
 * session's scope SERVER-SIDE under a mounted console (today the exercise lifecycle
 * actions, `features/exerciseLifecycleAdmin`); before this hook existed the provider had
 * no way to learn about that, so every `useExerciseContext()` consumer (the staff
 * header's exercise badge above all) kept displaying the PRE-change exercise until
 * something remounted the tree. NOTE (#856): the staff cross-exercise SWITCHER no longer
 * uses this hook - `useSetActiveExercise` stops the hub, POSTs, and RELOADS the page, so
 * boot re-resolves the scope and every store is built fresh. Keeping a whole console
 * correct across a LIVE exercise switch proved to be an endless source of races.
 *
 * `useExerciseScopeRefresh()` returns a zero-argument function that re-runs the
 * SAME server resolution the mount path runs. Three properties make it safe on
 * the isolation seam:
 *
 *  1. SERVER-AUTHORITATIVE. It takes NO arguments - a caller cannot tell this
 *     provider which exercise it is now in, not even the switcher that just
 *     POSTed the id. The server decides; the client only asks again (COR-001).
 *  2. ATOMIC COMMIT, NO REMOUNT. A refresh never returns the provider to
 *     `loading`, so children are NOT unmounted while it is in flight (a
 *     transient `null` would blow away the whole staff console: open flyouts,
 *     in-progress forms, focus). The previously-resolved scope keeps rendering
 *     until the new one lands, then swaps in a SINGLE state commit. It is the
 *     caller's job to order the surrounding cache work around that commit
 *     (cancel in-flight queries BEFORE the refresh, reset the cache AFTER it), so
 *     no consumer can paint new-exercise data under the old scope or the reverse.
 *     (The switcher used to be the caller that did this; see the note above.)
 *  3. STILL FAIL-CLOSED. A refresh that fails does NOT keep serving the old
 *     scope as if nothing had happened - the provider transitions to `error`
 *     and unmounts every child, exactly like a failed first resolution, and the
 *     returned promise rejects so the caller can react. Serving a scope the
 *     server has already moved away from is the failure mode this seam exists
 *     to prevent; a closed door beats a confident lie. The door is a door and
 *     not a void: the closed state renders the recovery notice described above,
 *     so the human is told and given a way out (WR-007).
 *
 * Only the LATEST attempt may commit (a monotonic attempt token), so overlapping
 * refreshes - or a refresh that settles after unmount - can never resurrect an
 * older answer.
 *
 * This does NOT reintroduce React Query semantics: there is no cache, no
 * staleTime, no background refetch, no retry, and no stale-while-revalidate. A
 * refresh happens only when a caller explicitly asks for one.
 *
 * PARTICIPANT WORLD (COR-004): participants mount this same provider, where the
 * scope is host/session-derived and there is no switcher, so nothing on a
 * participant path ever calls the refresh. Even if something did, the refresh
 * takes no arguments and re-reads the same server-resolved scope - it is not,
 * and cannot become, an exercise-selection capability.
 *
 * Deliberately decoupled at v0: this module does not import the
 * scenario-time clock (`core/clock/`) or the telemetry emitter
 * (`core/telemetry/`). `exerciseId` / `timeZone` are exposed on the resolved
 * scope precisely so those seams - and every other consumer - can read them
 * from their own call sites later; this module has no knowledge of either.
 *
 * ## ORG SCOPE: A STAFF SESSION WITH NO EXERCISE (#967, identity-auth-roles/16)
 * An org admin's session can be bound to NO exercise (`scope: 'org'`, `exerciseId: null`). The
 * server then leaves its request scope unset on purpose, so `GET /exercise-context` answers `404`
 * - the same answer as "no such exercise for this host". Until #967 that 404 closed the door on
 * the whole app, so no org admin could reach People or Exercise Management.
 *
 * The provider now has a FOURTH outcome besides ready / closed / reconnecting: `org`. It is
 * reached by exactly one path, and only on the MOUNT resolution:
 *   1. `/exercise-context` answers a definite `404`, AND
 *   2. the server's own `/session` answers a well-formed, unexpired STAFF session with
 *      `scope: 'org'`, `exerciseId: null`, `role: 'orgAdmin'` (`confirmOrgScope` below).
 * Anything else - a 404 with an exercise-scope session, a participant, an unreadable session,
 * any other status - still lands on `ExerciseScopeUnavailable`, exactly as before. Both answers
 * come from the server; nothing on the client (no URL, no stored value) can put the provider in
 * this state.
 *
 * In the `org` state the children ARE mounted, but with NO exercise scope: `useExerciseContext()`
 * still THROWS (so every exercise-scoped surface, hook and fetch fails closed exactly as it does
 * with no provider), `useOptionalExerciseContext()` returns `undefined`, and there is no refresh
 * function. Staff chrome that is legitimately shared between the two scopes (the header, the
 * identity badge, the role router) reads `useResolvedScope()`, which says which of the two it is
 * and never invents an exercise. There is still exactly ONE provider (CR-001): the org state is a
 * state of that provider, not a second provider or a route mounted outside it, so the switcher's
 * reload and the lifecycle refresh keep one seam to talk to.
 *
 * The cost: every MOUNT 404 now makes one extra `/session` read (participants' too) before the
 * door closes, and an org boot reads `/session` twice (here, then `SessionProvider`). The two
 * independent reads are what `RoleAwareEntry`'s session/scope agreement check compares. A
 * `/session` that fails after the 404 (no answer, expired) keeps the closed door, exactly as the
 * 404 alone did before #967; it does not get the Reconnecting screen.
 *
 * A REFRESH never enters the org state: an exercise scope the server has moved away from fails
 * closed, as it always did (moving between scopes reloads the page, #856/#898).
 *
 * World: platform/foundation. Pure `core/` module - no UI chrome, no COBRA,
 * no participant skin.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { endRefreshCooldown } from '../services/api'
import { ReconnectingState } from '../auth/ReconnectingState'
import { httpStatusOf, signInPathForPage } from '../auth/reconnect'
import { getAccessToken } from '../auth/tokenStore'
import { resolveExerciseContext } from './exerciseContextResolver'
import type { ExerciseScope } from './exerciseContextResolver'

export type { ExerciseScope, ExerciseStatus } from './exerciseContextResolver'

/**
 * Internal resolution state machine. Only the 'ready' case is ever surfaced
 * to consumers via `useExerciseContext()` - see the fail-closed contract in
 * the module header.
 */
type ExerciseContextState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly scope: ExerciseScope }
  /** An org-scope staff session: no exercise is bound (#967). See the module header. */
  | { readonly kind: 'org' }
  | { readonly kind: 'error'; readonly error: unknown }
  /** Signed in, but the first resolution got no definite answer: the Reconnecting screen. */
  | {
    readonly kind: 'reconnecting'
    readonly retrying: boolean
    readonly failedRetries: number
  }

/**
 * Whether a failed MOUNT resolution should keep a signed-in person on the Reconnecting
 * screen instead of the closed-door notice. See the module header, "THE FIRST REQUEST AT
 * PAGE LOAD". A stored pair is the signal that the sign-in is intact; a `403` and a `404` are
 * the server's definite answers and keep the notice.
 */
function shouldStayConnected(error: unknown): boolean {
  if (getAccessToken() === null) return false
  const status = httpStatusOf(error)
  return status !== 403 && status !== 404
}

/**
 * Whether a MOUNT resolution that the server answered with `404` belongs to an org-scope staff
 * session (#967). Asks the server's `/session` (never anything client-side) and admits only the
 * one shape an org session has: staff world, `scope: 'org'`, no exercise, `orgAdmin`.
 * `resolveSession()` has already rejected a malformed or expired body and a scope/role/exercise
 * mismatch; the checks here restate the shape so this gate does not depend on that. Any failure
 * answers `false`, which keeps the closed door.
 */
async function confirmOrgScope(error: unknown): Promise<boolean> {
  if (httpStatusOf(error) !== 404) return false
  try {
    // Loaded lazily, only on this rare path: the provider sits ABOVE the session provider and
    // otherwise has no business with the session resolver; a static import also changed module
    // load order enough to defeat tests that mock the resolver (same pattern as `worldSync`'s
    // lazy `api`).
    const { resolveSession } = await import('../auth/sessionResolver')
    const session = await resolveSession()
    return (
      session.scope === 'org' &&
      session.exerciseId === null &&
      session.role === 'orgAdmin' &&
      session.world === 'staff'
    )
  } catch {
    return false
  }
}

/**
 * Which scope the provider resolved: one exercise, or the organization with no exercise
 * (#967). Read through `useResolvedScope()`; see the module header's ORG SCOPE section.
 */
export type ResolvedScope =
  | { readonly kind: 'exercise'; readonly scope: ExerciseScope }
  | { readonly kind: 'org' }

/** The single org-scope value, so the context value's identity is stable. */
const ORG_RESOLVED_SCOPE: ResolvedScope = { kind: 'org' }

/**
 * Re-resolves the session's exercise scope FROM THE SERVER and commits the
 * answer atomically.
 *
 * Deliberately takes NO arguments: the caller may ask "what is my scope now?",
 * never assert "my scope is now X" - see the module header's RE-RESOLUTION
 * section. Resolves with the newly-committed scope; REJECTS (after failing the
 * provider closed) when re-resolution fails.
 */
export type ExerciseScopeRefresh = () => Promise<ExerciseScope>

const ExerciseContextInternal = createContext<ExerciseScope | undefined>(undefined)
const ExerciseScopeRefreshContext = createContext<ExerciseScopeRefresh | undefined>(undefined)
const ResolvedScopeContext = createContext<ResolvedScope | undefined>(undefined)

/**
 * Field-wise scope equality. A refresh that re-resolves to the SAME exercise
 * keeps the previous scope OBJECT so the context value identity does not
 * change - otherwise every one of the (eventually ~40) consuming surfaces would
 * re-render for a no-op refresh.
 */
function isSameScope(a: ExerciseScope, b: ExerciseScope): boolean {
  return (
    a.exerciseId === b.exerciseId &&
    a.exerciseName === b.exerciseName &&
    a.timeZone === b.timeZone &&
    a.status === b.status
  )
}

export interface ExerciseContextProviderProps {
  children: ReactNode;
}

/**
 * The closed-door notice (WR-007, NFR-001). Rendered INSTEAD OF the children
 * whenever scope resolution has failed — first resolution or post-switch
 * re-resolve alike.
 *
 * Contract, in order of importance:
 *  - it carries NO exercise identity. A scope we could not confirm must never
 *    be shown as if it were current, so there is nothing here to mistake for one;
 *  - it is WORLD-NEUTRAL. Plain HTML with a handful of inline styles: no COBRA
 *    (this seam sits above the participant path — the staff look must not leak
 *    down it) and no brand theme (this module cannot know the brand). Neutral
 *    enough to appear in front of either audience without asserting a world;
 *  - it is ANNOUNCED and RECOVERABLE. `role="alert"` so a screen reader hears
 *    the tree being taken away, and a real, keyboard-reachable `<button>` to
 *    reload — previously the user got a white screen with no stated cause and
 *    no offered action;
 *  - the state is conveyed in TEXT, never by color alone.
 */
function ExerciseScopeUnavailable() {
  return (
    <div
      role="alert"
      data-testid="exercise-scope-unavailable"
      style={{
        maxWidth: '32rem',
        margin: '15vh auto 0',
        padding: '1.5rem',
        border: '1px solid #b0b4bb',
        borderRadius: '8px',
        font: '400 15px/1.5 ui-sans-serif, system-ui, sans-serif',
        color: '#1c1f23',
        background: '#ffffff',
        textAlign: 'left',
      }}
    >
      <p style={{ margin: '0 0 0.5rem', fontWeight: 700 }}>Session unavailable</p>
      <p style={{ margin: '0 0 1rem' }}>
        We could not confirm which exercise this session belongs to, so nothing is being
        shown. Check that the web address is spelled correctly, then reload. If it keeps
        happening, sign in again.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{
          font: 'inherit',
          fontWeight: 600,
          padding: '0.5rem 1.25rem',
          borderRadius: '6px',
          border: '1px solid #1c1f23',
          background: '#ffffff',
          color: '#1c1f23',
          cursor: 'pointer',
        }}
      >
        Reload
      </button>
    </div>
  )
}

/**
 * Resolves and binds the session to a single exercise scope.
 *
 * Renders `children` only once resolution succeeds. Renders nothing while
 * resolving, and nothing if resolution fails - so a descendant can never
 * observe a default, unscoped, or partially-resolved scope (COR-001, XC-001).
 */
export function ExerciseContextProvider({ children }: ExerciseContextProviderProps) {
  const [state, setState] = useState<ExerciseContextState>({ kind: 'loading' })

  // Monotonic attempt token. ONLY the newest attempt may commit, so an
  // overlapping refresh (or one that settles after unmount) can never resurrect
  // an older answer - the classic last-write-wins scope-leak vector.
  const attemptRef = useRef(0)
  const abandonedRef = useRef(false)

  /**
   * Runs ONE server resolution and commits it if (and only if) it is still the
   * newest attempt on a mounted provider. Re-throws so an explicit caller (the
   * refresh) learns the outcome; the failure is already logged + failed closed
   * by the time it re-throws.
   */
  const resolve = useCallback(async (origin: 'mount' | 'refresh'): Promise<ExerciseScope> => {
    const attempt = attemptRef.current + 1
    attemptRef.current = attempt
    const mayCommit = () => !abandonedRef.current && attempt === attemptRef.current

    try {
      const scope = await resolveExerciseContext()
      if (mayCommit()) {
        // Atomic swap: one commit, no intervening `loading`, so children are
        // never unmounted by a refresh (see the module header).
        setState(previous =>
          previous.kind === 'ready' && isSameScope(previous.scope, scope)
            ? previous
            : { kind: 'ready', scope },
        )
      }
      return scope
    } catch (error) {
      // #967: a 404 on the MOUNT resolution may be an org-scope staff session (no exercise).
      // Only the server's own `/session` can say so; a refresh never takes this path.
      if (origin === 'mount' && mayCommit() && await confirmOrgScope(error)) {
        if (mayCommit()) setState({ kind: 'org' })
        // Still a rejection: both mount callers (the effect and Try again) swallow it, and a
        // refresh never gets here.
        // The org state is read from the provider's state, never from this promise.
        throw error
      }
      if (mayCommit()) {
        // Wave-0 has no UI/telemetry surface to report this through; a
        // console signal beats silence. A FAILED REFRESH lands here too: the
        // provider goes closed rather than continuing to serve a scope the
        // server may already have moved away from.
        // Log a redacted message, NEVER the raw error: a failed request's AxiosError carries
        // `config.headers.Authorization: Bearer <token>` (and a stored pair makes that the
        // common case now that a no-answer failure keeps the person signed in), and an
        // AxiosError is console- and `toJSON()`-inspectable. Same rule as `SessionProvider`.
        console.error(
          '[exerciseContext] resolveExerciseContext failed; failing closed',
          error instanceof Error ? error.message : error,
        )
        setState(previous =>
          origin === 'mount' && shouldStayConnected(error)
            ? {
              kind: 'reconnecting',
              retrying: false,
              // A failure that ends a retry counts; the first appearance is zero.
              failedRetries:
                previous.kind === 'reconnecting' && previous.retrying
                  ? previous.failedRetries + 1
                  : 0,
            }
            : { kind: 'error', error },
        )
      }
      throw error
    }
  }, [])

  useEffect(() => {
    abandonedRef.current = false

    // The mount resolution's rejection is already handled inside `resolve`
    // (logged + failed closed); swallow it here so it is not ALSO an unhandled
    // rejection. Only an explicit refresh caller awaits the thrown error.
    void resolve('mount').catch(() => {})

    return () => {
      abandonedRef.current = true
    }
  }, [resolve])

  // The public refresh (a zero-argument function: see the module header). Stable, like
  // `resolve`, so consumers' effects do not re-run.
  const refresh = useCallback(() => resolve('refresh'), [resolve])

  // A retry from the Reconnecting screen: the same MOUNT resolution. Only one a person asked for
  // may call the token refresh again inside the cool-down a no-answer refresh started.
  const retry = useCallback((asked: boolean) => {
    if (asked) endRefreshCooldown()
    setState(previous =>
      previous.kind === 'reconnecting' ? { ...previous, retrying: true } : previous,
    )
    void resolve('mount').catch(() => {})
  }, [resolve])

  // One stable `ResolvedScope` per committed scope, so the shared chrome's context value does not
  // change identity on every render (the same reason `isSameScope` keeps the scope object).
  const readyScope = state.kind === 'ready' ? state.scope : undefined
  const resolvedExercise = useMemo<ResolvedScope | undefined>(
    () => (readyScope === undefined ? undefined : { kind: 'exercise', scope: readyScope }),
    [readyScope],
  )

  // Still resolving: render NOTHING. No child is mounted, so nothing can read a
  // half-resolved scope, and there is nothing to announce yet either.
  if (state.kind === 'loading') return null

  // Closed: no child is mounted here either — only the recovery notice, which
  // carries no scope. See the module header (WR-007) for why this is not `null`.
  if (state.kind === 'error') return <ExerciseScopeUnavailable />

  // Signed in, first request unanswered: the same neutral screen the session provider shows.
  if (state.kind === 'reconnecting') {
    return (
      <ReconnectingState
        retrying={state.retrying}
        failedRetries={state.failedRetries}
        onRetry={retry}
        signInPath={signInPathForPage()}
      />
    )
  }

  // Org scope (#967): children mount with NO exercise scope and no refresh. See the header.
  if (state.kind === 'org') {
    return (
      <ResolvedScopeContext.Provider value={ORG_RESOLVED_SCOPE}>
        {children}
      </ResolvedScopeContext.Provider>
    )
  }

  return (
    <ResolvedScopeContext.Provider value={resolvedExercise}>
      <ExerciseScopeRefreshContext.Provider value={refresh}>
        <ExerciseContextInternal.Provider value={state.scope}>
          {children}
        </ExerciseContextInternal.Provider>
      </ExerciseScopeRefreshContext.Provider>
    </ResolvedScopeContext.Provider>
  )
}

/**
 * Returns the single bound exercise scope for the current session.
 *
 * Throws when called outside an `ExerciseContextProvider` (fail-closed -
 * COR-001, COR-004). Never returns `undefined`, a default scope, or a
 * collection.
 */
// Provider + hook intentionally colocated in one module (story 10); same
// rationale as the `**/contexts/**` override in eslint.config.js.
// eslint-disable-next-line react-refresh/only-export-components
export function useExerciseContext(): ExerciseScope {
  const scope = useContext(ExerciseContextInternal)
  if (scope === undefined) {
    throw new Error(
      'useExerciseContext() must be called within an <ExerciseContextProvider>. ' +
      'There is no default or aggregate exercise scope (COR-001, COR-004).',
    )
  }
  return scope
}

/**
 * The bound exercise scope, or `undefined` when no `ExerciseContextProvider` is
 * mounted above the caller. A plain `useContext` read that never throws.
 *
 * NOT a substitute for `useExerciseContext()`: anything that renders, fetches or
 * stamps on the scope must keep the throwing hook (fail-closed, COR-001). This
 * exists for a seam that is legitimately mounted both inside and outside the
 * provider and only uses the id as a CLIENT-SIDE cache key - today the persona
 * reads (`features/personas/personaService.ts`, demo-feedback 24), which key
 * their list on the active exercise so an in-place switch re-reads it, and stay
 * unkeyed in an isolated mount (component tests, a picker handed a cast).
 */
// Colocated with the provider by design - see the eslint note on
// `useExerciseContext` above.
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionalExerciseContext(): ExerciseScope | undefined {
  return useContext(ExerciseContextInternal)
}

/**
 * Returns the provider's server-authoritative re-resolution function
 * (staff-navigation/04, COR-073).
 *
 * Call it after something has changed the session's active exercise SERVER-SIDE
 * (today: the staff cross-exercise switcher) so every `useExerciseContext()`
 * consumer re-renders under the new scope without a page reload and without a
 * remount. It takes no arguments - the server, not the caller, decides what the
 * session's scope now is.
 *
 * Throws when called outside an `ExerciseContextProvider`, for the same
 * fail-closed reason `useExerciseContext()` does: there is no scope to refresh.
 */
// Colocated with the provider by design - see the eslint note on
// `useExerciseContext` above.
// eslint-disable-next-line react-refresh/only-export-components
export function useExerciseScopeRefresh(): ExerciseScopeRefresh {
  const refresh = useContext(ExerciseScopeRefreshContext)
  if (refresh === undefined) {
    throw new Error(
      'useExerciseScopeRefresh() must be called within an <ExerciseContextProvider>. ' +
      'There is no scope to re-resolve (COR-001, COR-073).',
    )
  }
  return refresh
}

/**
 * Which scope this session resolved to: `{ kind: 'exercise', scope }` or `{ kind: 'org' }` (#967).
 *
 * For staff chrome shared by both scopes (the header, the identity badge, the role router), which
 * must render at org scope WITHOUT an exercise. Anything that renders, fetches or stamps on an
 * exercise keeps `useExerciseContext()`, which still throws at org scope. Throws outside an
 * `ExerciseContextProvider`, like `useExerciseContext()`.
 */
// Colocated with the provider by design - see the eslint note on
// `useExerciseContext` above.
// eslint-disable-next-line react-refresh/only-export-components
export function useResolvedScope(): ResolvedScope {
  const resolved = useContext(ResolvedScopeContext)
  if (resolved === undefined) {
    throw new Error(
      'useResolvedScope() must be called within an <ExerciseContextProvider>. ' +
      'There is no default scope (COR-001, #967).',
    )
  }
  return resolved
}

/**
 * The provider's refresh function, or `undefined` where there is no exercise scope to refresh:
 * at org scope (#967) or with no provider. For a caller shared by both scopes (the org
 * Exercise Management row actions) that refreshes only when its change touched the ACTIVE
 * exercise, which at org scope there is none of. Anything that needs a refresh keeps
 * `useExerciseScopeRefresh()`, which throws.
 */
// Colocated with the provider by design - see the eslint note on
// `useExerciseContext` above.
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionalExerciseScopeRefresh(): ExerciseScopeRefresh | undefined {
  return useContext(ExerciseScopeRefreshContext)
}
