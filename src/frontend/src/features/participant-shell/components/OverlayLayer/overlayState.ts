/**
 * features/participant-shell/components/OverlayLayer/overlayState.ts
 * ---------------------------------------------------------------------------
 * The overlay-state mock seam (feature: participant-shell, story 05; COR-065,
 * XC-001; see docs/features/participant-shell/05-overlay-layer.md and
 * docs/design/D7-application-shells/SHELL-CONTRACT.md §3).
 *
 * Mirrors `../../shellState.ts` / `../../chromeConfig.ts`'s "mock behind the
 * shared axios client" pattern exactly: every request routes through `api` so
 * the request shape (method, URL, base URL, headers) matches the future
 * `/overlay-state` endpoint, with mock data swapped at exactly ONE
 * env-guarded flip point (WAVE0-REVIEW precedent 15) rather than per call —
 * a production build without a backend fails CLOSED (the query errors;
 * `useOverlayState()` falls back to the safe `'none'` default below, it never
 * invents or serves stale overlay content).
 *
 * Eventual transport (CLAUDE.md §G): overlay pushes are server state that
 * will ultimately arrive over the shared SignalR connection (one connection,
 * new handlers added to it) rather than polling — the real-time work is out
 * of scope for this story. This Wave-1 mock uses the same React-Query-behind-
 * axios seam as the rest of the shell so the query/cache/consumer shape is
 * already correct; only `fetchOverlayState`'s transport changes when that
 * lands, not `useOverlayState()`'s return contract.
 *
 * ## THE LIVE BRANCH LANDED (world-steering story 08; CTL-023, D5-014/1.3)
 * That "eventual transport" is now here, behind the ONE `USE_MOCK_DATA` flag
 * (mirroring `useReviewQueue`'s split — WAVE0-REVIEW precedent 15):
 *   - **mock** (dev/UAT, and every story-05 test): UNCHANGED — the React Query
 *     read below, resolved by the canned `mockAdapter`.
 *   - **live** (`USE_MOCK_DATA === false`): `liveOverlayStateStore` — an
 *     initial `GET /api/overlay-state` (which now serves the real per-exercise
 *     state a controller's Freeze wrote, not a hardcoded `'none'`) plus the
 *     `OverlayStateChanged` push on the SAME shared `core/realtime` connection
 *     (`/hubs/exercise`) the participant feed and the review cockpit already
 *     use. NO second connection is opened.
 *
 * `useOverlayState()`'s public contract (`{state, register, message}`) is
 * UNCHANGED — only its data source flips — so `OverlayLayer.tsx` needs (and
 * gets) no change at all: this is data plumbing into an already-working
 * consumer, which is why a Freeze now shows the holding page it already knew
 * how to render.
 *
 * RESILIENCE — "GET seeds, push updates, reconnect re-GETs" (mirrors
 * `liveReviewStore.ts`): the initial GET seeds the snapshot so a participant
 * who joins or refreshes MID-Freeze still lands on the holding page; pushes
 * update it live; a hub reconnect (including the first connect) re-GETs the
 * authoritative state, so nothing missed while disconnected is stranded; and a
 * tab becoming VISIBLE re-GETs too (#390), for a backgrounded tab that missed a
 * push without ever reconnecting. A
 * malformed push is DROPPED, never cast blindly, and a push that is OLDER than
 * what we have already applied is dropped too — the server publishes a
 * per-exercise monotonic `sequence` precisely so a late out-of-order push cannot
 * re-show a holding page over a world the controller has already resumed.
 * A failed re-GET keeps the previous snapshot — with ONE exception: a `403` means
 * the world is closed to participants, which is never a pause, so it CLEARS the
 * overlay rather than stranding a holding page across every reconnect (WR-001).
 *
 * NOTHING HERE TRUSTS ARRIVAL ORDER (CR-001). Two seed GETs race on every
 * startup — `ensureStarted` issues one and `connection.start()`'s `Connected`
 * transition fires the resync listener — and a push can land while a GET is in
 * flight. So every GET carries a generation + a push-count watermark taken when
 * it was ISSUED and is discarded if either moved (see `refetchLive`); otherwise
 * an older body could not only show the wrong page but REWIND the stale-push
 * cutoff below a push that has already been consumed and can never be replayed,
 * leaving a participant with no holding page over a frozen world until the next
 * transition.
 *
 * THE SESSION ENDS (COR-001). The live source is a TAB-lived singleton, but its snapshot, its
 * sequence cutoff, its GET and its hub connection all belong to ONE participant identity (and
 * its exercise). It therefore registers a reset with `core/auth/sessionReset`, which
 * `resetClientSession()` runs on sign-out and on every sign-in, next to `core/realtime`'s own
 * reset that STOPS the shared connection. The reset: detaches from the connection and marks the
 * source not started (so the next `ensureStarted()` - the next shell mount - does a full fresh
 * start: GET, subscribe and `connection.start()`, which opens a new connection on the NEW
 * token); returns the snapshot to the safe `'none'` and the cutoff to 0 (a different exercise
 * has its own sequence counter, and the previous identity's holding page must not outlive it);
 * and bumps `fetchGeneration`, so a GET still in flight for the old identity is discarded.
 * A shell that is STILL mounted (a listener is subscribed) re-attaches itself - deferred a
 * microtask so the connection's stop has begun whatever order the resets ran in, and only when
 * a session token is stored (a sign-out has just removed it: there is nothing to attach as).
 *
 * This story owns the TYPES (`./types.ts`) and this resolution seam. It does
 * NOT build the triggers that set overlay state server-side — Break Fiction's
 * guarded control (world-steering #27) is still out of scope (STORY-UPDATES
 * §B); tiered pause's server-authoritative write path (world-steering #26/07)
 * is what the live branch above now reads.
 *
 * Exercise-scoped (XC-001): the React Query key includes the resolved
 * exercise's `exerciseId`, read from `useExerciseContext()` for KEYING only
 * (WAVE0-REVIEW precedent 13) — never sent to the server as a client-supplied
 * scoping parameter (the mock ignores it entirely; a real endpoint scopes by
 * the authenticated session, server-side).
 *
 * Uses React Query — this is cacheable shell state, exactly like
 * `shellState.ts`/`chromeConfig.ts` (contrast `core/exerciseContext`'s
 * deliberately hand-rolled fail-closed gate, WAVE0-REVIEW precedent 16).
 *
 * World: participant. No COBRA, no UI — a pure data hook.
 */

import { useEffect, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import axios from 'axios'
import type { AxiosAdapter } from 'axios'
import { api } from '@/core/services/api'
import { useExerciseContext, useOptionalExerciseContext } from '@/core/exerciseContext'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { getAccessToken } from '@/core/auth/tokenStore'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { onWriteRefused } from '@/core/services/writeRefusal'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'
import type { RealtimeConnection } from '@/core/realtime/connection'
import { parseScenarioClockState } from '@/core/clock/serverClock'
import { SCENARIO_CLOCK_CHANGED_EVENT } from '@/core/clock/serverClockSync'
import type { OverlayRegister, OverlayState, OverlayStateKind } from './types'

/** `GET /api/overlay-state` (relative to the shared axios client's `/api` base). */
const OVERLAY_STATE_PATH = '/overlay-state'

/** The SignalR client event the backend's pause-overlay publisher pushes on. */
const OVERLAY_STATE_CHANGED_EVENT = 'OverlayStateChanged'

/**
 * How long after a freeze or resume of the scenario clock the page checks that the overlay followed
 * (#351). The clock push leaves the server just before the overlay push, so normally the overlay has
 * arrived by the first check and nothing is requested. Both fall inside the 3 seconds #351 asks for.
 */
export const CLOCK_FOLLOW_UP_MS: readonly number[] = [800, 2_300]

/** Backstop re-read while the page is visible, for a tab that heard neither push (#351). */
export const OVERLAY_RESYNC_INTERVAL_MS = 15_000

/** Wire shape of the (future) `/overlay-state` response body. */
type OverlayStateResponseBody = Omit<OverlayState, 'ended'> & { readonly ended?: unknown }

/**
 * All valid overlay states / registers. The runtime guards check membership
 * here so they match the wire contract — this seam swaps to a live endpoint
 * with no consumer change, so an out-of-enum value must fail closed, not be
 * cast blindly.
 */
const VALID_OVERLAY_STATE_KINDS: readonly OverlayStateKind[] = [
  'none',
  'pause',
  'endex',
  'broadcast',
]
const VALID_OVERLAY_REGISTERS: readonly OverlayRegister[] = ['in-fiction', 'out-of-fiction']

function isOverlayStateKind(value: unknown): value is OverlayStateKind {
  return typeof value === 'string' && (VALID_OVERLAY_STATE_KINDS as readonly string[]).includes(value)
}

function isOverlayRegister(value: unknown): value is OverlayRegister {
  return typeof value === 'string' && (VALID_OVERLAY_REGISTERS as readonly string[]).includes(value)
}

function isValidResponseBody(
  body: OverlayStateResponseBody | null | undefined,
): body is OverlayStateResponseBody {
  return (
    !!body &&
    isOverlayStateKind(body.state) &&
    isOverlayRegister(body.register) &&
    typeof body.message === 'string'
  )
}

/**
 * The safe fixed mock this Wave-1 seam resolves to (dev/test only — see
 * `USE_MOCK_OVERLAY_STATE`): no overlay active. This story renders mock
 * overlay state; it does not build a trigger UI to flip it (see module
 * header) — exercising the `'pause'`/`'endex'`/`'broadcast'` branches is a
 * test-time concern (mocking `useOverlayState` at the module boundary).
 */
const MOCK_OVERLAY_STATE: OverlayStateResponseBody = {
  state: 'none',
  register: 'in-fiction',
  message: '',
  ended: false,
}

/**
 * Short-circuits the network layer with a canned response so resolution is
 * instant in the current no-backend scaffold, while still exercising the
 * shared axios client's request pipeline (base URL, headers, interceptors)
 * exactly as a live endpoint call would.
 */
const mockAdapter: AxiosAdapter = config => Promise.resolve({
  data: MOCK_OVERLAY_STATE,
  status: 200,
  statusText: 'OK',
  headers: {},
  config,
})

/**
 * The SINGLE mock/live flip point (WAVE0-REVIEW precedent 15) — mirrors
 * `shellState.ts`'s `USE_MOCK_SHELL_STATE`. Mock in dev/test; a production
 * build without a backend fails closed (the query errors rather than serving
 * a canned state).
 */
const USE_MOCK_OVERLAY_STATE = USE_MOCK_DATA

async function fetchOverlayState(): Promise<OverlayState> {
  const response = await api.get<OverlayStateResponseBody>(
    OVERLAY_STATE_PATH,
    USE_MOCK_OVERLAY_STATE ? { adapter: mockAdapter } : undefined,
  )

  if (!isValidResponseBody(response.data)) {
    throw new Error(
      'fetchOverlayState: mock resolution returned a missing or invalid overlay state',
    )
  }

  return {
    state: response.data.state,
    register: response.data.register,
    message: response.data.message,
    ended: (response.data as { ended?: unknown }).ended === true,
  }
}

/**
 * The safe default `useOverlayState()` falls back to whenever the query has
 * no resolved data yet — while loading, on error, or absent: no overlay,
 * `'in-fiction'` register, no message. A channel/shell must never be blocked
 * from rendering because this query hasn't resolved, and it must never
 * default to SHOWING an overlay it wasn't told to show.
 */
const DEFAULT_OVERLAY_STATE: OverlayState = {
  state: 'none',
  register: 'in-fiction',
  message: '',
  ended: false,
}

// ---------------------------------------------------------------------------
// The LIVE data source (world-steering story 08) — module singleton, mirroring
// `liveReviewStore.ts`'s ensureStarted/subscribe/reconcile/resetForTests shape
// ---------------------------------------------------------------------------

/**
 * The wire body of `GET /api/overlay-state` and of an `OverlayStateChanged`
 * push: the frozen `OverlayState` triple plus the server's additive, opaque
 * `sequence` (see the module header's resilience note). `sequence` is optional
 * so a response that predates it — or the backend's own pre-wiring fallback
 * body — is still accepted rather than dropped as malformed.
 */
interface WireOverlayState {
  readonly state: OverlayStateKind
  readonly register: OverlayRegister
  readonly message: string
  readonly ended?: unknown
  readonly sequence?: number
}

/**
 * Fail-closed narrowing of anything the transport hands us (a push payload is
 * untyped at the transport layer) — never a blind cast. Mirrors
 * `liveReviewStore.ts`'s `isWireReviewItem`, and reuses the very same
 * enum-membership guards the mock branch validates with, so both transports
 * enforce one contract.
 */
function isWireOverlayState(value: unknown): value is WireOverlayState {
  if (typeof value !== 'object' || value === null) return false
  const wire = value as Record<string, unknown>
  return (
    isOverlayStateKind(wire.state) &&
    isOverlayRegister(wire.register) &&
    typeof wire.message === 'string'
  )
}

/** The wire `sequence`, or 0 when absent/not a finite number (see `WireOverlayState`). */
function readSequence(wire: WireOverlayState): number {
  return typeof wire.sequence === 'number' && Number.isFinite(wire.sequence) ? wire.sequence : 0
}

function toOverlayState(wire: WireOverlayState): OverlayState {
  return {
    state: wire.state,
    register: wire.register,
    message: wire.message,
    ended: wire.ended === true,
  }
}

/** The current live snapshot. Starts at the safe `'none'` default (fail closed). */
let liveSnapshot: OverlayState = DEFAULT_OVERLAY_STATE

/**
 * True once the server has answered at least once for THIS session (a GET, a push, or a 403
 * clear). Until then `ended` is only the first-paint scope seed; after, it is authoritative.
 */
let liveSettled = false

/**
 * THE ENDED LATCH (ended read-only review F-2). True once `ended` has been seen TRUE. A REFUSED
 * read (403) never clears it: `completed -> archived` answers the re-GET that way, and un-ending
 * the tab there would bring the write controls back over a run that is over. The server's own
 * `ended: false` DOES clear it: it says `ended: true` for both completed and archived, so
 * `false` after an end means a controller REOPENED the exercise (#580).
 *
 * Scoped by exercise id (`bindLiveExercise`, from the shell's resolved scope) so a different
 * exercise starts fresh, and dropped by the session reset (a new identity re-learns from its GET).
 */
let endedLatched = false

/** The exercise the latch was set for (`liveExerciseId` at the time). */
let endedLatchedFor: string | null = null

/** The exercise the live source is serving (keys the latch). `null` until a shell binds one. */
let liveExerciseId: string | null = null

/** The `sequence` of the most recently applied state — the stale-push cutoff. */
let lastAppliedSequence = 0

/**
 * Bumped for every GET *issued*, so a response can tell whether a newer GET has
 * since been issued and it is therefore stale. Production really does run two
 * concurrent seed GETs — `ensureStartedLive` fires one directly and
 * `connection.start()` emits `Connected`, which fires the resync listener — and
 * HTTP gives no response-ordering guarantee, so arrival order must not be
 * trusted (CR-001).
 */
let fetchGeneration = 0

/**
 * How many pushes have been APPLIED. Captured when a GET is issued and compared
 * when it resolves: a push that landed mid-flight is strictly more recent than
 * that GET's body (the server writes its store BEFORE it pushes), so the GET is
 * dropped rather than allowed to rewind the state — and, critically, rather than
 * allowed to rewind `lastAppliedSequence` below a push that has already been
 * consumed and can never be replayed.
 */
let appliedPushCount = 0

const liveListeners = new Set<() => void>()

let liveStarted = false
let unsubscribePush: (() => void) | null = null
let unsubscribeConnectionState: (() => void) | null = null
let unsubscribeVisibility: (() => void) | null = null
let unsubscribeClock: (() => void) | null = null
let resyncTimer: ReturnType<typeof setInterval> | null = null
let followUpTimers: ReturnType<typeof setTimeout>[] = []

/** The connection `ensureStartedLive` attached to, so a session reset re-attaches to the same. */
let attachedConnection: RealtimeConnection = realtimeConnection

function notifyLive(): void {
  for (const listener of liveListeners) listener()
}

/** Returns the live snapshot. Stable reference until the next change. */
function getLiveSettled(): boolean {
  return liveSettled
}

function getLiveSnapshot(): OverlayState {
  return liveSnapshot
}

/** Subscribes to live-snapshot changes; returns an unsubscribe function. */
function subscribeLive(listener: () => void): () => void {
  liveListeners.add(listener)
  return () => {
    liveListeners.delete(listener)
  }
}

/**
 * Adopts `next` and moves the stale-push cutoff to `sequence`. Notifies only on
 * a real change, so an idempotent re-GET (the reconnect resync) does not churn
 * every subscriber.
 */
function applyLive(incoming: OverlayState, sequence: number, refused = false): void {
  if (incoming.ended) {
    endedLatched = true
    endedLatchedFor = liveExerciseId
  } else if (!refused) {
    endedLatched = false
    endedLatchedFor = null
  }
  const next = endedLatched && !incoming.ended ? { ...incoming, ended: true } : incoming
  lastAppliedSequence = sequence
  const wasSettled = liveSettled
  liveSettled = true
  if (
    next.state === liveSnapshot.state &&
    next.register === liveSnapshot.register &&
    next.message === liveSnapshot.message &&
    next.ended === liveSnapshot.ended
  ) {
    if (!wasSettled) notifyLive()
    return
  }
  liveSnapshot = next
  notifyLive()
}

/**
 * Re-reads the authoritative state from `GET /api/overlay-state` — the seed on
 * start and the resync on every (re)connect. The GET is GROUND TRUTH for the
 * SEQUENCE BASELINE as well as the state: adopting it re-bases
 * `lastAppliedSequence`, so a server restart (which restarts the per-exercise
 * sequence counter) can never leave a client permanently dropping every later
 * push.
 *
 * Because it re-bases, it is ORDERING-GUARDED (CR-001) — a response is dropped
 * when either:
 *   - a NEWER GET has since been issued (`fetchGeneration`): two seed GETs really
 *     do race on every startup, and adopting the older body would show a pause
 *     state the server is not in; or
 *   - a push has been applied since this GET was issued (`appliedPushCount`): the
 *     server writes its overlay store BEFORE it broadcasts, so any push is
 *     strictly more recent than an in-flight GET's body.
 * A stale response is therefore discarded whole — never partially adopted, and
 * never allowed to rewind the cutoff below an already-consumed push.
 *
 * A failed/malformed read leaves the previous snapshot in place — never a guessed
 * or invented overlay — and the next reconnect retries. The ONE exception is a
 * `403`, which is definitive rather than transient: see `refetchLive`.
 */
async function refetchLive(): Promise<void> {
  const generation = ++fetchGeneration
  const pushesWhenIssued = appliedPushCount

  try {
    const response = await api.get<unknown>(OVERLAY_STATE_PATH)

    // Superseded by a newer GET, or overtaken by a push — either way this body is
    // no longer the freshest thing we know. Dropping it is safe: the newer GET
    // adopts its own body, and a push has already been applied.
    if (generation !== fetchGeneration || appliedPushCount !== pushesWhenIssued) return

    if (!isWireOverlayState(response.data)) return
    applyLive(toOverlayState(response.data), readSequence(response.data))
  } catch (error) {
    // WR-001: a `403` is DEFINITIVE, not transient. The server's lifecycle gate
    // refuses THIS route only where the world is closed to participants
    // (`build`/`archived`, and any unrecognised state) — `paused` and `completed`
    // are carved out precisely so an overlay can still render — so a 403 can
    // never mean "the world is paused". Keeping the previous snapshot there was
    // the bug: a tab frozen while `live` and still connected at `archived` re-GETs
    // a 403 on every reconnect and renders the holding page forever, healed only
    // by a full reload. So CLEAR the overlay instead.
    //
    // The clear is ordering-guarded exactly like the success path above, and it
    // deliberately does NOT rewind `lastAppliedSequence`: nothing about a refused
    // read makes an already-consumed push replayable. Nor does it clear `ended`
    // once that has been seen (F-2, `endedLatched`): `applyLive` keeps it latched,
    // so `completed -> archived` never brings the write controls back.
    //
    // Everything else stays FAIL-CLOSED — a `401` (unresolved scope), a `5xx`, a
    // malformed body, or a network failure keeps the previous snapshot and lets
    // the next reconnect resync, because none of those tells us the world is not
    // paused.
    if (axios.isAxiosError(error) && error.response?.status === 403) {
      if (generation !== fetchGeneration || appliedPushCount !== pushesWhenIssued) return
      applyLive(DEFAULT_OVERLAY_STATE, lastAppliedSequence, true)
    }
  }
}

/**
 * Reconciles one pushed `OverlayStateChanged` payload. A malformed payload is
 * dropped; so is one whose `sequence` is not NEWER than what we have already
 * applied (the out-of-order guard — see the module header).
 *
 * SG-002: an UNORDERABLE push — one with no (or a non-numeric) `sequence` — is
 * treated as malformed and dropped. The server stamps a sequence on every push;
 * only the GET fallback body served before the overlay slice is wired legitimately
 * lacks one, so tolerating a sequence-less PUSH would just be a hole in the stale
 * check.
 */
function reconcileLive(payload: unknown): void {
  if (!isWireOverlayState(payload)) return
  const sequence = readSequence(payload)
  if (sequence === 0 || sequence <= lastAppliedSequence) return

  applyLive(toOverlayState(payload), sequence)
  appliedPushCount += 1
}

/**
 * Calls `listener` each time the document becomes VISIBLE (never on hidden); returns the
 * remover. A no-op outside a browser.
 */
function onBecameVisible(listener: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined
  const handler = (): void => {
    if (document.visibilityState === 'visible') listener()
  }
  document.addEventListener('visibilitychange', handler)
  return () => document.removeEventListener('visibilitychange', handler)
}

function clearFollowUps(): void {
  for (const timer of followUpTimers) clearTimeout(timer)
  followUpTimers = []
}

/**
 * #351: a freeze also stops the scenario clock, and that is pushed separately. If the clock says the
 * exercise is frozen (or running again) and the overlay still says otherwise a moment later, the
 * overlay push was late or lost: re-read. The clock never decides what is shown, it only prompts the
 * read, because the server may have withheld the page on purpose.
 */
function followClock(payload: unknown): void {
  const clock = parseScenarioClockState(payload)
  if (clock === null) return
  clearFollowUps()
  followUpTimers = CLOCK_FOLLOW_UP_MS.map(delay => setTimeout(() => {
    const disagrees = clock.frozen
      ? liveSnapshot.state === 'none' && !liveSnapshot.ended
      : liveSnapshot.state === 'pause'
    if (disagrees) void refetchLive()
  }, delay))
}

/**
 * Tells the live source which exercise it serves (the shell's resolved scope), so the ended latch
 * is per exercise: binding a DIFFERENT exercise drops a latch set for the previous one.
 */
function bindLiveExercise(exerciseId: string): void {
  if (exerciseId === liveExerciseId) return
  const previous = liveExerciseId
  liveExerciseId = exerciseId
  // A latch set before any bind (endedLatchedFor null) belongs to this first exercise: keep it.
  if (endedLatched && endedLatchedFor !== null && endedLatchedFor !== exerciseId) {
    endedLatched = false
    endedLatchedFor = null
  }
  if (endedLatched && endedLatchedFor === null) endedLatchedFor = exerciseId
  // A SWITCH (not the first bind, which must not discard the seed GET): the snapshot is the old
  // exercise's. Drop its `ended`, discard any GET still in flight for it (it would otherwise latch
  // the new exercise), and re-read the new one.
  if (previous === null) return
  fetchGeneration += 1
  if (liveSnapshot.ended) {
    liveSnapshot = { ...liveSnapshot, ended: false }
    notifyLive()
  }
  if (liveStarted) void refetchLive()
}

/**
 * F-4: a participant WRITE refused with 403 re-reads the overlay, so a tab that missed the EndEx
 * push learns `ended` (and shows the ended banner, and drops its write controls) on the first
 * refusal instead of failing every later write the same way. Only while the live source runs (a
 * participant shell is mounted with live data); the GET is the same ordering-guarded `refetchLive`.
 */
function relearnAfterRefusedWrite(): void {
  // Once ended is latched there is nothing left to learn: a burst of refused writes costs no GETs.
  if (liveStarted && !endedLatched) void refetchLive()
}

/**
 * Starts the live source: the seeding GET plus the `OverlayStateChanged`
 * subscription on the SHARED realtime connection, with a reconnect-triggered
 * resync. Idempotent — the shell may mount `<OverlayLayer />` from more than
 * one place, and only one GET/subscription should result.
 */
function ensureStartedLive(connection: RealtimeConnection = realtimeConnection): void {
  if (liveStarted) return
  liveStarted = true
  attachedConnection = connection

  unsubscribePush = connection.subscribe(
    OVERLAY_STATE_CHANGED_EVENT,
    payload => reconcileLive(payload),
  )
  unsubscribeConnectionState = connection.onStateChange(state => {
    if (state === HubConnectionState.Connected) void refetchLive()
  })

  // #390: a tab coming back to the foreground re-GETs. Lifecycle transitions now push too,
  // but a backgrounded tab can miss a push (a throttled or dropped connection that never
  // reconnects), and the one stranding that matters is a Freeze holding page left over an
  // exercise that has since ended. The GET is the same ordering-guarded `refetchLive`, so
  // the generation and push-count guards apply to it exactly as to every other GET.
  // Mirrors `notificationsStore.ts` / `useReadOnlyRefresh.ts`. The GET body has no `sequence`,
  // so adopting it re-bases `lastAppliedSequence` to 0 ON PURPOSE (any later push then applies).
  unsubscribeVisibility = onBecameVisible(() => {
    void refetchLive()
  })

  unsubscribeClock = connection.subscribe(SCENARIO_CLOCK_CHANGED_EVENT, followClock)
  resyncTimer = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
    void refetchLive()
  }, OVERLAY_RESYNC_INTERVAL_MS)

  void refetchLive()
  void connection.start().catch(() => {
    // Hub unreachable — the GET above still seeded the snapshot, and a later
    // reconnect (onStateChange → Connected) resyncs via refetchLive().
  })
}

/** Drops the push and connection-state subscriptions and marks the source not started. */
function detachLive(): void {
  if (unsubscribePush !== null) unsubscribePush()
  if (unsubscribeConnectionState !== null) unsubscribeConnectionState()
  if (unsubscribeVisibility !== null) unsubscribeVisibility()
  if (unsubscribeClock !== null) unsubscribeClock()
  if (resyncTimer !== null) clearInterval(resyncTimer)
  clearFollowUps()
  unsubscribeClock = null
  resyncTimer = null
  unsubscribePush = null
  unsubscribeConnectionState = null
  unsubscribeVisibility = null
  liveStarted = false
}

/**
 * The session is ending (sign-out, or a sign-in replacing this identity): forget everything
 * that belonged to it. See the module header ("THE SESSION ENDS"). Registered below with
 * `core/auth/sessionReset`; synchronous and never throws.
 */
function resetLiveForSession(): void {
  const stillMounted = liveListeners.size > 0
  const connection = attachedConnection
  detachLive()
  // Never lowered, so a GET issued before this moment can tell it was superseded (CR-001).
  fetchGeneration += 1
  // Back to the safe 'none' AND to sequence 0: the next exercise counts its own sequence. The
  // ended latch belongs to the old identity too; the new one re-learns `ended` from its GET.
  endedLatched = false
  endedLatchedFor = null
  applyLive(DEFAULT_OVERLAY_STATE, 0)
  // The new session has not been heard from yet.
  liveSettled = false
  notifyLive()
  if (!stillMounted) return
  // A shell is still subscribed: nothing will call ensureStarted() for it again, so
  // re-attach here. A microtask later, so core/realtime's stop() has begun; and only with a
  // session to attach as.
  void Promise.resolve().then(() => {
    if (liveListeners.size > 0 && getAccessToken() !== null) ensureStartedLive(connection)
  })
}

/** Tears the subscription down and clears the snapshot. Test-only. */
function resetLiveForTests(): void {
  detachLive()
  attachedConnection = realtimeConnection
  liveSnapshot = DEFAULT_OVERLAY_STATE
  liveSettled = false
  endedLatched = false
  endedLatchedFor = null
  liveExerciseId = null
  lastAppliedSequence = 0
  fetchGeneration = 0
  appliedPushCount = 0
  liveListeners.clear()
}

/**
 * The module-singleton LIVE overlay-state source (see the module header). One
 * per runtime, like `liveReviewStore` — a participant tab is one session in one
 * host-resolved exercise, and both the GET and the hub group are scoped
 * SERVER-side (COR-001), never by anything this module sends.
 */
export const liveOverlayStateStore = {
  getSnapshot: getLiveSnapshot,
  isSettled: getLiveSettled,
  subscribe: subscribeLive,
  ensureStarted: ensureStartedLive,
  bindExercise: bindLiveExercise,
  resetForTests: resetLiveForTests,
}

/**
 * Resolves the current exercise's overlay state (`OverlayLayer.tsx`'s sole
 * data dependency — see that module for the self-contained mount contract).
 *
 * The PUBLIC CONTRACT is unchanged by story 08's live branch: only the data
 * source flips behind `USE_MOCK_DATA` (mock = the React Query read below;
 * live = `liveOverlayStateStore`'s GET + `OverlayStateChanged` push). Both
 * branches fall back to `DEFAULT_OVERLAY_STATE` (`'none'`) until real state
 * resolves, so the overlay layer never renders against a partial value and
 * never fails OPEN into showing an overlay nobody triggered.
 *
 * Exercise-scoped: the React Query key includes `exerciseId` for KEYING only
 * (precedent 13), and the live branch's scope is resolved entirely SERVER-side
 * (the session/host-resolved exercise gates both the GET and the hub group,
 * COR-001) — this module never sends an exercise id.
 */
export function useOverlayState(): OverlayState {
  return useOverlayStateResolution().state
}

/** The overlay state plus whether the server has answered yet (see {@link useExerciseEnded}). */
function useOverlayStateResolution(): { readonly state: OverlayState; readonly settled: boolean } {
  const { exerciseId } = useExerciseContext()

  // Live path only: kick off the seeding GET + the realtime subscription once
  // (idempotent — see `ensureStartedLive`). No-op under mock data.
  useEffect(() => {
    if (USE_MOCK_DATA) return
    liveOverlayStateStore.bindExercise(exerciseId)
    liveOverlayStateStore.ensureStarted()
  }, [exerciseId])

  const live = useSyncExternalStore(
    liveOverlayStateStore.subscribe,
    liveOverlayStateStore.getSnapshot,
    liveOverlayStateStore.getSnapshot,
  )
  const liveSettledNow = useSyncExternalStore(
    liveOverlayStateStore.subscribe,
    liveOverlayStateStore.isSettled,
    liveOverlayStateStore.isSettled,
  )

  const { data } = useQuery({
    queryKey: ['participant-shell', 'overlay-state', exerciseId],
    queryFn: fetchOverlayState,
    enabled: USE_MOCK_DATA,
  })

  return USE_MOCK_DATA
    ? { state: data ?? DEFAULT_OVERLAY_STATE, settled: data !== undefined }
    : { state: live, settled: liveSettledNow }
}

registerSessionReset(resetLiveForSession, import.meta.hot)
onWriteRefused(relearnAfterRefusedWrite, import.meta.hot)

/**
 * True once the exercise has ended (lifecycle `completed`): participants may still READ, but every
 * write is refused server-side (403). Drives the ended banner and the write-disable seam.
 * Absent on the wire is false. The caller may OR in `scope.status === 'completed'` as a
 * first-paint seed ONLY, until the overlay answer has landed.
 */
export function useExerciseEnded(): boolean {
  const { state, settled } = useOverlayStateResolution()
  // First-paint seed ONLY: the bound scope already says `completed` before the overlay answer
  // lands, so no write control flashes. Once the server has answered, `ended` is authoritative
  // (and, on the live source, LATCHED per exercise: a refused read of an `archived` exercise cannot
  // un-end the tab - see `endedLatched`).
  const scope = useOptionalExerciseContext()
  if (settled) return state.ended
  // The legacy `complete` literal is `completed` too: with `full` projected for both (F-1),
  // this seed is the only thing hiding write controls before the overlay answers.
  return state.ended || scope?.status === 'completed' || scope?.status === 'complete'
}
