/**
 * features/personas/personaService.ts
 * ---------------------------------------------------------------------------
 * The read seam for exercise-scoped persona INSTANCES (feature:
 * persona-management, story 02; profiles-social-graph backend story 06). Routed
 * through the shared axios client with a dev mock adapter (mirroring
 * `exerciseContextResolver`): in the current no-backend scaffold it returns the
 * Fairhaven baseline cast seeded for the mock exercise, so a Pulse feed has
 * believable authors; swapping the adapter for a live `/personas` endpoint
 * needs no consumer change.
 *
 * ## TWO READS, ONE ENDPOINT (SOC-052 / D1-008)
 * `GET /personas` projects by WORLD, mirroring the backend's two DTOs:
 *
 *   - `resolvePersonas()` / `usePersonas()` -> `Persona[]` — the PARTICIPANT
 *     projection (`PersonaResponseDto`). No `personaType`, structurally. This
 *     read additionally re-narrows every element through
 *     `toParticipantPersona()`, so even if the CALLER happens to hold a staff
 *     token (e.g. a staff browser rendering a participant preview) the objects
 *     handed to a participant surface carry no archetype tell at runtime
 *     either — belt and braces on top of the type-level omission.
 *
 *   - `resolveStaffPersonas()` / `useStaffPersonas()` -> `StaffPersona[]` — the
 *     STAFF projection (`StaffPersonaResponseDto`), which the backend serves
 *     ONLY to a live staff-kind session. The staff bearer token is attached by
 *     `core/services/api.ts`'s request interceptor, so this needs no extra
 *     request wiring — but it VALIDATES `personaType` and throws when it is
 *     absent/out-of-vocabulary. That is the fail-closed answer to "what if a
 *     staff path calls this before a token exists": the picker surfaces an
 *     error instead of silently showing every persona under an unfiltered
 *     "all" and rendering an unlabeled category chip.
 *
 * PRECEDENT — neither read takes a client `exerciseId` param: query isolation
 * is server-side (COR-001); the session already binds the exercise. The mock
 * resolves the ONE exercise's cast, and composes `followerCount` from the live
 * mock follow-edge store on every request rather than serving the frozen
 * seed-time number (WR-005 — see `withMockFollowEdges`).
 *
 * Both hooks are nonetheless KEYED client-side by the active exercise id
 * (demo-feedback 24): not to scope the request (the server still does that), but
 * so an in-place scope change in the console discards the previous
 * exercise's list and re-reads, instead of serving it until a reload. (On a
 * participant path the scope never changes, so the key is a no-op there.)
 *
 * CONTRACT v2 (demo-polish F0, implementation.md §1.5.6 / §1.11): both reads
 * accept the OPTIONAL `avatarUrl` / `bannerUrl` / `location` (validated only when
 * present; `toParticipantPersona` forwards them), and `invalidatePersonas()` is the
 * refetch signal for the two hooks below — they are `useState`/`useEffect` hooks,
 * not React Query, so a persona edit (PE-FE's PATCH) calls it to make every
 * mounted hook re-resolve.
 *
 * `usePersonaTemplates()` exposes the org-library templates (NOT
 * exercise-scoped, story 01). Staff/data world — no UI, no COBRA.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AxiosAdapter } from 'axios'
import { api } from '@/core/services/api'
// The LEAF module, not the `@/core/exerciseContext` barrel: dozens of test files
// mock the barrel with only `useExerciseContext`, and reading a missing export
// from a vitest module mock throws. The leaf keeps those suites on the real,
// provider-less (unkeyed) path. The hook is the same one the barrel re-exports.
import { useOptionalExerciseContext } from '@/core/exerciseContext/exerciseContext'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { registerSessionReset } from '@/core/auth/sessionReset'
// MOCK-SCAFFOLD-ONLY dependency (WR-005 — see `withMockFollowEdges` below). It
// is consumed exclusively inside the `USE_MOCK_PERSONAS` adapters, mirroring
// the LIVE path where the server (`GetEdgeCountsAsync`, backend story 07)
// composes the same number; no shipped/live read path in this module touches it.
import { mockFollowerIdsOf } from '@/features/social/services/followEdgeStore'
import { PERSONA_TEMPLATES } from './personaTemplates'
import { FAIRHAVEN_BASELINE } from './casts'
import { seedCast } from './seedCast'
import { isPersonaType, type Persona, type PersonaTemplate, type StaffPersona } from './types'

/** The mock exercise this scaffold resolves against (matches the session/exercise mocks). */
const MOCK_EXERCISE_ID = 'ex-mock-0001'

/**
 * MOCK SCAFFOLD — dev/test + mock-fixture use ONLY. The seeded instances for
 * the mock exercise, computed once (seeding is pure + deterministic) so
 * `personaById` and the mock adapter share one stable set.
 *
 * A shipped participant surface must NOT import this array (or `personaById`)
 * directly: unlike `resolvePersonas()` these are NOT behind the
 * `USE_MOCK_PERSONAS` flip point, so importing them into production code would
 * ship canned mock authors instead of failing closed (the fail-open-to-mock
 * shape WAVE0-REVIEW precedent 15 forbids). The real read path is
 * `usePersonas()` / `resolvePersonas()`. These exist for the mock adapter, unit
 * tests, and other mock fixtures (e.g. mock post authorship) only.
 */
export const SEEDED_PERSONAS: readonly StaffPersona[] = seedCast(
  FAIRHAVEN_BASELINE,
  MOCK_EXERCISE_ID,
  PERSONA_TEMPLATES,
)

/**
 * Look up a seeded persona instance by id (undefined if absent). Returns the
 * FULL (staff) shape — it is a fixture accessor, not a wire read, and a
 * `StaffPersona` is usable anywhere a `Persona` is expected. MOCK SCAFFOLD —
 * same caveat as {@link SEEDED_PERSONAS}: mock fixtures + tests only, never a
 * shipped participant surface (use `usePersonas()` there).
 */
export function personaById(id: string): StaffPersona | undefined {
  return SEEDED_PERSONAS.find(p => p.id === id)
}

/**
 * The ONLY sanctioned way to hand a persona to a participant surface. Builds a
 * fresh object literal from participant-safe fields only, so `personaType` is
 * genuinely ABSENT from the result rather than merely unread (SOC-052/D1-008)
 * — mirroring `postService.toParticipantView`'s XC-002 guarantee.
 *
 * Takes a `Persona` (not a `StaffPersona`) so it accepts BOTH: a staff
 * instance narrows down, and a wire object that is already participant-shaped
 * is stripped of any unexpected extra keys the transport may have carried.
 * Never hand-pick persona fields elsewhere; always route through this.
 */
export function toParticipantPersona(persona: Persona): Persona {
  return {
    id: persona.id,
    exerciseId: persona.exerciseId,
    templateId: persona.templateId,
    displayName: persona.displayName,
    handle: persona.handle,
    kind: persona.kind,
    verified: persona.verified,
    avatarColor: persona.avatarColor,
    initials: persona.initials,
    audienceBand: persona.audienceBand,
    followerCount: persona.followerCount,
    joinedAt: persona.joinedAt,
    ...(persona.bio !== undefined ? { bio: persona.bio } : {}),
    // Contract v2 profile decoration (demo-polish §1.5.6) — participant-safe
    // (no archetype tell), forwarded only when present so an absent value stays
    // genuinely absent and the avatar/banner fallbacks engage.
    // `!= null`: a `null` on the wire (a backend member missing `WhenWritingNull`)
    // is treated as absent and the key is dropped.
    ...(persona.avatarUrl != null ? { avatarUrl: persona.avatarUrl } : {}),
    ...(persona.bannerUrl != null ? { bannerUrl: persona.bannerUrl } : {}),
    ...(persona.location != null ? { location: persona.location } : {}),
    // Optional follow-graph counts (profiles-social-graph/02+07) — forwarded
    // only when present, mirroring `bio`'s pattern, so an absent value stays
    // genuinely absent rather than becoming an `undefined` key.
    ...(persona.followingCount !== undefined ? { followingCount: persona.followingCount } : {}),
    ...(persona.audienceMagnitude !== undefined
      ? { audienceMagnitude: persona.audienceMagnitude }
      : {}),
  }
}

/**
 * MOCK ONLY (WR-005, #88/#121) — recomposes `followerCount` at READ time the
 * way the live server does: `audienceMagnitude + real inbound follow edges`
 * (backend story 07's `GetEdgeCountsAsync`).
 *
 * WHY. `SEEDED_PERSONAS` is computed ONCE at module load, and the mock
 * follow/unfollow write only mutates `followEdgeStore`'s edge set — so before
 * this, a mock-mode follow moved the button to "Following" while the target's
 * `persona.followerCount` never budged, not even across a reload. Live mode
 * recomposed on every read. That is exactly the mock-says-one-thing/
 * live-says-another divergence this feature keeps having to design against
 * (and `VITE_USE_MOCK_DATA=true` is UAT's own setting, so the wrong half is
 * the one that gets demoed). Composing here makes the two modes agree.
 *
 * `audienceMagnitude` is the RAW magnitude and is passed through untouched —
 * only the composed total moves (see `services/audience.ts`'s "WHICH PERSONA
 * FIELD IS THE MAGNITUDE" note). A seeded instance always carries it; the
 * `??` fallback covers only a hypothetical fixture that predates the field.
 */
function withMockFollowEdges<T extends Persona>(persona: T): T {
  const magnitude = persona.audienceMagnitude ?? persona.followerCount
  return {
    ...persona,
    followerCount: magnitude + mockFollowerIdsOf(persona.id).length,
    audienceMagnitude: magnitude,
  }
}

/**
 * Short-circuits the network with the PARTICIPANT projection of the seeded
 * cast — the mock is honest about the world split, so a dev/UAT participant
 * surface never receives a `personaType` over the wire either. Composed per
 * REQUEST (not at module load) so a follow made during the session is
 * reflected on the next read, exactly like live (see `withMockFollowEdges`).
 */
const participantMockAdapter: AxiosAdapter = config => Promise.resolve({
  data: SEEDED_PERSONAS.map(persona => toParticipantPersona(withMockFollowEdges(persona))),
  status: 200,
  statusText: 'OK',
  headers: {},
  config,
})

/**
 * Short-circuits the network with the STAFF projection (archetype included). Like the server
 * (persona-templates story, #53) it LEAVES OUT archived personas unless the request carries
 * `?includeArchived=true`; the participant projection above never filters (an archived
 * persona's posts and profile keep rendering).
 */
const staffMockAdapter: AxiosAdapter = config => {
  const includeArchived = (config.params as { includeArchived?: unknown } | undefined)
    ?.includeArchived === true
  return Promise.resolve({
    data: SEEDED_PERSONAS
      .filter(persona => includeArchived || persona.archived !== true)
      .map(withMockFollowEdges)
      // The one mock persona that a participant plays (`personaLifecycleMock`).
      .map(persona => (persona.handle === 'dreyes_fh'
        ? { ...persona, heldByParticipant: true }
        : persona)),
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  })
}

/** Single env-guarded mock/live flip point (mirrors exerciseContextResolver). */
const USE_MOCK_PERSONAS = USE_MOCK_DATA

function isValidPersona(value: unknown): value is Persona {
  if (!value || typeof value !== 'object') return false
  const p = value as Persona
  return (
    typeof p.id === 'string' && p.id.length > 0 &&
    typeof p.displayName === 'string' && p.displayName.length > 0 &&
    typeof p.handle === 'string' && p.handle.length > 0 &&
    (p.kind === 'human' || p.kind === 'org') &&
    // `verified` drives the SOC-052 trust signal PostCard renders — an
    // undefined/coerced value would silently misrender it, so validate it
    // strictly rather than accept any element with a string id.
    typeof p.verified === 'boolean' &&
    // `initials` is what `Avatar` renders for an org (and `.trim()`s to choose between that and
    // the silhouette), so a non-string would throw in render. The server always sends one -
    // `""` for a name with no letter or digit, which the Avatar turns into the silhouette - so
    // an empty string is VALID; only a missing / wrong-typed value fails closed (Gate-2 B S-1).
    typeof p.initials === 'string' &&
    // `followingCount`/`audienceMagnitude` (profiles-social-graph/02+07) are
    // OPTIONAL (see types.ts's module header) — validated only when present,
    // same treatment as `bio`, so this never rejects the still-current mock
    // fixtures that omit them, but a present-and-wrong-typed value still
    // fails closed rather than silently misrendering a follow count.
    (p.followingCount === undefined || typeof p.followingCount === 'number') &&
    (p.audienceMagnitude === undefined || typeof p.audienceMagnitude === 'number') &&
    // Contract v2 (`avatarUrl`/`bannerUrl`/`location`) are OPTIONAL strings —
    // accepted when absent (every pre-v2 body and fixture) or `null` (treated as
    // absent: one backend member missing `WhenWritingNull` must not fail-close the
    // WHOLE persona set), but a present value of the wrong type fails closed
    // rather than reaching an <img src>.
    (p.avatarUrl == null || typeof p.avatarUrl === 'string') &&
    (p.bannerUrl == null || typeof p.bannerUrl === 'string') &&
    (p.location == null || typeof p.location === 'string')
  )
}

function isPersonaArray(data: unknown): data is Persona[] {
  return Array.isArray(data) && data.every(isValidPersona)
}

/**
 * The staff guard: everything `isValidPersona` requires, PLUS an in-vocabulary
 * `personaType`. A body that satisfies the first but not the second is the
 * PARTICIPANT projection — i.e. the backend did not see a live staff-kind
 * session on this call — and must fail loudly here (see
 * `resolveStaffPersonas`), never flow on as `undefined`.
 */
function isValidStaffPersona(value: unknown): value is StaffPersona {
  return isValidPersona(value) && isPersonaType((value as StaffPersona).personaType)
}

function isStaffPersonaArray(data: unknown): data is StaffPersona[] {
  return Array.isArray(data) && data.every(isValidStaffPersona)
}

/**
 * Resolves the current exercise's seeded persona instances in the PARTICIPANT
 * projection. Throws on request failure or a malformed body (fail-closed — no
 * default/empty author set is silently substituted).
 *
 * Every element is re-narrowed through `toParticipantPersona`, so the result
 * carries no staff-only field at runtime regardless of what the caller's token
 * earned from the endpoint.
 */
export async function resolvePersonas(): Promise<Persona[]> {
  const response = await api.get<Persona[]>(
    '/personas',
    USE_MOCK_PERSONAS ? { adapter: participantMockAdapter } : undefined,
  )
  if (!isPersonaArray(response.data)) {
    throw new Error('resolvePersonas: resolution returned a malformed persona set')
  }
  return response.data.map(toParticipantPersona)
}

/**
 * True for a participant's account in the ORDER below: one that somebody plays now, or one the
 * server made for a participant (a bare, uncastable human nobody on staff wrote,
 * `CitizenPersonaFactory`), who may have been removed since. For anything but order, read
 * `heldByParticipant`.
 */
function looksLikeParticipantAccount(persona: StaffPersona): boolean {
  return persona.heldByParticipant === true
    || (persona.kind === 'human' && persona.castable === false
      && persona.createdByStaff !== true && !persona.bio)
}

/**
 * The order every staff list shows: the simulated cast first, then participants' own accounts,
 * each A to Z. The server returns them in id order, which buried the cast at random among fifty
 * participants.
 */
export function orderStaffPersonas(personas: readonly StaffPersona[]): StaffPersona[] {
  return [...personas].sort((a, b) =>
    Number(looksLikeParticipantAccount(a)) - Number(looksLikeParticipantAccount(b))
    || a.displayName.localeCompare(b.displayName, undefined, { numeric: true })
    || a.handle.localeCompare(b.handle))
}

/**
 * Resolves the current exercise's persona instances in the STAFF projection
 * (archetype included). Staff surfaces that read `personaType` MUST use this
 * rather than casting the participant read.
 *
 * Fails closed and VISIBLY when the body is the participant projection: that
 * means this call reached the endpoint without a live staff-kind session (no
 * bearer token attached, an expired/read-only session, …). Returning the
 * personas anyway would leave `personaType` `undefined`, which silently
 * degrades the console — the picker's type filter would match nothing and the
 * "POSTING AS {category}" chip would hit its exhaustiveness guard.
 */
export async function resolveStaffPersonas(): Promise<StaffPersona[]> {
  const response = await api.get<StaffPersona[]>(
    '/personas',
    USE_MOCK_PERSONAS ? { adapter: staffMockAdapter } : undefined,
  )
  if (!isStaffPersonaArray(response.data)) {
    throw new Error(
      'resolveStaffPersonas: resolution returned a malformed or participant-shaped persona ' +
      'set (no personaType). A staff persona read requires a live staff session — failing ' +
      'closed rather than rendering an unfiltered, uncategorized persona list.',
    )
  }
  return orderStaffPersonas(response.data)
}

/**
 * The staff read INCLUDING archived personas (`GET /api/personas?includeArchived=true`), for the
 * Settings -> Personas list's "Show archived" filter only. A separate module-level function (not
 * an options argument) because `usePersonaResolution` needs a stable resolver reference.
 */
export async function resolveStaffPersonasIncludingArchived(): Promise<StaffPersona[]> {
  const response = await api.get<StaffPersona[]>('/personas', {
    params: { includeArchived: true },
    ...(USE_MOCK_PERSONAS ? { adapter: staffMockAdapter } : {}),
  })
  if (!isStaffPersonaArray(response.data)) {
    throw new Error(
      'resolveStaffPersonasIncludingArchived: resolution returned a malformed or '
      + 'participant-shaped persona set (no personaType). A staff persona read requires a live '
      + 'staff session.',
    )
  }
  return orderStaffPersonas(response.data)
}

export interface UsePersonasResult {
  readonly personas: readonly Persona[]
  readonly loading: boolean
  readonly error: unknown
}

export interface UseStaffPersonasResult {
  readonly personas: readonly StaffPersona[]
  readonly loading: boolean
  readonly error: unknown
}

// ---------------------------------------------------------------------------
// Refetch signal (demo-polish F0 — `invalidatePersonas`)
// ---------------------------------------------------------------------------

/**
 * `usePersonas` / `useStaffPersonas` are `useState`/`useEffect` hooks, NOT React
 * Query, so a persona edit (PE-FE's PATCH) has no cache to invalidate. This
 * module-level version is the explicit refetch signal instead: every mounted
 * persona hook subscribes to it (`useSyncExternalStore`) and re-resolves when it
 * is bumped.
 */
let personaVersion = 0
const personaVersionListeners = new Set<() => void>()

function subscribeToPersonaVersion(listener: () => void): () => void {
  personaVersionListeners.add(listener)
  return () => {
    personaVersionListeners.delete(listener)
  }
}

function getPersonaVersion(): number {
  return personaVersion
}

/**
 * Makes every mounted `usePersonas()` / `useStaffPersonas()` refetch. Call it
 * after anything that changes a persona on the server (PE-FE calls it after a
 * successful save). Safe to call with no hook mounted. A refetch keeps the
 * previously loaded list on screen (no loading flash) and swaps it when the new
 * read lands.
 */
export function invalidatePersonas(): void {
  personaVersion += 1
  for (const listener of [...personaVersionListeners]) listener()
}

// ---------------------------------------------------------------------------
// Exercise keying (demo-feedback 24, #542 / #450 F-1)
// ---------------------------------------------------------------------------

/**
 * The active exercise id, or `undefined` when no `<ExerciseContextProvider>` is
 * mounted above the caller.
 *
 * WHY. The scope can change under a mounted console without a remount: the exercise
 * lifecycle actions re-resolve it IN PLACE (`useExerciseScopeRefresh`); the staff switcher
 * itself now reloads the page (#856). A persona hook keyed on nothing kept serving the
 * exercise the controller had just left until a reload, so the ⌘K picker listed
 * the old cast, `ControllerConsole.openComposer` (whose `findExercisePersona`
 * rejects a persona of another exercise) fell back to the palette for every
 * persona of the new one (#450 F-1), and the docked review queue mapped the new
 * exercise's drafts onto the old exercise's persona records. Reading the id here
 * keys both persona reads on it.
 *
 * WHY OPTIONAL. The persona hooks are also mounted in isolation (component
 * tests, a picker handed a cast), where there is no scope to key on: those keep
 * the previous, unkeyed behaviour. `useOptionalExerciseContext()` is a plain
 * `useContext` read that never throws. In the app every surface sits under the
 * provider (`features/app-shell/routes.tsx`), so the key is always present
 * there; on a participant path it never changes, so keying is a no-op.
 */
function useActiveExerciseIdIfScoped(): string | undefined {
  return useOptionalExerciseContext()?.exerciseId
}

/**
 * Whether a resolved list answers for `scopeKey`. A persona carrying ANOTHER
 * exercise's id means the server's session scope has already moved on (a switch
 * landed server-side before this client re-resolved its scope): the list is not
 * this exercise's and must not be shown under it. A persona with no `exerciseId`
 * is accepted (the wire may omit it — same rule as the console's
 * `findExercisePersona`); an unkeyed read (`scopeKey === undefined`) accepts all.
 */
function answersForScope(personas: readonly Persona[], scopeKey: string | undefined): boolean {
  if (scopeKey === undefined) return true
  return personas.every(persona => {
    const personaExerciseId: string | undefined = persona.exerciseId
    return personaExerciseId === undefined || personaExerciseId === scopeKey
  })
}

/** The resolution state, stamped with the exercise it was loaded for. */
interface PersonaResolutionState<T extends Persona> {
  /** The exercise this state belongs to (`undefined` = unkeyed, no provider). */
  readonly scopeKey: string | undefined
  /** The last successful read FOR `scopeKey`, or `null` before one landed. */
  readonly personas: readonly T[] | null
  readonly error: unknown
  /** `false` until the first read for `scopeKey` settled (success or failure). */
  readonly settled: boolean
}

/** One shared empty list, so an unloaded hook returns a stable reference. */
const NO_PERSONAS: readonly never[] = []

function unloadedState<T extends Persona>(
  scopeKey: string | undefined,
): PersonaResolutionState<T> {
  return { scopeKey, personas: null, error: undefined, settled: false }
}

interface SharedRead<T extends Persona> {
  readonly scopeKey: string | undefined
  readonly version: number
  readonly promise: Promise<T[]>
  consumers: number
}

/**
 * One request for the reads that start together. A participant page mounts several consumers
 * at once, and each used to download the same list. Only a read still IN FLIGHT is shared, and
 * only for the same projection, exercise and version, so an invalidation or an exercise switch
 * always reads again. It is forgotten when it settles, when its last consumer leaves (a request
 * that hangs must not hold up the next page), and when the session changes (the next user never
 * gets the last one's).
 */
const readsInFlight = new Map<() => Promise<Persona[]>, SharedRead<Persona>>()

registerSessionReset(() => readsInFlight.clear(), import.meta.hot)

function joinRead<T extends Persona>(
  resolve: () => Promise<T[]>,
  scopeKey: string | undefined,
  version: number,
): { readonly promise: Promise<T[]>; readonly leave: () => void } {
  // Keyed by `resolve`, so an entry has this resolver's own type.
  let read = readsInFlight.get(resolve) as SharedRead<T> | undefined
  if (read === undefined || read.scopeKey !== scopeKey || read.version !== version) {
    read = { scopeKey, version, promise: resolve(), consumers: 0 }
    readsInFlight.set(resolve, read)
  }
  const joined = read
  const forget = () => {
    if (readsInFlight.get(resolve) === joined) readsInFlight.delete(resolve)
  }
  joined.consumers += 1
  joined.promise.then(forget, forget)
  return {
    promise: joined.promise,
    leave: () => {
      joined.consumers -= 1
      if (joined.consumers === 0) forget()
    },
  }
}

/**
 * Shared body for the two persona hooks: a thin useState/useEffect wrapper
 * over the supplied resolver (ordinary cacheable data; a later refactor may
 * move both to React Query, the project default). `resolve` must be a stable
 * module-level function reference — both call sites pass one. Re-resolves
 * whenever {@link invalidatePersonas} is called, and whenever `scopeKey` (the
 * active exercise id, for the staff read) changes.
 *
 * ## Keyed by exercise (demo-feedback 24)
 *  - The state is STAMPED with the exercise it was loaded for, and a render
 *    under any other exercise reads it as unloaded: the list is empty and
 *    `loading` is true from the very render the scope changes, before any
 *    effect runs. Exercise A's personas are never returned while B is active.
 *  - The effect depends on `scopeKey`, so a switch starts a fresh read for the
 *    new exercise without a reload. Its cleanup marks the previous read
 *    cancelled, so a response for exercise A that lands after the switch is
 *    DROPPED, never committed (and even if one were, the stamp would hide it).
 *  - A first read for the new exercise that FAILS leaves the list empty (fail
 *    closed); the previous exercise's list is never kept as a fallback.
 *  - A read whose personas carry ANOTHER exercise's id is dropped and the
 *    state reads as unloaded (see `answersForScope`).
 */
function usePersonaResolution<T extends Persona>(
  resolve: () => Promise<T[]>,
  scopeKey: string | undefined,
): {
  readonly personas: readonly T[]
  readonly loading: boolean
  readonly error: unknown
} {
  const [state, setState] = useState<PersonaResolutionState<T>>(() => unloadedState(scopeKey))
  const version = useSyncExternalStore(subscribeToPersonaVersion, getPersonaVersion)

  useEffect(() => {
    let cancelled = false
    // A NEW exercise discards the old list outright (its first load shows the
    // loading state again). An invalidation refetch for the SAME exercise keeps
    // the previous list visible until the new one lands.
    setState(previous => (previous.scopeKey === scopeKey ? previous : unloadedState(scopeKey)))
    const read = joinRead(resolve, scopeKey, version)
    read.promise
      .then(resolved => {
        // `cancelled`: the exercise switched (or the hook re-ran / unmounted)
        // while this read was in flight - it answers for a scope we have left.
        if (cancelled) return
        // A list for another exercise is dropped, not shown: the state reads as
        // UNLOADED for this exercise (empty + loading) — the scope refresh that
        // follows a server-side switch re-keys the hook and reads again.
        if (!answersForScope(resolved, scopeKey)) {
          setState(unloadedState(scopeKey))
          return
        }
        setState({ scopeKey, personas: resolved, error: undefined, settled: true })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        // Fail closed on the FIRST load for this exercise: the list is never
        // populated before a successful resolve, so it stays EMPTY. After an
        // `invalidatePersonas()` refetch the previously loaded list FOR THIS
        // EXERCISE stays on screen instead (stale, but never cleared by a
        // transient failure). Either way the error is surfaced to the caller.
        setState(previous => ({
          scopeKey,
          personas: previous.scopeKey === scopeKey ? previous.personas : null,
          error: err,
          settled: true,
        }))
      })
    return () => {
      cancelled = true
      read.leave()
    }
  }, [resolve, version, scopeKey])

  // Render-time guard: state stamped for another exercise is never surfaced,
  // not even for the one render between the scope change and the effect above.
  const current = state.scopeKey === scopeKey ? state : unloadedState<T>(scopeKey)
  return {
    personas: current.personas ?? NO_PERSONAS,
    loading: !current.settled,
    error: current.error,
  }
}

/**
 * Resolves the exercise's persona instances (PARTICIPANT projection) for a
 * component — the feed maps posts to their authors from this set. Staff
 * components that need only the common fields (name/handle/avatar/verified)
 * may use this too; anything that reads the archetype must use
 * {@link useStaffPersonas}.
 *
 * Keyed by the active exercise like the staff read (demo-feedback 24 Gate-1
 * M-1): the console's docked review queue reads this one and does not remount
 * on a switch. A no-op on a participant path, where the scope never changes.
 */
export function usePersonas(): UsePersonasResult {
  const exerciseId = useActiveExerciseIdIfScoped()
  return usePersonaResolution(resolvePersonas, exerciseId)
}

/**
 * Resolves the exercise's persona instances in the STAFF projection. Staff
 * world only. On a tokenless/participant-shaped response the hook reports an
 * error with an EMPTY persona list on its first load (fail-closed + visible),
 * instead of a list whose `personaType` is silently `undefined`. (A failed
 * `invalidatePersonas()` refetch keeps the previously loaded list and reports the
 * error.)
 *
 * KEYED BY THE ACTIVE EXERCISE (demo-feedback 24, #542; #450 F-1): an in-place
 * exercise switch discards the previous exercise's list in the same render and
 * reads the new one, and a late answer for the exercise just left is dropped.
 * See `usePersonaResolution`.
 */
export function useStaffPersonas(includeArchived = false): UseStaffPersonasResult {
  const exerciseId = useActiveExerciseIdIfScoped()
  return usePersonaResolution(
    includeArchived ? resolveStaffPersonasIncludingArchived : resolveStaffPersonas,
    exerciseId,
  )
}

/**
 * The org-library persona templates (story 01). Reusable across exercises, so
 * this is a static read of the library, not an exercise-scoped resolution.
 *
 * MOCK SCAFFOLD — returns the canned seed library directly (not behind the
 * `USE_MOCK_PERSONAS` flip point). Fine for the current no-backend scaffold and
 * for staff/authoring tooling that is itself mock; the real library read lands
 * with the backend. Not a participant-surface read path.
 */
export function usePersonaTemplates(): readonly PersonaTemplate[] {
  return PERSONA_TEMPLATES
}
