/**
 * features/controller/hooks/usePauseState.ts
 * ---------------------------------------------------------------------------
 * The TIERED-PAUSE state machine (feature: world-steering, story 03; CTL-023,
 * D5-014/1.3, COR-050/053, XC-004, NFR-001). STAFF world (COBRA). This is the
 * KEYSTONE primitive other surfaces read once built — `DraftTimerDriver`
 * (engine-review-cockpit), the inject-queue burst-suspend, and
 * `participant-shell`'s `OverlayLayer` are DEFERRED consumers; this story
 * exposes the seam only and wires none of them.
 *
 * ## The four tiers (one active at a time)
 *   - `running` — the unpaused baseline; the world/engine/injects all live.
 *   - `injects` — INJECTS PAUSED: queued inject/burst firing halts; world +
 *     engine keep running. Never touches the scenario clock.
 *   - `engine`  — ENGINE PAUSED: new E8 content halts; injects + world continue.
 *     Never touches the scenario clock.
 *   - `freeze`  — WORLD FROZEN: everything halts AND the scenario clock stops
 *     (COR-050). Participants notice — so selecting it is GUARDED by a
 *     deliberate confirm step in `<PausePill>` (NOT a Director role-gate; that
 *     pattern belongs to Break Fiction, story 04).
 * Selecting a tier — or Resume (`'running'`) — replaces the prior one.
 *
 * ## MOCK <-> LIVE (story 07 — server-authoritative pause)
 * Behind the ONE `USE_MOCK_DATA` flag (`@/core/config/mockData`), mirroring
 * `useReviewQueue`'s split:
 *   - **mock** (dev/UAT, and every story-03 test): UNCHANGED — the tier lives in
 *     the module store below and Freeze installs the browser-local
 *     `pausableExerciseClock`. No backend call is made.
 *   - **live** (`USE_MOCK_DATA === false`): the tier flip is still optimistic and
 *     local (the console must respond instantly), and ADDITIONALLY
 *     `livePauseTierActions.setPauseTier` POSTs `/api/steering/pause-tier`, where
 *     the backend records the tier and, on the `freeze` transition, calls the
 *     native `IExerciseClock.Freeze`/`Unfreeze` — the clock
 *     `ReactionLoopHost.TickExerciseAsync` already checks (`IsFrozen`) to skip a
 *     tick, so a Freeze genuinely halts the engine.
 *
 * ## THE INVARIANT: never render a pause the server did not apply
 * A control that reports a state the server never applied is the failure this
 * story exists to eliminate, so the live path VERIFIES rather than assumes:
 *   - the POST resolves with the server's own `{ tier, clockFrozen }` (read off
 *     the native clock), and a Freeze that comes back `clockFrozen: false` — or
 *     a `409`, which the backend returns when it could not reach the clock at
 *     all — makes the console settle on the server's tier instead;
 *   - a FAILED POST tells us nothing about what the server did (the request may
 *     have been applied and only its response lost — a proxy 502/504, which is a
 *     documented UAT cold-start mode), so the console does not guess: it re-GETs
 *     and adopts the authoritative tier, undoing its own flip only if that read
 *     fails too. Blind-reverting a Resume whose response was lost would put
 *     WORLD FROZEN back on screen over a ticking engine;
 *   - superseding is tracked by SEQUENCE, not by tier value: values repeat, so
 *     `freeze -> running -> freeze -> running` would otherwise let the first
 *     request's late failure match the third transition's tier and clobber it
 *     minutes later (`core/services/api.ts` sets no axios timeout);
 *   - the kill-switch POST the `engine` tier fires is a SECOND, independent
 *     request, so its failure reverts the TIER too (via `setMode`'s
 *     `onRejected`) — otherwise the bar would snap back to LIVE under a pill
 *     still reading ENGINE PAUSED;
 *   - every revert is GUARDED: it applies only while our own tier is still the
 *     live one, so a stale failure can never clobber a newer toggle (the same
 *     rule `useEngineControl.setMode` uses, #337);
 *   - a freshly mounted console RESYNCS once via `fetchPauseTier()`, adopting
 *     the tier the exercise is actually in — but never a freeze the server
 *     reports as unapplied, and never over a choice the controller has already
 *     made while the GET was in flight.
 *
 * ## ENGINE PAUSED is the #337 kill switch (a FRONTEND-only unification)
 * `usePauseState()` composes `useEngineControl()` internally (both hooks are
 * called unconditionally on every render) and calls its `setMode('stop')` when
 * the `engine` tier is ENTERED — so the tier pill and `<EngineControlBar>` read
 * the ONE `engineControlStore` module singleton and can never contradict each
 * other about whether the engine is stopped. There is deliberately NO new
 * backend engine-control endpoint: this reuses the shipped
 * `kill-switch`/`restore` wiring.
 *
 * Leaving the tier RESTORES THE DISPLACED POSITION, not a hard-coded `'live'`:
 * entering remembers whatever the kill switch was on (`displacedEngineMode`)
 * and any exit weaker than `freeze` puts it back. So a controller who had chosen
 * SUGGEST-ONLY gets SUGGEST-ONLY back (never an automatic autonomy RAISE, §8.2
 * "only humans raise"), and `engine -> freeze -> running` cannot strand the bar
 * at STOP under a pill reading RUNNING. `engine -> freeze` itself keeps the
 * engine stopped and carries the debt forward — a stronger pause must never
 * restart generation.
 *
 * Only the lead controller may start the engine again. When another controller resumes, the server
 * refuses that half with a `403`: the tier change stands, and the engine stays stopped until the
 * lead re-arms it on the engine bar.
 *
 * KNOWN GAP (accepted): `freeze` entered directly from `running`/`injects` does
 * not itself stop the engine via the kill switch — the world freeze halts the
 * reaction loop through the scenario clock instead (`IsFrozen`), which is the
 * server-side enforcement AC1/AC2 specify.
 *
 * ## Clock: the safety invariant — stops on Freeze, and ONLY on Freeze
 * The FIRST Freeze installs the feature-local `pausableExerciseClock` via the
 * SHIPPED `setExerciseClock()` and calls `freeze()`, so the `staff-shell`
 * header SCENARIO clock stops immediately (the clock notifies its subscribers,
 * which `useScenarioTime` observes). Leaving Freeze calls `resume()` and LEAVES
 * the pausable clock installed — resetting to the wall-mirroring default would
 * jump scenario time forward by the frozen span; keeping it installed preserves
 * the accumulated-frozen offset so Resume loses zero scenario time (see
 * `pausableExerciseClock.ts`). Injects-paused / engine-paused NEVER call
 * `setExerciseClock`/`freeze`/`resume`: under them `scenarioNow()` advances
 * exactly as when running.
 *
 * ## Shared, ambient state (a module store)
 * Pause is a single world-state fact, not per-component: the tier the header
 * pill shows and the tier `<PausePill>` drives MUST be the same value. So the
 * tier + overlay-register live in a module-level store read via
 * `useSyncExternalStore` (the same store shape `postStore`/`reviewStore` use),
 * not `useState`. The pausable clock is likewise a single ambient instance.
 *
 * ## Telemetry (XC-004)
 * EVERY tier change — including the transition back to `running` — emits ONE
 * `steering_action` event in BOTH modes, with the SHAPE UNCHANGED from story 03
 * apart from an additive `payload.outcome`.
 *
 * **The one two-event case (AC-7 "exactly one per transition", refined).** An
 * APPLIED transition is exactly one event, `payload.outcome: 'applied'`. When a
 * transition does NOT stand — the server refused the Freeze, or its outcome was
 * unknown and the authoritative read disagreed — the console emits a SECOND event
 * for the correcting transition with `payload.outcome: 'reverted'` and
 * `reverted: true`. That is deliberate: for a story whose thesis is "never report
 * a pause the server did not apply", an audit trail that shows WORLD FROZEN for a
 * refused freeze and then silently corrects the screen would be the same lie moved
 * into the AAR. The pair is self-describing — never a silent correction, and never
 * a duplicate of the same transition.
 * Story 07 deliberately does NOT duplicate it now that a live POST also fires:
 * the backend endpoint emits no telemetry of its own, so this remains the single
 * audit record of a pause action (and it stands even if the POST later rejects
 * and the optimistic flip is reverted — the attempted change was real). A
 * server-sourced RESYNC adopt is not a controller action and emits nothing at
 * all — not the `steering_action`, and not the `engine.autonomy_changed` a
 * `setMode` call would log: it reflects the engine stop through
 * `engineControlStore.adoptServerMode` precisely so no safety action is ever
 * attributed to a human who did not take it (COR-018).
 *
 * It is emitted via the caller-safe `buildAndEmit` (never throws into
 * the action): `channel: 'system'`, `actor: { kind: 'system', actingHumanId,
 * role }`, `target: { entityType: 'exercise', entityId }`, `payload` naming the
 * transition. `exerciseId`/`timeZone` are STAMPING-ONLY (COR-001), sourced from
 * `useExerciseContext()`; the acting human AND role from `useControllerIdentity()`
 * (COR-018; the console's operating identity is the controller-identity seam, not
 * a `SessionProvider`/`useRole()` read — staff routes mount no session, and the
 * mock session is a participant, so `useControllerIdentity().role` (`'controller'`)
 * is the correct, SessionProvider-free actor role, matching `reviewActions.ts`).
 * Staff-only (XC-002).
 *
 * ## Overlay register — NOW LIVE (world-steering story 08)
 * `overlayRegister` (`'in-fiction' | 'out-of-fiction'`) is exposed alongside the
 * tier and picks which register a Freeze's participant holding page renders in
 * — in-fiction "We'll be right back" (the fiction preserved) vs out-of-fiction
 * "EXERCISE PAUSED" (the fiction deliberately broken). In LIVE mode the
 * currently-selected value is SENT with every pause-tier POST, so the server's
 * overlay publisher pushes the register the controller actually chose; this hook
 * still never imports `OverlayLayer`/`overlayState.ts` (the participant surface
 * reads its own state — the two worlds stay separate). Server-side it is
 * validated, not trusted: anything but `'in-fiction'` is coerced to
 * `'out-of-fiction'`, the conservative default, and it influences nothing but
 * the overlay copy. Under mock data nothing is sent at all (unchanged).
 *
 * KNOWN LIMITATION (accepted, not an AC): the register is carried by a tier
 * TRANSITION, so changing the selection WHILE already frozen does not re-push —
 * participants keep the register that was selected when the Freeze landed until
 * the next transition.
 *
 * ## A REFUSED Freeze is announced, not silently reverted (Gate-1 WR-003)
 * The server refuses a Freeze OUTRIGHT when the exercise is not in a running
 * lifecycle state — pre-start (`build`/`staged`) or past EndEx
 * (`completed`/`archived`) — recording no tier, touching no clock and publishing
 * no participant overlay. It answers `409` with a plain reason, which lands here
 * as `refusal` (cleared by the controller's next action or `dismissRefusal()`).
 * `<PausePill>` renders it as TEXT beside the pill (NFR-001: never colour alone,
 * keyboard-reachable, announced via `role="status"`).
 *
 * This is the one failure path that is NOT ambiguous, and it is handled
 * differently on purpose: a refusal is the server's promise that it recorded
 * nothing, so the console reverts DIRECTLY. Every other failure still goes down
 * the ask-don't-guess path (re-GET, adopt, revert only if that fails too), because
 * a lost response may sit over a change that WAS applied.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { isAxiosError } from 'axios'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { isServerClockInstalled, serverExerciseClock, setExerciseClock } from '@/core/clock'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { buildAndEmit } from '@/core/telemetry'
import { wallClockNowIso } from '@/core/time/wallClock'
import { scenarioNow } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { useControllerIdentity } from '../identity/controllerIdentity'
import {
  engineControlStore,
  useEngineControl,
  type EngineMode,
  type SetEngineModeOptions,
} from '../engine/hooks/useEngineControl'
import { pausableExerciseClock } from '../services/pausableExerciseClock'
import {
  asPauseTierRefusal,
  fetchPauseTier,
  setPauseTier,
  type PauseTierServerState,
} from '../services/livePauseTierActions'

/** The active pause tier. Exactly one is active at a time. */
export type PauseTier = 'running' | 'injects' | 'engine' | 'freeze'

/** The participant-visible pill label for each tier (NFR-001: text, not colour). */
export type PauseLabel = 'RUNNING' | 'INJECTS PAUSED' | 'ENGINE PAUSED' | 'WORLD FROZEN'

/**
 * Which register `participant-shell` renders a triggered overlay in — an
 * in-fiction holding screen vs. an out-of-fiction (breaks-the-fiction) page.
 * Exposed as a seam value only; this story does not render the overlay.
 */
export type OverlayRegister = 'in-fiction' | 'out-of-fiction'

/** The label shown for each tier — never colour-only (NFR-001). */
export const PAUSE_TIER_LABELS: Readonly<Record<PauseTier, PauseLabel>> = {
  running: 'RUNNING',
  injects: 'INJECTS PAUSED',
  engine: 'ENGINE PAUSED',
  freeze: 'WORLD FROZEN',
}

/**
 * A pause-tier change the SERVER REFUSED, held so the console can tell the
 * controller why (Gate-1 WR-003). Cleared by the next tier change or by an
 * explicit dismiss — never auto-hidden on a timer, because a controller who
 * looked away must still be able to find out why the world did not freeze.
 */
export interface PauseRefusal {
  /** The tier that was refused (today always `'freeze'`). */
  readonly tier: PauseTier
  /** The machine-readable refusal kind from the server. */
  readonly outcome: string
  /** The server's plain reason — rendered as TEXT, never colour alone (NFR-001). */
  readonly reason: string
}

/** What `usePauseState()` exposes to the console + the header pill. */
export interface PauseState {
  /** The active tier. */
  readonly tier: PauseTier
  /** The active tier's display label (INJECTS PAUSED / ENGINE PAUSED / WORLD FROZEN / RUNNING). */
  readonly label: PauseLabel
  /** Whether any pause tier is active (i.e. `tier !== 'running'`). */
  readonly isPaused: boolean
  /** Whether the world (and the scenario clock) is frozen. */
  readonly isFrozen: boolean
  /**
   * The overlay register a deferred `participant-shell` trigger will read.
   * Seam value only — this story does not render the overlay.
   */
  readonly overlayRegister: OverlayRegister
  /** Selects a tier (or `'running'` to Resume), replacing the prior one. */
  readonly setTier: (tier: PauseTier) => void
  /** Convenience: `setTier('running')`. */
  readonly resume: () => void
  /** Sets the overlay register the deferred participant-shell trigger will read. */
  readonly setOverlayRegister: (register: OverlayRegister) => void
  /**
   * The last tier change the server REFUSED, or `null`. Non-null means the console
   * has already backed out its optimistic flip and the controller must be TOLD why
   * (WR-003) — a Freeze that silently does nothing is the defect this feature
   * exists to eliminate.
   */
  readonly refusal: PauseRefusal | null
  /** Dismisses the current refusal notice (the controller has read it). */
  readonly dismissRefusal: () => void
  /**
   * Where Resume will leave the AI engine (#1103), so the console can say it BEFORE the press:
   * the position the pause displaced, else the engine's own current one. `'unknown'` until the
   * position has been read from the server; `null` when no pause holds the engine.
   */
  readonly engineAfterResume: EngineMode | 'unknown' | null
  /** The pause (not a person at the kill switch) is what holds the engine stopped. */
  readonly holdsEngine: boolean
  /**
   * The pause found the engine already stopped by a person, or could not tell. Resume leaves it
   * stopped, so the engine bar keeps saying STOPPED rather than PAUSED.
   */
  readonly stoppedBeforePause: boolean
}

// ---------------------------------------------------------------------------
// Module store — one ambient pause fact shared by every consumer
// ---------------------------------------------------------------------------

interface PauseStoreState {
  readonly tier: PauseTier
  readonly overlayRegister: OverlayRegister
  /** The last server refusal to surface, or `null`. Ambient like the tier itself. */
  readonly refusal: PauseRefusal | null
  /**
   * The kill-switch position the pause machine displaced when it stopped the
   * engine, or `null` when it owes no restore. Non-null means "the `engine` tier
   * (possibly since escalated to `freeze`) is holding the engine stopped and must
   * put this position back on the way out", so Resume restores the controller's
   * OWN pre-pause choice (e.g. SUGGEST-ONLY, or a stop made by hand) rather than
   * raising the engine to LIVE, and `engine -> freeze -> running` cannot leave the
   * bar stuck at STOP while the pill reads RUNNING.
   */
  readonly displacedEngineMode: EngineMode | null
}

/** A completed tier transition, returned so the hook can emit telemetry with context. */
export interface PauseTransition {
  readonly from: PauseTier
  readonly to: PauseTier
}

/**
 * How a tier transition ended, stamped on its `steering_action` payload:
 *   - `applied` — the controller's change took (the normal case);
 *   - `reverted` — an announced change did NOT stand and the console backed out
 *     (the server refused it, or its outcome was unknown and the authoritative
 *     read disagreed). Carries `reverted: true` alongside, so an AAR can never
 *     read a refused Freeze as a freeze that happened.
 */
export type PauseTierOutcomeTag = 'applied' | 'reverted'

let storeState: PauseStoreState = {
  tier: 'running',
  overlayRegister: 'out-of-fiction',
  refusal: null,
  displacedEngineMode: null,
}
const storeListeners = new Set<() => void>()

function emitStoreChange(): void {
  storeListeners.forEach(listener => listener())
}

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener)
  return () => {
    storeListeners.delete(listener)
  }
}

function getStoreSnapshot(): PauseStoreState {
  return storeState
}

/**
 * Drives the tier + the clock (the non-React core, unit-testable without a
 * component). Returns the transition, or `null` when the tier is unchanged so
 * the caller emits no duplicate telemetry.
 *
 * SAFETY: the clock is touched on Freeze and ONLY Freeze. Entering `freeze`
 * installs the pausable clock and freezes it; leaving `freeze` resumes it (and
 * leaves it installed, preserving the offset). Every other transition leaves
 * `scenarioNow()` advancing.
 *
 * SERVER CLOCK (live sessions): when `core/clock`'s server-synced clock is the
 * installed clock, the pausable clock is NOT installed — the freeze/resume here is
 * an optimistic override on the server clock, superseded by the server's push.
 * The pausable clock remains the mock-mode (no server) implementation.
 */
function applyTier(next: PauseTier): PauseTransition | null {
  const from = storeState.tier
  if (from === next) return null

  if (isServerClockInstalled()) {
    // A live session: the SERVER clock is authoritative (fix/noise-new-posts-clock). The
    // flip here is only OPTIMISTIC, so the header stops at once; the `ScenarioClockChanged`
    // push (or the next read) replaces it. No second, competing in-tab clock is installed.
    if (next === 'freeze') serverExerciseClock.optimisticFreeze()
    else if (from === 'freeze') serverExerciseClock.optimisticResume()
  } else if (next === 'freeze') {
    setExerciseClock(pausableExerciseClock)
    pausableExerciseClock.freeze()
  } else if (from === 'freeze') {
    pausableExerciseClock.resume()
  }

  storeState = { ...storeState, tier: next }
  emitStoreChange()
  return { from, to: next }
}

function applyOverlayRegister(register: OverlayRegister): void {
  if (storeState.overlayRegister === register) return
  storeState = { ...storeState, overlayRegister: register }
  emitStoreChange()
}

/**
 * Records (or clears) the server's refusal of a tier change. A controller's own
 * next action clears it — a stale "Freeze was refused" notice sitting over a
 * successful later Freeze would be its own kind of lie.
 */
function setRefusal(refusal: PauseRefusal | null): void {
  // Reference equality covers the no-op cases, INCLUDING null -> null (the common
  // "clear on the next action when there was nothing to clear" path).
  if (storeState.refusal === refusal) return
  storeState = { ...storeState, refusal }
  emitStoreChange()
}

/**
 * The register selection to SEND with a live pause-tier POST (story 08) — read
 * from the module store at call time rather than closed over, so a request can
 * never carry a selection the controller has already changed.
 */
function currentOverlayRegister(): OverlayRegister {
  return storeState.overlayRegister
}

/** Records (or clears) the kill-switch position the pause machine owes back. */
function setDisplacedEngineMode(mode: EngineMode | null): void {
  if (storeState.displacedEngineMode === mode) return
  storeState = { ...storeState, displacedEngineMode: mode }
  emitStoreChange()
}

/** From least to most AI. */
const ENGINE_MODE_ORDER: readonly EngineMode[] = ['stop', 'suggest-only', 'live']

/**
 * The server says which position "Pause engine" really replaced. Another controller may have
 * lowered the engine since this console last read it, and Resume must not undo that (#1103). It
 * only ever lowers the remembered position.
 */
function lowerDisplacedEngineMode(previous: EngineMode | undefined): void {
  const remembered = storeState.displacedEngineMode
  if (remembered === null || previous === undefined) return
  if (ENGINE_MODE_ORDER.indexOf(previous) < ENGINE_MODE_ORDER.indexOf(remembered)) {
    setDisplacedEngineMode(previous)
  }
}

/** "Pause engine" has stopped the engine here, and the server has not answered yet. */
let pauseStopUnanswered = false

/**
 * A Resume pressed before that answer. It waits, because the answer says which position the pause
 * replaced: restoring earlier could start an engine another controller had just stopped (#1103).
 */
let restoreOnAnswer: (() => void) | null = null

/** The kill-switch press "Pause engine" made. Resume lifts that one, never a stop made since. */
let pauseStopStamp: string | undefined

/**
 * The server keeps the engine stopped: this controller may not start it (`403`), or somebody has
 * stopped it again since the pause (`409`).
 */
function leavesEngineStopped(reason: unknown): boolean {
  const status = isAxiosError(reason) ? reason.response?.status : undefined
  return status === 403 || status === 409
}

/**
 * The engine-tier -> kill-switch mapping (the #337 unification). Entering the
 * `engine` tier STOPS the engine (remembering the displaced position); leaving it
 * for any tier weaker than `freeze` puts that position back. `engine -> freeze`
 * deliberately KEEPS the engine stopped — a stronger pause must never restart
 * generation — and carries the debt forward so the eventual Resume still
 * restores it.
 */
function applyEngineTierMode(
  exerciseId: string,
  transition: PauseTransition,
  setEngineMode: (mode: EngineMode, options?: SetEngineModeOptions) => void,
  onRejected?: (reason: unknown) => void,
): void {
  if (transition.to === 'engine') {
    if (storeState.displacedEngineMode === null) {
      // A position this console never read is not remembered as LIVE: Resume would then start AI
      // that somebody had stopped (#1103). Unknown means "leave it stopped".
      const { mode, modeKnown } = engineControlStore.getSnapshot(exerciseId)
      setDisplacedEngineMode(modeKnown || USE_MOCK_DATA ? mode : 'stop')
    }
    restoreOnAnswer = null
    // Already stopped here: nothing is posted, so there is no (new) answer to wait for.
    const posts = !USE_MOCK_DATA && engineControlStore.getSnapshot(exerciseId).mode !== 'stop'
    if (posts) {
      pauseStopUnanswered = true
      pauseStopStamp = undefined
    }
    const generation = sessionGeneration
    const answered = (): void => {
      if (generation !== sessionGeneration) return
      pauseStopUnanswered = false
      const restore = restoreOnAnswer
      restoreOnAnswer = null
      // Not when somebody has used the engine switch here meanwhile: that press is newer.
      if (engineControlStore.getSnapshot(exerciseId).mode === 'stop') restore?.()
      else if (restore) setDisplacedEngineMode(null)
    }
    setEngineMode('stop', {
      onApplied: receipt => {
        if (generation === sessionGeneration) {
          pauseStopStamp = receipt?.stamp
          lowerDisplacedEngineMode(receipt?.replaced)
        }
        answered()
      },
      onRejected: reason => {
        answered()
        onRejected?.(reason)
      },
    })
    return
  }

  if (transition.to === 'freeze') {
    restoreOnAnswer = null
    return
  }

  // Any tier that is not `engine` and not `freeze` means the pause machine no
  // longer holds the engine down — hand the controller's own position back.
  const restore = (): void => {
    const mode = storeState.displacedEngineMode
    if (mode === null) return
    setDisplacedEngineMode(null)
    setEngineMode(mode, { onRejected, ifStamp: pauseStopStamp })
  }
  if (pauseStopUnanswered) restoreOnAnswer = restore
  else restore()
}

/**
 * A tier change stamped with its position in this runtime's transition order.
 * Every in-flight request carries the sequence of the transition that started it,
 * and may only act while it is still the LATEST — comparing sequences rather than
 * tier VALUES, because values repeat: `freeze -> running -> freeze -> running`
 * would let the first request's late failure match the third transition's tier and
 * "revert" it minutes later (and `core/services/api.ts` sets no axios timeout, so
 * a hung request can outlive several toggles).
 */
interface SequencedTransition {
  readonly transition: PauseTransition
  readonly sequence: number
}

/** Monotonic, bumped by EVERY applied tier change — including reverts and adopts. */
let transitionSequence = 0

/** Applies a tier change and stamps it with the next sequence number. */
function applyTierSequenced(next: PauseTier): SequencedTransition | null {
  const transition = applyTier(next)
  if (!transition) return null
  return { transition, sequence: ++transitionSequence }
}

/** Whether `sequence` is still the newest transition — i.e. nothing has superseded it. */
function isLatest(sequence: number): boolean {
  return sequence === transitionSequence
}

/**
 * The tier the server's state ENTITLES the console to render. A recorded `freeze`
 * whose clock is not actually frozen is an inconsistent server state (the registry
 * refuses to record one), and rendering WORLD FROZEN off it would be the very lie
 * this story exists to eliminate — so it collapses to the closest honest tier.
 */
function authoritativeTier(server: PauseTierServerState): PauseTier {
  return server.tier === 'freeze' && !server.clockFrozen ? 'running' : server.tier
}

/**
 * Whether the live-mode one-shot resync GET has already been kicked off for this
 * runtime — `usePauseState()` is mounted by more than one surface (the pill and
 * the header), and only ONE of them should read the server tier (mirrors
 * `liveReviewStore.ensureStarted`'s idempotence).
 */
let resyncStarted = false

/**
 * Bumped by everything that SUPERSEDES an in-flight server read: a controller's own
 * tier change, and a session reset (sign-out / identity switch). A resync GET captures
 * it when the request STARTS and adopts only if it is unchanged when the response
 * lands — so a response that lands after the controller acted is stale and never
 * overwrites their newer choice (nor drives the pausable clock behind it), the same
 * supersede rule the POST's guarded revert uses; while an action taken BEFORE the GET
 * started never blocks it (#534 Copilot: a once-set flag froze every later evaluator
 * poll on a tab where a controller had acted). Never reset to 0, so a request from an
 * earlier session can never match a later value.
 */
let supersedeSequence = 0

/**
 * Reads the server's pause tier and adopts it, silently (no telemetry, no POST). The live-mode
 * mount resync below runs it once per runtime; a read-only console (demo-feedback story 11,
 * `access/useReadOnlyRefresh`) also runs it on an interval, because an evaluator never acts and
 * would otherwise keep the tier it saw on load, and so does a controller's console
 * (`usePauseTierRefresh`), because only a freeze is pushed. A no-op under mock data (the mock tier
 * is the in-tab store itself), and while this console's own change is unanswered, when the server
 * may still give the old tier. Never rejects.
 */
export function refreshPauseTierFromServer(exerciseId: string): Promise<void> {
  if (USE_MOCK_DATA || pendingTierPosts > 0) return Promise.resolve()
  const startedAt = supersedeSequence
  noteServerFreeze()
  const freezeChangesAtStart = freezeChanges
  return fetchPauseTier()
    .then(server => {
      // Superseded: the controller acted (or the session ended) while the GET was
      // in flight. Their choice is newer than this snapshot — never overwrite it.
      if (supersedeSequence !== startedAt) return

      // The server froze or resumed while the GET was in flight, so the answer may be from before
      // it. Adopting it could put a freeze back over a running world: ask again instead.
      if (freezeChanges !== freezeChangesAtStart) return refreshPauseTierFromServer(exerciseId)

      // Never adopt a freeze the server itself reports as not applied.
      const adopted = applyTierSequenced(authoritativeTier(server))
      if (!adopted) return

      // The pause payload carries no kill-switch position, so nothing about the engine is
      // assumed from it (#1103): the console re-reads the engine settings on every tier change
      // (`useEngineModeSync`), and that read says whether the engine is stopped. A position this
      // console owed back is dropped once somebody else ended the pause, because the restore was
      // theirs to make.
      if (adopted.transition.to === 'running' || adopted.transition.to === 'injects') {
        setDisplacedEngineMode(null)
      }
    })
    .catch(() => {
      // A failed/unrecognised resync leaves the local baseline untouched —
      // never a guessed tier. The controller's own next action is authoritative.
    })
}

/** Pause-tier POSTs of this console that the server has not answered yet. */
let pendingTierPosts = 0

/** Raised when a session ends, so that its late answers leave the next one's bookkeeping alone. */
let sessionGeneration = 0

/** More than one surface mounts the hook; one read is enough for all of them. */
let followInFlight = false

/** The last frozen state the server clock showed, and how often it has changed since the first. */
let lastFrozen: boolean | null = null
let freezeChanges = 0

/** Counts a freeze or resume once, however many surfaces mount the hook. */
function noteServerFreeze(): void {
  if (!serverExerciseClock.isSynced || serverExerciseClock.isFrozen === lastFrozen) return
  if (lastFrozen !== null) freezeChanges++
  lastFrozen = serverExerciseClock.isFrozen
}

/**
 * Follows a freeze or resume that did not come from this console: another controller's, or a pause
 * in a connected Cadence exercise. The server pushes every clock change, so a clock that disagrees
 * with the tier shown means the tier is out of date. Not while this console's own change is on its
 * way: the push for an earlier click would undo a later one on screen.
 */
function followServerFreeze(exerciseId: string): void {
  if (USE_MOCK_DATA || pendingTierPosts > 0 || followInFlight) return
  if (!isServerClockInstalled() || !serverExerciseClock.isSynced) return
  if (serverExerciseClock.isFrozen === (storeState.tier === 'freeze')) return
  followInFlight = true
  const generation = sessionGeneration
  void refreshPauseTierFromServer(exerciseId).finally(() => {
    if (generation === sessionGeneration) followInFlight = false
  })
}

/**
 * TEST-ONLY reset: returns the module store + ambient clock to the `running`
 * baseline between tests. Not for production — production has one long-lived
 * ambient pause fact per runtime.
 */
export function resetPauseStateForTest(): void {
  if (storeState.tier === 'freeze') pausableExerciseClock.resume()
  serverExerciseClock.clearOptimistic()
  storeState = {
    tier: 'running',
    overlayRegister: 'out-of-fiction',
    refusal: null,
    displacedEngineMode: null,
  }
  resyncStarted = false
  supersedeSequence = 0
  transitionSequence = 0
  pendingTierPosts = 0
  pauseStopUnanswered = false
  pauseStopStamp = undefined
  restoreOnAnswer = null
  lastFrozen = null
  followInFlight = false
  emitStoreChange()
}

/**
 * Sign-out / identity-switch reset (registered with `core/auth/sessionReset` below): the
 * pause fact is a module singleton that lives as long as the TAB, so without this the next
 * sign-in on the same tab would start from the previous session's tier, refusal notice and
 * displaced engine position, and its console would skip the mount resync. Unlike the test
 * reset it never rewinds the sequences — it ADVANCES both, so any request still in flight
 * from the ended session is superseded (its result lands on nobody's console).
 */
function resetPauseStateForSession(): void {
  if (storeState.tier === 'freeze') pausableExerciseClock.resume()
  serverExerciseClock.clearOptimistic()
  storeState = {
    tier: 'running',
    overlayRegister: 'out-of-fiction',
    refusal: null,
    displacedEngineMode: null,
  }
  resyncStarted = false
  sessionGeneration++
  pendingTierPosts = 0
  pauseStopUnanswered = false
  pauseStopStamp = undefined
  restoreOnAnswer = null
  followInFlight = false
  lastFrozen = null
  transitionSequence++
  supersedeSequence++
  emitStoreChange()
}

// Registered with `core/auth` (which cannot import this feature) rather than called from
// `endSession`; the unregister is tied to Vite's hot replacement of this module.
registerSessionReset(resetPauseStateForSession, import.meta.hot)

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

/**
 * Read-only: whether this console shows the world as frozen. For a component that only needs to
 * say so; it starts no server read of its own (the console's pause control does that).
 */
export function useWorldFrozen(): boolean {
  return useSyncExternalStore(subscribeStore, () => getStoreSnapshot().tier === 'freeze')
}

/**
 * The tiered-pause primitive. Reads the shared ambient pause fact and exposes
 * the tier, its label, the overlay-register seam, and the setters — every tier
 * change (incl. back to `running`) emits ONE `steering_action` telemetry event.
 * Must be called under an `<ExerciseContextProvider>` (fail-closed via
 * `useExerciseContext()`/`useControllerIdentity()`).
 */
export function usePauseState(): PauseState {
  const { exerciseId, timeZone } = useExerciseContext()
  const { actingHumanId, role } = useControllerIdentity()

  // The #337 kill switch — composed, not duplicated, so ENGINE PAUSED and
  // <EngineControlBar> read the ONE engineControlStore snapshot (see header).
  const { setMode: setEngineMode, mode: engineMode, modeKnown } = useEngineControl()

  const state = useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot)

  const emitTierChange = useCallback(
    (transition: PauseTransition, outcome: PauseTierOutcomeTag = 'applied') => {
      buildAndEmit({
        exerciseId,
        eventType: 'steering_action',
        channel: 'system',
        actor: { kind: 'system', actingHumanId, role },
        wallClockTime: wallClockNowIso(),
        scenarioTime: scenarioNow().toISOString(),
        timeZone,
        target: { entityType: 'exercise', entityId: exerciseId },
        payload: {
          action: 'pause-tier',
          from: transition.from,
          to: transition.to,
          label: PAUSE_TIER_LABELS[transition.to],
          outcome,
          ...(outcome === 'reverted' ? { reverted: true } : {}),
        },
      })
    },
    [exerciseId, timeZone, actingHumanId, role],
  )

  /**
   * Settles the console on the tier the SERVER says is true, as this console's own
   * correction of its own failed action — so the engine mode goes through the real
   * `setMode` (which POSTs + logs), not the silent adopt the mount resync uses.
   * Emits the WR-104 counter-event so the audit trail records that the announced
   * pause did not stand.
   */
  const settleFromServer = useCallback(
    (server: PauseTierServerState, sequence: number) => {
      if (!isLatest(sequence)) return
      const settled = applyTierSequenced(authoritativeTier(server))
      if (!settled) return
      emitTierChange(settled.transition, 'reverted')
      applyEngineTierMode(exerciseId, settled.transition, setEngineMode)
    },
    [emitTierChange, exerciseId, setEngineMode],
  )

  /**
   * Last resort when even the re-GET failed: undo our own optimistic flip. Guarded
   * by SEQUENCE, and carrying no `onRejected` so it cannot start a ping-pong.
   */
  const revertLocally = useCallback(
    (transition: PauseTransition, sequence: number) => {
      if (!isLatest(sequence)) return null
      const reverted = applyTierSequenced(transition.from)
      if (!reverted) return null
      emitTierChange(reverted.transition, 'reverted')
      applyEngineTierMode(exerciseId, reverted.transition, setEngineMode)
      return reverted
    },
    [emitTierChange, exerciseId, setEngineMode],
  )

  /**
   * A pause-tier POST that FAILED tells us nothing about what the server did —
   * the request may have been applied and only its response lost (a proxy
   * 502/504, a documented UAT cold-start mode). So don't guess: ASK. Adopt the
   * authoritative tier, and fall back to undoing our own flip only if that read
   * fails too.
   */
  const reconcileAfterFailure = useCallback(
    (transition: PauseTransition, sequence: number) => {
      if (!isLatest(sequence)) return undefined
      return fetchPauseTier()
        .then(server => settleFromServer(server, sequence))
        .catch(() => { revertLocally(transition, sequence) })
    },
    [settleFromServer, revertLocally],
  )

  /**
   * The server REFUSED this change outright (a `409` naming why): it recorded
   * nothing, so — unlike an ambiguous failure — there is nothing to ask about.
   * Back the optimistic flip out directly and SURFACE the reason, so the
   * controller learns why the world did not freeze rather than watching a control
   * quietly snap back (WR-003).
   */
  const handleRefusal = useCallback(
    (transition: PauseTransition, sequence: number, outcome: string, reason: string) => {
      if (!isLatest(sequence)) return
      revertLocally(transition, sequence)
      setRefusal({ tier: transition.to, outcome, reason })
    },
    [revertLocally],
  )

  const setTier = useCallback(
    (next: PauseTier) => {
      const applied = applyTierSequenced(next)
      if (!applied) {
        // Choosing Freeze over a freeze that Cadence made keeps the world frozen when Cadence
        // resumes. Nothing changes on screen, so the server only has to be told.
        if (next === 'freeze' && !USE_MOCK_DATA) {
          setRefusal(null)
          const sequence = transitionSequence
          setPauseTier(next, { actingHumanId, timeZone, overlayRegister: currentOverlayRegister() })
            .catch((error: unknown) => {
              if (!isLatest(sequence)) return
              const refusal = asPauseTierRefusal(error)
              setRefusal({
                tier: next,
                outcome: refusal?.outcome ?? 'failed',
                reason: refusal?.reason ?? 'Pulse could not be reached. Try again.',
              })
            })
        }
        return
      }
      const { transition, sequence } = applied
      supersedeSequence++

      // A new controller action clears any prior refusal notice — it described an
      // older attempt and must never sit over a newer, successful one.
      setRefusal(null)

      // ONE steering_action per APPLIED transition, in BOTH modes, shape unchanged
      // from story 03 — logged BEFORE any POST so the attempted change is on the
      // record. If it turns out not to have stood, a second event marks that
      // explicitly (see `emitTierChange`'s `outcome`), never a silent correction.
      emitTierChange(transition)

      // ENGINE PAUSED drives the SAME kill switch <EngineControlBar> drives.
      // Entering the tier fires TWO independent requests (this kill-switch POST
      // and the pause-tier POST below), so the kill switch's own failure has to
      // revert the TIER too. Since #675 the server's reaction loop also reads the
      // tier and halts new drafts under ENGINE PAUSED, so the kill switch is no
      // longer the tier's only enforcement; but a bar that snapped back to LIVE
      // under a pill still reading ENGINE PAUSED is exactly the contradiction AC3
      // forbids, so the two must still move together.
      applyEngineTierMode(exerciseId, transition, setEngineMode, reason => {
        // Only the lead may start the engine again, and nobody's Resume undoes a newer stop. The
        // Resume still stands, with the engine left stopped: taking the tier back would freeze the
        // world again under everybody.
        if (transition.to !== 'engine' && leavesEngineStopped(reason)) return

        const reverted = revertLocally(transition, sequence)
        if (!reverted || USE_MOCK_DATA) return

        // The pause-tier POST below may well have SUCCEEDED, leaving the server
        // holding a tier this console has now abandoned. Tell it we backed out —
        // otherwise story 08's overlay publisher shows participants a pause
        // nobody is claiming any more. Best effort: a failure here does NOT
        // revert again (that would be a ping-pong), and the local state already
        // matches what the controller can see.
        setPauseTier(reverted.transition.to, {
          actingHumanId,
          timeZone,
          overlayRegister: currentOverlayRegister(),
        }).catch(() => {})
      })

      if (USE_MOCK_DATA) return

      // Live: make the tier SERVER-authoritative (and, on Freeze, start-then-
      // freeze the native clock the reaction loop checks). The server's answer is
      // VERIFIED, not assumed: a Freeze that could not reach the clock comes back
      // as a 409 (rejection) or as `clockFrozen: false`, and either way the
      // console stops claiming WORLD FROZEN over a world that is still moving.
      // The selected overlay register rides along (story 08): the server's overlay
      // publisher pushes THIS register to participants, so the controller's choice
      // between the in-fiction and out-of-fiction holding page actually takes.
      pendingTierPosts++
      const generation = sessionGeneration
      setPauseTier(next, { actingHumanId, timeZone, overlayRegister: currentOverlayRegister() })
        .then(server => {
          if (!isLatest(sequence)) return
          const serverAppliedIt =
            server.tier === next && (next !== 'freeze' || server.clockFrozen)
          // We already hold the server's authoritative word — settle on it
          // directly rather than spending another round trip.
          if (!serverAppliedIt) settleFromServer(server, sequence)
        })
        .catch((error: unknown) => {
          // A definitive REFUSAL (409 + reason) is not an ambiguous failure: the
          // server promises it recorded nothing, so revert directly and TELL the
          // controller why. Anything else stays ambiguous — the request may have
          // been applied and only its response lost — and goes down the
          // ask-don't-guess path.
          const refusal = asPauseTierRefusal(error)
          if (refusal) {
            handleRefusal(transition, sequence, refusal.outcome, refusal.reason)
            return undefined
          }
          // Returned, so this change counts as unanswered until the question is settled.
          return reconcileAfterFailure(transition, sequence)
        })
        .finally(() => {
          if (generation !== sessionGeneration) return
          pendingTierPosts--
          followServerFreeze(exerciseId)
        })
    },
    [
      emitTierChange,
      exerciseId,
      setEngineMode,
      revertLocally,
      settleFromServer,
      reconcileAfterFailure,
      handleRefusal,
      actingHumanId,
      timeZone,
    ],
  )

  // Live path only: resync ONCE from the server so a freshly mounted console
  // adopts the tier the exercise is actually in (including a Freeze another
  // controller applied) instead of assuming `running`. Idempotent across the
  // multiple surfaces that mount this hook. No-op under mock data.
  //
  // A server-sourced adopt is NOT a controller action, so it emits no telemetry
  // and issues no POST — including for the engine tier, where it reflects the
  // stop through `engineControlStore.adoptServerMode` (a silent local write)
  // instead of `setMode`, which would log an `engine.autonomy_changed` safety
  // action attributed to THIS console's acting human for something they never
  // did (COR-018/XC-004 accuracy) and re-issue a kill-switch command nobody
  // gave. It still applies the tier's local effects (the pausable clock, the
  // bar's position) so the console never contradicts the server.
  useEffect(() => {
    if (USE_MOCK_DATA || resyncStarted) return
    resyncStarted = true
    void refreshPauseTierFromServer(exerciseId)
  }, [exerciseId])

  // Checked after the current task: this console's own click moves the clock before the tier.
  useEffect(
    () => serverExerciseClock.subscribe(() => {
      noteServerFreeze()
      queueMicrotask(() => followServerFreeze(exerciseId))
    }),
    [exerciseId],
  )

  const resume = useCallback(() => setTier('running'), [setTier])

  const setOverlayRegister = useCallback((register: OverlayRegister) => {
    applyOverlayRegister(register)
  }, [])

  const dismissRefusal = useCallback(() => {
    setRefusal(null)
  }, [])

  const engineHalted = state.tier === 'engine' || state.tier === 'freeze'
  const engineAfterResume = !engineHalted
    ? null
    : state.displacedEngineMode ?? (modeKnown ? engineMode : 'unknown')
  const holdsEngine = state.tier === 'engine'
    || (state.tier === 'freeze' && state.displacedEngineMode !== null)
  const stoppedBeforePause = holdsEngine && state.displacedEngineMode === 'stop'

  return useMemo<PauseState>(
    () => ({
      tier: state.tier,
      label: PAUSE_TIER_LABELS[state.tier],
      isPaused: state.tier !== 'running',
      isFrozen: state.tier === 'freeze',
      overlayRegister: state.overlayRegister,
      setTier,
      resume,
      setOverlayRegister,
      refusal: state.refusal,
      dismissRefusal,
      engineAfterResume,
      holdsEngine,
      stoppedBeforePause,
    }),
    [
      state.tier,
      state.overlayRegister,
      state.refusal,
      setTier,
      resume,
      setOverlayRegister,
      dismissRefusal,
      engineAfterResume,
      holdsEngine,
      stoppedBeforePause,
    ],
  )
}
