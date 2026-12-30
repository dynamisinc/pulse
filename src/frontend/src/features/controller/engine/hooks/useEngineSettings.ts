/**
 * features/controller/engine/hooks/useEngineSettings.ts
 * ---------------------------------------------------------------------------
 * The engine SETTINGS read/write hook (feature: autonomy-safety, stories 06 +
 * 07; ADP-025/NFR-005, COR-001, COR-018, ADP-042, D5 §2 "Engine control").
 * STAFF world — pure hook, no UI, no COBRA.
 *
 * The SINGLE SOURCE both `<EngineSettingsPanel>` (this story) and
 * `<EngineControlBar>`'s "Live" label read — this hook is the first cockpit
 * consumer to actually read story 05's `GET /api/engine/settings`; its
 * `effectiveLevel` is the value any consumer must label the posture from
 * (WR-003 of story 05); this hook never re-derives it from
 * `exerciseDefaultLevel` + `safetyClampActive` itself, it is read verbatim
 * off the server response.
 *
 * ## Rebuild history — read before touching the reconciliation below
 * This hook was built three times on an OPTIMISTIC-update-with-revert model
 * (flip the display immediately, revert to a per-field "last confirmed"
 * baseline on rejection). That model produced SIX Criticals across two Gate-1
 * review passes, every one the same root cause: the model ordered responses
 * by ISSUANCE but applied them on LANDING, so a late response could overwrite
 * strictly newer truth (a stale GET erasing a fresh clamp; a per-field
 * "confirmed baseline" itself corrupted by a late GET; a shared sequence
 * across two mutations writing DISJOINT fields losing a genuinely successful
 * change; the refetch racing the optimistic flip it was meant to observe).
 * Two of those six were reproduced with EXECUTED probe tests, and all six
 * passed a fully green suite — the bug class survived being "better guarded"
 * twice.
 *
 * Tom's decision (recorded here per the story's instruction to state the
 * deviation, not quietly reword the AC): DROP THE OPTIMISTIC MODEL ENTIRELY.
 * This is a low-frequency admin surface (an operator changes autonomy posture
 * rarely) — the responsiveness optimism bought is worth very little against
 * six Criticals of one class. AC3/AC4 ("posts the change with an optimistic
 * update that reverts on rejection ... so the panel never claims an autonomy
 * posture the backend didn't actually apply") are satisfied here by AWAITING
 * the response and applying it, rather than by optimistically asserting a
 * value and reverting it — which meets that AC's actual INTENT ("the panel
 * never claims a posture the backend didn't apply") more completely than the
 * optimistic model ever did, since nothing is ever asserted before the server
 * confirms it.
 *
 * ## The new model: await, then apply. No speculation, nothing to revert.
 * `setAutonomyDefault`/`setTierPolicyMode` write NO speculative value into the
 * display. On issuing the POST, the SPECIFIC control clicked is marked
 * "pending" (`pendingAutonomyDefault`/`pendingTierPolicy`) so
 * `<EngineSettingsPanel>` can disable it with an in-flight affordance — the
 * `settings` object itself is untouched until a response lands. On success,
 * the FULL authoritative `EngineSettingsDto` from the response is applied
 * verbatim (all three endpoints return the identical shape — story 05's
 * "Build notes" — so no follow-up read is ever needed). On rejection, the
 * pending flag clears, the error is surfaced, and `settings` is EXACTLY what
 * it was before the click — there is no revert, because nothing was ever
 * asserted.
 *
 * ## Serialization — how the four remaining historical bugs are made
 * UNREPRESENTABLE rather than better-guarded
 * Dropping optimism alone does not close every hole: two DIFFERENT mutations
 * (autonomy-default, tier-policy) write DISJOINT fields on the SAME
 * `EngineSettingsDto`, and a background refetch (the kill-switch settling, or
 * the flyout's own open-transition GET) can still be triggered while a
 * mutation is outstanding. If those were allowed to race freely, a single
 * "apply if newer" counter would reproduce exactly the historical bug this
 * hook exists to stop: a later-issued response landing first, then an
 * earlier-issued (but genuinely successful) response for a DIFFERENT field
 * arriving after it and being discarded as "stale" — silently losing a
 * confirmed change with no error shown (the exact "superseded autonomy
 * success never reached the display" Critical, which failed UNSAFE).
 *
 * So this hook is FULLY SERIALIZED, per exercise: at most ONE request (the
 * GET or either mutation) is ever outstanding at a time.
 *  - A mutation is a NO-OP if a request is already in flight (the UI already
 *    disables BOTH controls whenever anything is in flight — see below — so
 *    this is a defensive guard, not a normal path).
 *  - `refetch()` (an explicit invalidation — the panel opening, or the kill
 *    switch settling) QUEUES if a request is already in flight (mutation OR
 *    another GET) and fires from that request's `.finally()` once it settles
 *    — never silently dropped (this generalizes the original CR-101 "queued,
 *    not dropped" GET-vs-GET fix to also cover GET-vs-mutation).
 * With at most one request ever outstanding, "issued after" and "lands after"
 * are the same thing by construction — the four races above (two mutations
 * racing each other; a GET racing a mutation either direction) cannot occur,
 * not merely "are guarded against".
 *
 * `<EngineSettingsPanel>` disables BOTH the autonomy and tier-policy controls
 * whenever ANYTHING is in flight (`loading || pendingAutonomyDefault ||
 * pendingTierPolicy`), not only the one just clicked — the AC's "disable that
 * control" is satisfied (the clicked control is certainly among the disabled
 * ones) and this is what upholds the serialization invariant end to end: a
 * real operator can never even attempt to start a second concurrent request.
 *
 * ## The one guard this hook still keeps (Tom's instruction, verbatim)
 * "The GET needs exactly one guard: a single 'latest applied response'
 * counter, incremented on every applied response (GET or mutation), ignoring
 * anything older on landing. One counter, one rule, no per-field
 * bookkeeping." Implemented as `nextSeq`/`appliedSeq` below: every issued
 * request gets the next sequence number; on landing, a response is applied
 * (written into `settings`) only if its own sequence is STRICTLY NEWER than
 * whatever has already been applied. Given the serialization above, this
 * guard's "discard" branch should be structurally unreachable through normal
 * use (there is never a second request in flight to race against) — it is
 * kept anyway as the cheap, explicit belt-and-braces Tom's instruction calls
 * for, and as protection if a future change ever loosens the serialization.
 * There is deliberately NO second sequence number, NO per-field tracker, and
 * NO confirmed-vs-optimistic split — if a change here starts to need one of
 * those, that is the exact shape that failed three times; delete rather than
 * guard.
 *
 * `isLiveGeneration` is NOT a second counter and does not participate in
 * ordering. The sequence counter answers "is this response older than what is
 * already applied?"; that question is only meaningful WITHIN one generation of
 * the bookkeeping, and `resetForTests`/`setForTests` replace the whole
 * generation. So each request carries back the object it was issued against and
 * every landing handler drops out if that object has since been retired — see
 * {@link isLiveGeneration} for the concrete failure this fixes.
 *
 * ## MOCK <-> LIVE (`USE_MOCK_DATA`, `@/core/config/mockData`)
 * Mock renders a plausible static snapshot with NO network call — matching
 * every other engine hook's mock/live split. A mock mutation updates the
 * local snapshot INSTANTLY and directly (there is no server to race, so
 * nothing here needs the serialization/sequencing above at all); `refetch()`
 * is a no-op under mock (there is nothing to refetch — the mock store already
 * reflects every local mutation immediately).
 *
 * ## `forbidden` IS STICKY (story 05 AC6/#297)
 * A 403 means "assigned staff but not a controller" — once seen from ANY
 * mutating call, the panel renders read-only from then on. A LATER successful
 * GET must NEVER clear it back to `false` — `GET /settings` is deliberately
 * 200 for a non-controller (an evaluator can watch), so this hook's own
 * open-transition refetch would otherwise silently re-enable the controls the
 * moment the panel is reopened.
 *
 * ## STORY 07 — the generation-provider cut/restore lever (ADP-042)
 * `cutGenerationToFake`/`restoreGenerationProvider` are a THIRD pair of
 * mutations added onto the SAME hook, reusing every mechanism above verbatim:
 * await-then-apply (no speculative value), the shared per-exercise
 * `requestInFlight` serialization (a provider-lever click is a no-op while
 * the GET or either OTHER mutation is outstanding, and vice versa — one
 * shared guard across all four mutation kinds, not a fourth parallel one),
 * and the single sequence-number "latest applied response" guard. A single
 * `pendingProviderLever` flag covers both directions (cut and restore can
 * never both be the live control at once — the panel renders exactly one of
 * them depending on `providerCutToFake`), mirroring `pendingAutonomyDefault`/
 * `pendingTierPolicy`'s per-control shape.
 *
 * **WR-003, applied to the provider axis.** `effectiveProvider` and
 * `providerCutToFake` are read VERBATIM off the applied `EngineSettingsDto` —
 * this hook (and `<EngineSettingsPanel>`) never re-derives "a cut is active,
 * therefore effectively Fake" by comparing `provider` against
 * `providerCutToFake`. That is exactly the mislabelled-posture bug class the
 * configured/effective split exists to prevent, now on a second field pair.
 *
 * **`alreadyFake` is presented honestly, not discarded.** When the startup-
 * configured provider is already `Fake` (every environment today, including
 * UAT), the backend reports a real no-op via `alreadyFake: true` rather than
 * a false "I just locked something down" signal. This hook passes that fact
 * straight through in `settings.alreadyFake`; the panel renders the cut
 * control as INERT (disabled, with an explanatory note) rather than
 * presenting a control that looks live but does nothing.
 *
 * **No telemetry emitted here either** — story 07's two endpoints emit their
 * own server-side `engine.provider_changed` event on both directions (see
 * that story's Build notes), so this hook stays silent for the same reason
 * the settings mutations above do: a client emission would double the audit
 * record.
 *
 * ## SWAMPED MODE (PROVIDER-GOVERNANCE §8)
 * `setSwampedMode` is a FIFTH mutation on the same serialized mechanism. Its POST
 * returns an autonomy-state DTO, not settings, so on a 200 the SAME flow (still
 * holding `requestInFlight`, one sequence number) issues `GET /settings` and applies
 * THAT as the authoritative state — nothing is asserted before the server confirms,
 * and `useSwampedMode` derives its flag from `settings.autonomy.swampedMode`. A 400/403
 * leaves `settings` untouched and sets `swampedError` (kept apart from `error`, and a
 * 403 does NOT flip the sticky `forbidden`: it is the lead gate, like ambient).
 * `onConfirmed` fires once, after the POST's 200 (never on a refusal). Live, the server
 * records the change itself (#618), so `useSwampedMode` emits nothing from it; it is the
 * mock-mode telemetry hook only. Mock: instant local flip.
 *
 * **Queueing + background refresh (CR-001).** A swamped request made while another request
 * is in flight is queued (first wins: further swamped clicks are ignored while one is
 * pending, and the control shows as unavailable then) and run from `settle`, so an OFF
 * always lands.
 * `refreshInBackground()` (the console poll) is a GET that never sets `loading`, so no
 * control disables and the panel shows nothing new; it keeps the one in-flight slot.
 *
 * ## PER-EXERCISE SCOPE (COR-001)
 * Module-singleton store keyed by `exerciseId` — mirrors `useEngineControl`'s
 * / `useSwampedMode`'s shape (`subscribe`/`resetForTests`), so a remount under
 * a different exercise reads a distinct snapshot and no exercise's engine
 * settings leak into another's.
 *
 * ## NO TELEMETRY EMITTED HERE
 * Like the kill-switch / restore / swamped-mode endpoints (which record their
 * own staff-change events since #618), story 05's two settings
 * endpoints emit their own server-side XC-004 events
 * (`engine.autonomy_default_changed` / `engine.tier_policy_changed`) — see
 * that story's "Build notes". Duplicating an emit here would double the audit
 * record, so this hook intentionally emits nothing.
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { useExerciseContext } from '@/core/exerciseContext'
import { useControllerIdentity } from '../../identity/controllerIdentity'
import { engineControlStore } from './useEngineControl'
import {
  cutGenerationToFake as postCutGenerationToFake,
  describeAmbientPolicyError,
  describeSettingsError,
  describeSwampedModeError,
  getSettings as fetchSettings,
  restoreGenerationProvider as postRestoreGenerationProvider,
  setAmbientPolicy as postAmbientPolicy,
  setAutonomyDefault as postAutonomyDefault,
  setSwampedMode as postSwampedMode,
  setTierPolicyMode as postTierPolicyMode,
  type AutonomyDefaultLevel,
  type EngineSettingsDto,
  type TierPolicyMode,
} from '../services/engineSettingsActions'
import {
  AMBIENT_AUTONOMOUS_NOT_AUTHORIZED_MESSAGE,
  DEFAULT_AMBIENT_POLICY,
  type AmbientPolicyDraft,
} from '../models/ambientPolicyContract'

export type {
  AmbientMode,
  AmbientPolicyDraft,
  AmbientPolicyDto,
} from '../models/ambientPolicyContract'
export type {
  AutonomyDefaultLevel,
  EngineSettingsAutonomy,
  EngineSettingsDto,
  TierPolicyMode,
} from '../services/engineSettingsActions'

// ---------------------------------------------------------------------------
// The mock snapshot (USE_MOCK_DATA — no network call)
// ---------------------------------------------------------------------------

/**
 * A plausible static settings snapshot, mirroring story 05's actual shipped
 * exercise default: healthy (no clamp), Suggest base/effective, `auto` tier
 * policy, the offline Fake provider with no bound deployments (matches dev/
 * UAT's real Generation config today). `provider` is `Fake`, so — matching
 * the live `EngineSettingsDto.From` projection's own logic — `alreadyFake` is
 * `true` and `providerCutToFake` is `false`/`effectiveProvider` equals
 * `provider`: the cut/restore lever is INERT here, exactly as it is in every
 * environment today (WR-002/story 07 — this mock is what UAT actually runs
 * on, so it must render the SAME honest "nothing to cut" posture the real
 * backend would).
 *
 * `inMemoryStateNote` is a byte-for-byte copy of the backend's
 * `EngineSettingsDto.InMemoryNote` constant (`EngineSettingsContracts.cs`) —
 * kept in sync BY HAND since the two live in different languages with no
 * shared source of truth; see `useEngineSettings.test.ts`'s WR-002 content
 * assertion for the guard that catches this copy drifting out of sync again.
 *
 * Exported (Gate-2 fold WR-G2-007) so `EngineSettingsPanel.test.tsx`'s own
 * `dto()` fixture factory can read `inMemoryStateNote` off THIS constant
 * instead of re-typing the note string a third time — one frontend source of
 * truth for the wording, still kept in sync by hand against the backend
 * constant across the language boundary.
 */
export const MOCK_ENGINE_SETTINGS: EngineSettingsDto = {
  provider: 'Fake',
  effectiveProvider: 'Fake',
  providerCutToFake: false,
  alreadyFake: true,
  tiers: [
    { tier: 'Ambient', model: 'fake-ambient (mock)', deployment: '', zdrCapable: false },
    { tier: 'Standard', model: 'fake-standard (mock)', deployment: '', zdrCapable: false },
  ],
  autonomy: {
    swampedMode: false,
    generationStopped: false,
    safetyClampActive: false,
    degradedReason: null,
    exerciseDefaultLevel: 'suggest',
    effectiveLevel: 'suggest',
  },
  // Mock mode authorizes timeout auto-send so the toggle -> timer path works end to end.
  timeoutAutoSendAuthorized: true,
  tierPolicyMode: 'auto',
  inMemoryState: true,
  inMemoryStateNote:
    'Autonomy default, tier-policy mode, the generation-provider cut and the ambient-chatter ' +
    'policy are held in process memory; a restart resets them to suggest / auto / the ' +
    'startup-configured provider / ambient Off.',
  // Dark by default (#168 AC1/AC0). `autonomousAuthorized: false` mirrors an
  // ungoverned environment, so mock mode exercises the rejection path too.
  ambientPolicy: { ...DEFAULT_AMBIENT_POLICY, autonomousAuthorized: false },
}

// ---------------------------------------------------------------------------
// The per-exercise module-singleton store (mirrors `useEngineControl`'s shape)
// ---------------------------------------------------------------------------

interface EngineSettingsState {
  /** `null` while the live GET hasn't resolved yet (mock is never `null`). */
  readonly settings: EngineSettingsDto | null
  /** A GET is in flight (initial load or an explicit `refetch()`). */
  readonly loading: boolean
  /** The last relevant failure's display message, or `null`. */
  readonly error: string | null
  /**
   * `true` once a 403 has been seen from a mutating call — the panel renders
   * read-only from then on (story 05 AC6/#297). STICKY: a later successful
   * GET never clears this back to `false`.
   */
  readonly forbidden: boolean
  /** The autonomy-default POST is outstanding — disable ONLY that control. */
  readonly pendingAutonomyDefault: boolean
  /** The tier-policy POST is outstanding — disable ONLY that control. */
  readonly pendingTierPolicy: boolean
  /**
   * The provider-lever POST (cut OR restore — see module header, story 07) is
   * outstanding — disable that control. One flag covers both directions:
   * exactly one of the cut/restore controls is ever rendered at a time.
   */
  readonly pendingProviderLever: boolean
  /** The ambient-policy POST is outstanding (#168). */
  readonly pendingAmbientPolicy: boolean
  /** The last ambient-policy save failure's message (kept apart from `error`), or `null`. */
  readonly ambientError: string | null
  /** The swamped-mode POST (and its follow-up settings GET) is outstanding. */
  readonly pendingSwampedMode: boolean
  /** The last swamped-mode refusal/failure message, or `null`. */
  readonly swampedError: string | null
  /**
   * Why `swampedError` is set: a server `refusal` (cleared once the server's swamped state
   * changes) or a failed `reread` after a confirmed change (cleared by the next applied GET).
   */
  readonly swampedErrorKind: 'refusal' | 'reread' | null
  /** Wall-clock ms (staff-only) when a settings GET was last APPLIED; `null` = never (or mock). */
  readonly lastAppliedAt: number | null
  /** Consecutive failed settings refreshes (background or foreground); reset by an applied GET. */
  readonly refreshFailures: number
}

const DEFAULT_STATE: EngineSettingsState = {
  settings: null,
  loading: false,
  error: null,
  forbidden: false,
  pendingAutonomyDefault: false,
  pendingTierPolicy: false,
  pendingProviderLever: false,
  pendingAmbientPolicy: false,
  ambientError: null,
  pendingSwampedMode: false,
  swampedError: null,
  swampedErrorKind: null,
  lastAppliedAt: null,
  refreshFailures: 0,
}

const MOCK_STATE: EngineSettingsState = {
  settings: MOCK_ENGINE_SETTINGS,
  loading: false,
  error: null,
  forbidden: false,
  pendingAutonomyDefault: false,
  pendingTierPolicy: false,
  pendingProviderLever: false,
  pendingAmbientPolicy: false,
  ambientError: null,
  pendingSwampedMode: false,
  swampedError: null,
  swampedErrorKind: null,
  lastAppliedAt: null,
  refreshFailures: 0,
}

/**
 * Non-reactive bookkeeping alongside the displayed `EngineSettingsState` —
 * deliberately minimal (see the module header: ONE counter, no per-field
 * tracker). Kept OUT of the reactive state since none of it should itself
 * trigger a re-render.
 */
interface EngineSettingsInternal {
  /** Monotonic — incremented once per request ISSUED (GET or either mutation). */
  nextSeq: number
  /** The sequence of the most recently APPLIED response. See module header. */
  appliedSeq: number
  /**
   * `true` whenever ANY request (the GET or either mutation) is outstanding
   * for this exercise — the serialization invariant. See module header.
   */
  requestInFlight: boolean
  /**
   * `true` when an explicit `refetch()` arrived while `requestInFlight` was
   * already `true` — run once the in-flight request settles, never dropped.
   */
  refetchQueued: boolean
  /** Like `refetchQueued`, but the queued GET is a silent BACKGROUND refresh (no `loading`). */
  bgRefetchQueued: boolean
  /**
   * A swamped-mode request made while another request was in flight. First wins (a second click
   * while one is pending is ignored; the control is unavailable then); run from
   * `settle` so an OFF always lands rather than silently no-opping (CR-001).
   */
  queuedSwamped: QueuedSwamped | null
}

interface QueuedSwamped {
  readonly enabled: boolean
  readonly ctx: { readonly actingHumanId: string }
  readonly onConfirmed: (applied: boolean | null) => void
}

function defaultInternal(): EngineSettingsInternal {
  return {
    nextSeq: 0,
    appliedSeq: 0,
    requestInFlight: false,
    refetchQueued: false,
    bgRefetchQueued: false,
    queuedSwamped: null,
  }
}

/** `exerciseId -> state`. Absent = the default (loading/empty in live; mock reads MOCK_STATE). */
const stateByExercise = new Map<string, EngineSettingsState>()

/** `exerciseId -> internal bookkeeping` (see {@link EngineSettingsInternal}). */
const internalByExercise = new Map<string, EngineSettingsInternal>()

/** Active change listeners; notified on every mutation. */
const listeners = new Set<() => void>()

/** Which exercise ids have completed at least one live GET attempt since mount/invalidate. */
const liveFetchStarted = new Set<string>()

function notify(): void {
  for (const listener of listeners) listener()
}

/**
 * The current state for `exerciseId`. A prior mutation (mock or live) is
 * always read back from the map first — the `USE_MOCK_DATA` fork only
 * decides what an EXERCISE THAT HASN'T MUTATED ANYTHING YET starts from,
 * never a permanent override that would hide a stored update.
 */
function getSnapshot(exerciseId: string): EngineSettingsState {
  const existing = stateByExercise.get(exerciseId)
  if (existing) return existing
  return USE_MOCK_DATA ? MOCK_STATE : DEFAULT_STATE
}

function getInternal(exerciseId: string): EngineSettingsInternal {
  let internal = internalByExercise.get(exerciseId)
  if (!internal) {
    internal = defaultInternal()
    internalByExercise.set(exerciseId, internal)
  }
  return internal
}

function setFor(exerciseId: string, next: EngineSettingsState): void {
  stateByExercise.set(exerciseId, next)
  notify()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Clears every exercise's state, internal bookkeeping, and listeners. Test-only. */
function resetForTests(): void {
  stateByExercise.clear()
  internalByExercise.clear()
  liveFetchStarted.clear()
  listeners.clear()
}

/**
 * Injects a settings snapshot directly for `exerciseId`, bypassing both the
 * mock default and any live fetch — test-only, for exercising a server state
 * (e.g. a safety clamp, or a post-403 read-only panel) that would otherwise
 * require a real backend round trip to construct. Resets the internal
 * sequencing to a fresh baseline so a subsequently-tested request behaves
 * exactly as if this snapshot were the most recent applied response.
 *
 * MARKS `liveFetchStarted` too (Copilot review finding) — without this, a
 * test that calls `setForTests` and then mounts `useEngineSettings()` under
 * `USE_MOCK_DATA=false` would still trigger `ensureLiveFetchStarted`'s
 * mount-effect GET, since nothing had recorded this exercise as already
 * fetched. That is exactly the "bypasses any live fetch" this seam documents
 * — a seam that silently permits a real request behind a caller's back is
 * how a test ends up passing (or failing) for the wrong reason, not because
 * of what it actually asserts.
 */
function setForTests(
  exerciseId: string,
  settings: EngineSettingsDto,
  options: { readonly forbidden?: boolean } = {},
): void {
  setFor(exerciseId, {
    settings,
    loading: false,
    error: null,
    forbidden: options.forbidden ?? false,
    pendingAutonomyDefault: false,
    pendingTierPolicy: false,
    pendingProviderLever: false,
    pendingAmbientPolicy: false,
    ambientError: null,
    pendingSwampedMode: false,
    swampedError: null,
    swampedErrorKind: null,
    lastAppliedAt: null,
    refreshFailures: 0,
  })
  internalByExercise.set(exerciseId, defaultInternal())
  liveFetchStarted.add(exerciseId)
}

/**
 * The module-singleton engine-settings store. Exposed for test-only reset —
 * `setForTests` is a TEST-ONLY fabrication seam and is deliberately NOT
 * re-exported through the feature's public barrel (`engine/index.ts`); import
 * this module directly in tests (mirrors `engineControlStore`, which exposes
 * only `resetForTests`).
 */
export const engineSettingsStore = { getSnapshot, subscribe, resetForTests, setForTests }

// ---------------------------------------------------------------------------
// The serialization primitives (see module header — "one counter, no
// per-field tracker", enforced by never allowing a second request to start)
// ---------------------------------------------------------------------------

/**
 * When each settings answer was asked for, as the kill switch's revision at that moment (#1103).
 * Sequence numbers order this store's own requests only; the kill switch posts outside it.
 */
const readAt = new WeakMap<EngineSettingsDto, number>()

/** The kill switch's revision when `settings` was requested, or `undefined` if not recorded. */
export function settingsReadAt(settings: EngineSettingsDto | null): number | undefined {
  return settings === null ? undefined : readAt.get(settings)
}

/** Keeps the read time on a snapshot this store changed itself: the rest is still that old. */
function withStampOf(source: EngineSettingsDto, changed: EngineSettingsDto): EngineSettingsDto {
  const revision = readAt.get(source)
  if (revision !== undefined) readAt.set(changed, revision)
  return changed
}

/** Runs one settings request and records when it was asked for. */
function stamped(
  exerciseId: string,
  request: () => Promise<EngineSettingsDto>,
): Promise<EngineSettingsDto> {
  const revision = engineControlStore.modeRevision(exerciseId)
  return request().then(settings => {
    if (settings) readAt.set(settings, revision)
    return settings
  })
}

/**
 * Issues the next sequence number and marks a request as outstanding. Returns
 * the bookkeeping object the request was issued AGAINST, not just the sequence
 * — every landing handler carries it back so it can tell whether it still
 * belongs to the live generation (see {@link isLiveGeneration}).
 */
function issue(
  exerciseId: string,
): { readonly internal: EngineSettingsInternal; readonly seq: number } {
  const internal = getInternal(exerciseId)
  internal.requestInFlight = true
  return { internal, seq: ++internal.nextSeq }
}

/**
 * `false` once `internal` is no longer the REGISTERED bookkeeping for
 * `exerciseId` — i.e. `resetForTests`/`setForTests` swapped in a fresh
 * generation while this request was still outstanding.
 *
 * WHY THIS EXISTS. A promise cannot be cancelled, so a request issued before a
 * reset still lands afterwards, and every landing handler used to re-look-up
 * the bookkeeping BY EXERCISE ID — which by then returns the NEW generation's
 * object. A stale response therefore wrote into a state it had nothing to do
 * with. In a test file that is cross-test contamination with no visible cause:
 * the observed case was a test killed by the 10s timeout with its GET still in
 * flight, whose `.finally()` then ran during the NEXT test and cleared that
 * test's `requestInFlight` — silently defeating the serialization guard, so a
 * mutation the guard should have refused went through and the next test failed
 * on an assertion that had nothing to do with what it was testing.
 *
 * A retired generation's response must be completely INERT: it must not apply
 * settings (which would also let a stale seq overwrite newer truth — the exact
 * bug class the sequence counter exists to stop, arriving by a route the
 * counter cannot see, since the fresh generation's `appliedSeq` restarts at 0),
 * must not clear the live generation's in-flight flag, and must not fire its
 * queued refetch.
 *
 * Production never retires a generation (both swap points are the test-only
 * seams on {@link engineSettingsStore}), so this changes no shipped behavior —
 * it makes those seams isolate for real, which is what they already promise.
 */
function isLiveGeneration(exerciseId: string, internal: EngineSettingsInternal): boolean {
  return internalByExercise.get(exerciseId) === internal
}

/**
 * A request has landed. Applies `mySeq` as the newest APPLIED response only
 * if it is strictly newer than whatever is already applied — the ONE guard
 * this hook keeps (module header). Returns whether it was applied.
 */
function tryApply(internal: EngineSettingsInternal, mySeq: number): boolean {
  if (mySeq <= internal.appliedSeq) return false
  internal.appliedSeq = mySeq
  return true
}

/**
 * A request has fully settled (its own `.finally`). Clears the in-flight
 * flag and, if a `refetch()` arrived while this request was outstanding,
 * fires it now — QUEUED, never dropped (generalizes the original CR-101 fix
 * to cover a GET queued behind a MUTATION, not only behind another GET).
 *
 * A no-op for a retired generation (see {@link isLiveGeneration}) — otherwise
 * an abandoned request would un-latch a live one's in-flight flag.
 */
function settle(exerciseId: string, internal: EngineSettingsInternal): void {
  if (!isLiveGeneration(exerciseId, internal)) return
  internal.requestInFlight = false
  // A queued swamped-mode change goes first (it ends with its own settings re-read).
  const queued = internal.queuedSwamped
  if (queued) {
    internal.queuedSwamped = null
    executeSwampedMode(exerciseId, queued.enabled, queued.ctx, queued.onConfirmed)
    return
  }
  if (internal.refetchQueued) {
    internal.refetchQueued = false
    internal.bgRefetchQueued = false
    startLiveFetch(exerciseId)
  } else if (internal.bgRefetchQueued) {
    internal.bgRefetchQueued = false
    startLiveFetch(exerciseId, true)
  }
}

/**
 * Clears a stale swamped-mode message when a settings GET lands: a failed re-read is
 * resolved by ANY applied GET; a refusal only once the server's swamped state has changed.
 */
/** Stamps a successfully APPLIED settings DTO: when it landed, and no outstanding failures. */
function appliedStamp(): Pick<EngineSettingsState, 'lastAppliedAt' | 'refreshFailures'> {
  return { lastAppliedAt: Date.now(), refreshFailures: 0 }
}

function reconcileSwampedError(
  current: EngineSettingsState,
  next: EngineSettingsDto,
): Pick<EngineSettingsState, 'swampedError' | 'swampedErrorKind'> {
  const changed = current.settings?.autonomy.swampedMode !== next.autonomy.swampedMode
  if (current.swampedErrorKind === 'reread' || (current.swampedErrorKind === 'refusal' && changed)) {
    return { swampedError: null, swampedErrorKind: null }
  }
  return { swampedError: current.swampedError, swampedErrorKind: current.swampedErrorKind }
}

// ---------------------------------------------------------------------------
// The GET
// ---------------------------------------------------------------------------

/**
 * Performs the live GET. If a request is already in flight for this exercise
 * (a mutation OR another GET), this one QUEUES (never silently dropped) and
 * re-runs once the in-flight one settles.
 */
function startLiveFetch(exerciseId: string, background = false): void {
  const internal = getInternal(exerciseId)
  if (internal.requestInFlight) {
    if (background) internal.bgRefetchQueued = true
    else internal.refetchQueued = true
    return
  }
  liveFetchStarted.add(exerciseId)
  const { internal: mine, seq: mySeq } = issue(exerciseId)

  // A BACKGROUND refresh (the console's poll) never sets `loading`: no control disables, no
  // panel "Loading…" flash, no focus loss. It keeps the one in-flight slot and the queueing.
  if (!background) setFor(exerciseId, { ...getSnapshot(exerciseId), loading: true })

  stamped(exerciseId, fetchSettings)
    .then(settings => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const current = getSnapshot(exerciseId)
      if (tryApply(mine, mySeq)) {
        setFor(exerciseId, {
          ...current,
          ...reconcileSwampedError(current, settings),
          ...appliedStamp(),
          settings,
          loading: false,
          error: null,
        })
      } else {
        // A strictly newer response has already been applied — this GET's
        // result is discarded, never overwriting that newer truth.
        setFor(exerciseId, { ...current, loading: false })
      }
    })
    .catch((error: unknown) => {
      if (!isLiveGeneration(exerciseId, mine)) return
      // A failed background refresh shows no error here (the previous snapshot stays, the next
      // tick retries) but is COUNTED so a stale console can be flagged (see `useSwampedMode`).
      if (background) {
        const cur = getSnapshot(exerciseId)
        setFor(exerciseId, { ...cur, refreshFailures: cur.refreshFailures + 1 })
        return
      }
      // WR-004: clear the "started" flag so a later mount/invalidate can
      // retry — a transient blip must not be a PERMANENT load-error state.
      liveFetchStarted.delete(exerciseId)
      const described = describeSettingsError(error)
      const current = getSnapshot(exerciseId)
      setFor(exerciseId, {
        ...current,
        loading: false,
        refreshFailures: current.refreshFailures + 1,
        error: described.message,
        // Sticky either way; a GET 403 (unexpected per story 05 AC6, but
        // handled) also only ever turns this ON, never off.
        forbidden: described.status === 403 ? true : current.forbidden,
      })
    })
    .finally(() => settle(exerciseId, mine))
}

/**
 * Kicks off the ONE-TIME live `GET /api/engine/settings` for `exerciseId` on
 * first mount — idempotent across every hook instance mounted for the same
 * exercise (a second mounted consumer does not refire it). Subsequent
 * freshness is `refetch()`'s job, not this function's.
 */
function ensureLiveFetchStarted(exerciseId: string): void {
  if (liveFetchStarted.has(exerciseId)) return
  startLiveFetch(exerciseId)
}

/**
 * Forces a fresh `GET /api/engine/settings` for `exerciseId`, regardless of
 * whether one already completed — the kill switch mutates the SAME
 * server-side autonomy state this snapshot describes, entirely outside this
 * hook, so a fetch-once cache can silently go stale the moment it's tripped
 * (or the moment the server degrades on its own). Also the WR-004 retry path
 * for a failed initial GET. NEVER silently dropped, even if a request is
 * already in flight (queued instead — see {@link startLiveFetch}). A no-op
 * under mock — there is nothing to refetch.
 */
function invalidate(exerciseId: string): void {
  if (USE_MOCK_DATA) return
  startLiveFetch(exerciseId)
}

/**
 * A silent BACKGROUND settings refresh (the console poll / tab-visible catch-up). Same
 * serialization and queueing as `invalidate`, but never sets `loading` or surfaces errors.
 * A no-op under mock.
 */
function refreshInBackground(exerciseId: string): void {
  if (USE_MOCK_DATA) return
  startLiveFetch(exerciseId, true)
}

// ---------------------------------------------------------------------------
// The two mutations — deliberately NOT unified behind a shared "field"
// abstraction (see module header: no per-field bookkeeping). Each is a
// small, direct, mostly-independent function.
// ---------------------------------------------------------------------------

/** Mirrors story 05 AC2: an unclamped base flip moves `effectiveLevel` with it (mock only). */
function mockApplyAutonomyDefault(
  previous: EngineSettingsDto,
  level: AutonomyDefaultLevel,
): EngineSettingsDto {
  const clamped = previous.autonomy.safetyClampActive || previous.autonomy.generationStopped
  return {
    ...previous,
    autonomy: {
      ...previous.autonomy,
      exerciseDefaultLevel: level,
      effectiveLevel: clamped ? previous.autonomy.effectiveLevel : level,
    },
  }
}

/**
 * Mirrors story 07's server-side idempotency (`EngineProviderCutServiceTests.
 * Cut_WhenTheConfiguredProviderIsAlreadyFake_IsAnHonestNoOp_WithNoTelemetry`):
 * cutting is a genuine no-op — returns the SAME object, not a copy — when the
 * configured provider is already `Fake` or a cut is already active. Otherwise
 * flips `providerCutToFake` on and `effectiveProvider` to `Fake`, leaving
 * `provider` untouched (the startup-configured provider's meaning never
 * changes — same discipline as the live `EngineSettingsDto.From` projection).
 */
function mockApplyCutToFake(previous: EngineSettingsDto): EngineSettingsDto {
  if (previous.alreadyFake || previous.providerCutToFake) return previous
  return { ...previous, providerCutToFake: true, effectiveProvider: 'Fake' }
}

/**
 * Mirrors story 07's server-side idempotency
 * (`EngineProviderCutServiceTests.Restore_WithNoCutActive_IsAnIdempotentNoOp_WithNoTelemetry`):
 * restoring when no cut is active is a genuine no-op. Otherwise returns
 * generation to the startup-configured `provider` — never a third provider
 * (§8.2's "human-only raise, capped at the pre-existing baseline").
 */
function mockApplyRestoreProvider(previous: EngineSettingsDto): EngineSettingsDto {
  if (!previous.providerCutToFake) return previous
  return { ...previous, providerCutToFake: false, effectiveProvider: previous.provider }
}

function runSetAutonomyDefault(
  exerciseId: string,
  level: AutonomyDefaultLevel,
  ctx: { readonly actingHumanId: string; readonly timeZone: string },
): void {
  const current = getSnapshot(exerciseId)
  if (!current.settings) return // not loaded yet
  if (current.settings.autonomy.exerciseDefaultLevel === level) return // no-op, already this value

  if (USE_MOCK_DATA) {
    // No server to await — there is nothing to race, so the mock applies
    // instantly and directly (no pending flag ever observably flips true).
    setFor(exerciseId, { ...current, settings: mockApplyAutonomyDefault(current.settings, level) })
    return
  }

  const internal = getInternal(exerciseId)
  // Defensive — the UI already disables this control whenever anything is
  // in flight (the serialization invariant), so this should be unreachable
  // through normal use.
  if (internal.requestInFlight) return

  const { internal: mine, seq: mySeq } = issue(exerciseId)
  setFor(exerciseId, { ...current, pendingAutonomyDefault: true, error: null })

  stamped(exerciseId, () => postAutonomyDefault(level, ctx))
    .then(settings => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const latest = getSnapshot(exerciseId)
      if (tryApply(mine, mySeq)) {
        setFor(exerciseId, {
          ...latest,
          ...appliedStamp(),
          settings,
          pendingAutonomyDefault: false,
          error: null,
        })
      } else {
        setFor(exerciseId, { ...latest, pendingAutonomyDefault: false })
      }
    })
    .catch((error: unknown) => {
      if (!isLiveGeneration(exerciseId, mine)) return
      // No revert — nothing was ever asserted. Re-enable the control and
      // surface the failure; `settings` is untouched.
      const described = describeSettingsError(error)
      const latest = getSnapshot(exerciseId)
      setFor(exerciseId, {
        ...latest,
        pendingAutonomyDefault: false,
        error: described.message,
        forbidden: described.status === 403 ? true : latest.forbidden,
      })
    })
    .finally(() => settle(exerciseId, mine))
}

function runSetTierPolicyMode(
  exerciseId: string,
  mode: TierPolicyMode,
  ctx: { readonly actingHumanId: string; readonly timeZone: string },
): void {
  const current = getSnapshot(exerciseId)
  if (!current.settings) return
  if (current.settings.tierPolicyMode === mode) return

  if (USE_MOCK_DATA) {
    setFor(exerciseId, { ...current, settings: { ...current.settings, tierPolicyMode: mode } })
    return
  }

  const internal = getInternal(exerciseId)
  if (internal.requestInFlight) return

  const { internal: mine, seq: mySeq } = issue(exerciseId)
  setFor(exerciseId, { ...current, pendingTierPolicy: true, error: null })

  stamped(exerciseId, () => postTierPolicyMode(mode, ctx))
    .then(settings => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const latest = getSnapshot(exerciseId)
      if (tryApply(mine, mySeq)) {
        setFor(exerciseId, {
          ...latest,
          ...appliedStamp(),
          settings,
          pendingTierPolicy: false,
          error: null,
        })
      } else {
        setFor(exerciseId, { ...latest, pendingTierPolicy: false })
      }
    })
    .catch((error: unknown) => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const described = describeSettingsError(error)
      const latest = getSnapshot(exerciseId)
      setFor(exerciseId, {
        ...latest,
        pendingTierPolicy: false,
        error: described.message,
        forbidden: described.status === 403 ? true : latest.forbidden,
      })
    })
    .finally(() => settle(exerciseId, mine))
}

/**
 * Cuts this exercise's generation to `Fake` (story 07, ADP-042). Same await-
 * then-apply / serialization contract as {@link runSetAutonomyDefault} — no
 * speculative value, `pendingProviderLever` flips while the POST is
 * outstanding, the full authoritative response is applied verbatim on
 * success, and there is no revert on rejection. Under mock, applies the
 * SAME idempotent no-op logic the live backend applies server-side
 * ({@link mockApplyCutToFake}) — instantly, no network call.
 */
function runCutGenerationToFake(
  exerciseId: string,
  ctx: { readonly actingHumanId: string; readonly timeZone: string },
): void {
  const current = getSnapshot(exerciseId)
  if (!current.settings) return // not loaded yet

  if (USE_MOCK_DATA) {
    setFor(exerciseId, { ...current, settings: mockApplyCutToFake(current.settings) })
    return
  }

  const internal = getInternal(exerciseId)
  // Defensive — the UI already disables the lever whenever anything is in
  // flight (the shared serialization invariant), so this should be
  // unreachable through normal use.
  if (internal.requestInFlight) return

  const { internal: mine, seq: mySeq } = issue(exerciseId)
  setFor(exerciseId, { ...current, pendingProviderLever: true, error: null })

  stamped(exerciseId, () => postCutGenerationToFake(ctx))
    .then(settings => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const latest = getSnapshot(exerciseId)
      if (tryApply(mine, mySeq)) {
        setFor(exerciseId, {
          ...latest,
          ...appliedStamp(),
          settings,
          pendingProviderLever: false,
          error: null,
        })
      } else {
        setFor(exerciseId, { ...latest, pendingProviderLever: false })
      }
    })
    .catch((error: unknown) => {
      if (!isLiveGeneration(exerciseId, mine)) return
      // No revert — nothing was ever asserted. Re-enable the control and
      // surface the failure; `settings` is untouched.
      const described = describeSettingsError(error)
      const latest = getSnapshot(exerciseId)
      setFor(exerciseId, {
        ...latest,
        pendingProviderLever: false,
        error: described.message,
        forbidden: described.status === 403 ? true : latest.forbidden,
      })
    })
    .finally(() => settle(exerciseId, mine))
}

/**
 * Restores this exercise's generation to the startup-configured provider
 * (story 07, ADP-042 §8.2). Same await-then-apply / serialization contract as
 * {@link runCutGenerationToFake}. Under mock, applies
 * {@link mockApplyRestoreProvider}'s idempotent no-op logic instantly.
 */
function runRestoreGenerationProvider(
  exerciseId: string,
  ctx: { readonly actingHumanId: string; readonly timeZone: string },
): void {
  const current = getSnapshot(exerciseId)
  if (!current.settings) return

  if (USE_MOCK_DATA) {
    setFor(exerciseId, { ...current, settings: mockApplyRestoreProvider(current.settings) })
    return
  }

  const internal = getInternal(exerciseId)
  if (internal.requestInFlight) return

  const { internal: mine, seq: mySeq } = issue(exerciseId)
  setFor(exerciseId, { ...current, pendingProviderLever: true, error: null })

  stamped(exerciseId, () => postRestoreGenerationProvider(ctx))
    .then(settings => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const latest = getSnapshot(exerciseId)
      if (tryApply(mine, mySeq)) {
        setFor(exerciseId, {
          ...latest,
          ...appliedStamp(),
          settings,
          pendingProviderLever: false,
          error: null,
        })
      } else {
        setFor(exerciseId, { ...latest, pendingProviderLever: false })
      }
    })
    .catch((error: unknown) => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const described = describeSettingsError(error)
      const latest = getSnapshot(exerciseId)
      setFor(exerciseId, {
        ...latest,
        pendingProviderLever: false,
        error: described.message,
        forbidden: described.status === 403 ? true : latest.forbidden,
      })
    })
    .finally(() => settle(exerciseId, mine))
}

/**
 * Saves the ambient-chatter policy (#168, AC2). Same await-then-apply /
 * serialization contract as the other mutations; failures land in
 * `ambientError` (not `error`) and leave `settings` — and so the previous mode
 * — untouched. Mock mode applies instantly, except `autonomous`, which is
 * rejected unless the mock policy says it is authorized (mirrors the dark
 * default, AC0).
 */
function runSetAmbientPolicy(
  exerciseId: string,
  draft: AmbientPolicyDraft,
  ctx: { readonly actingHumanId: string; readonly timeZone: string },
): void {
  const current = getSnapshot(exerciseId)
  if (!current.settings) return

  if (USE_MOCK_DATA) {
    const previous = current.settings.ambientPolicy ?? DEFAULT_AMBIENT_POLICY
    if (draft.mode === 'autonomous' && previous.autonomousAuthorized !== true) {
      setFor(exerciseId, { ...current, ambientError: AMBIENT_AUTONOMOUS_NOT_AUTHORIZED_MESSAGE })
      return
    }
    setFor(exerciseId, {
      ...current,
      ambientError: null,
      settings: { ...current.settings, ambientPolicy: { ...previous, ...draft } },
    })
    return
  }

  const internal = getInternal(exerciseId)
  if (internal.requestInFlight) return

  const { internal: mine, seq: mySeq } = issue(exerciseId)
  setFor(exerciseId, { ...current, pendingAmbientPolicy: true, ambientError: null })

  stamped(exerciseId, () => postAmbientPolicy(draft, ctx))
    .then(settings => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const latest = getSnapshot(exerciseId)
      if (tryApply(mine, mySeq)) {
        setFor(exerciseId, {
          ...latest,
          ...appliedStamp(),
          settings,
          pendingAmbientPolicy: false,
          ambientError: null,
        })
      } else {
        setFor(exerciseId, { ...latest, pendingAmbientPolicy: false })
      }
    })
    .catch((error: unknown) => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const described = describeAmbientPolicyError(error, draft.mode)
      const latest = getSnapshot(exerciseId)
      setFor(exerciseId, {
        ...latest,
        pendingAmbientPolicy: false,
        ambientError: described.message,
        // An ambient 403 is the lead gate refusing a raise, not "not a controller": it must
        // not flip the whole panel read-only (story 17).
      })
    })
    .finally(() => settle(exerciseId, mine))
}

/**
 * Turns swamped mode on/off. Await-then-apply, serialized: POST, then (inside the
 * same in-flight slot) GET settings and apply it. `onConfirmed(applied)` runs once after
 * the server confirms (POST 200; `applied` is the 200 body's `swampedMode`, or `null` if
 * unreadable), before the re-read — never on a refusal. If ANOTHER request is in flight the
 * change is QUEUED (first wins; a click while one is pending is ignored) and run from
 * `settle`, never silently dropped (CR-001).
 */
function runSetSwampedMode(
  exerciseId: string,
  enabled: boolean,
  ctx: { readonly actingHumanId: string },
  onConfirmed: (applied: boolean | null) => void,
): void {
  const current = getSnapshot(exerciseId)
  if (!current.settings) return // not loaded yet
  if (current.pendingSwampedMode) return

  if (USE_MOCK_DATA) {
    if (current.settings.autonomy.swampedMode === enabled) return
    setFor(exerciseId, {
      ...current,
      swampedError: null,
      swampedErrorKind: null,
      settings: {
        ...current.settings,
        autonomy: { ...current.settings.autonomy, swampedMode: enabled },
      },
    })
    onConfirmed(enabled)
    return
  }

  const internal = getInternal(exerciseId)
  if (internal.requestInFlight) {
    internal.queuedSwamped = { enabled, ctx, onConfirmed }
    setFor(exerciseId, {
      ...current,
      pendingSwampedMode: true,
      swampedError: null,
      swampedErrorKind: null,
    })
    return
  }
  executeSwampedMode(exerciseId, enabled, ctx, onConfirmed)
}

function executeSwampedMode(
  exerciseId: string,
  enabled: boolean,
  ctx: { readonly actingHumanId: string },
  onConfirmed: (applied: boolean | null) => void,
): void {
  const current = getSnapshot(exerciseId)
  const { internal: mine, seq: mySeq } = issue(exerciseId)
  setFor(exerciseId, {
    ...current,
    pendingSwampedMode: true,
    swampedError: null,
    swampedErrorKind: null,
  })

  postSwampedMode(enabled, ctx)
    .then(applied => {
      if (!isLiveGeneration(exerciseId, mine)) return undefined
      onConfirmed(applied)
      // The POST body is not settings-shaped: re-read the server's truth in this same slot.
      return stamped(exerciseId, fetchSettings)
        .then(settings => {
          if (!isLiveGeneration(exerciseId, mine)) return
          const latest = getSnapshot(exerciseId)
          if (tryApply(mine, mySeq)) {
            setFor(exerciseId, {
              ...latest,
              settings,
              pendingSwampedMode: false,
              swampedError: null,
              swampedErrorKind: null,
              error: null,
              ...appliedStamp(),
            })
          } else {
            setFor(exerciseId, { ...latest, pendingSwampedMode: false })
          }
        })
        .catch(() => {
          if (!isLiveGeneration(exerciseId, mine)) return
          // The change was confirmed but the re-read failed: do not guess the new state.
          liveFetchStarted.delete(exerciseId)
          const latest = getSnapshot(exerciseId)
          // The server confirmed `applied`, so show THAT rather than the old state; the
          // "could not re-read" message stays until a GET lands.
          const confirmed =
            applied !== null && latest.settings
              ? withStampOf(latest.settings, {
                ...latest.settings,
                autonomy: { ...latest.settings.autonomy, swampedMode: applied },
              })
              : latest.settings
          setFor(exerciseId, {
            ...latest,
            settings: confirmed,
            refreshFailures: latest.refreshFailures + 1,
            pendingSwampedMode: false,
            swampedError:
              'Swamped mode was changed, but the console could not re-read its state. ' +
              'Refresh to confirm.',
            swampedErrorKind: 'reread',
          })
          // Retry the read in the background rather than waiting for the next poll.
          mine.bgRefetchQueued = true
        })
    })
    .catch((error: unknown) => {
      if (!isLiveGeneration(exerciseId, mine)) return
      const described = describeSwampedModeError(error)
      const latest = getSnapshot(exerciseId)
      setFor(exerciseId, {
        ...latest,
        pendingSwampedMode: false,
        swampedError: described.message,
        swampedErrorKind: 'refusal',
      })
      // A refusal may mean our view is stale (another controller changed it): queue a silent
      // re-read so the display converges on server truth. Runs from `settle`, still serialized.
      mine.bgRefetchQueued = true
    })
    .finally(() => settle(exerciseId, mine))
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

/** The surface `<EngineSettingsPanel>` and `<EngineControlBar>` both bind to. */
export interface UseEngineSettingsResult {
  /** The current settings snapshot. `null` only while the initial live GET is in flight. */
  readonly settings: EngineSettingsDto | null
  /** A GET is in flight (initial load or `refetch()`). Always `false` under mock. */
  readonly loading: boolean
  /** The last relevant failure's display message, or `null`. */
  readonly error: string | null
  /** `true` once a 403 has been seen — render the panel read-only (story 05 AC6/#297). STICKY. */
  readonly forbidden: boolean
  /** The autonomy-default POST is outstanding — disable that control (see module header). */
  readonly pendingAutonomyDefault: boolean
  /** The tier-policy POST is outstanding. */
  readonly pendingTierPolicy: boolean
  /**
   * The generation-provider cut/restore POST (story 07) is outstanding —
   * disable that control. One flag for both directions (see
   * {@link EngineSettingsState.pendingProviderLever}).
   */
  readonly pendingProviderLever: boolean
  /** The ambient-policy POST (#168) is outstanding. */
  readonly pendingAmbientPolicy: boolean
  /** The last ambient-policy save failure's message, or `null`. */
  readonly ambientError: string | null
  /** Wall-clock ms of the last applied settings GET, or `null` (never, or mock). */
  readonly lastAppliedAt: number | null
  /** Consecutive failed settings refreshes since the last applied GET. */
  readonly refreshFailures: number
  /** The swamped-mode POST (+ settings re-read) is outstanding. */
  readonly pendingSwampedMode: boolean
  /** The last swamped-mode refusal/failure message, or `null`. */
  readonly swampedError: string | null
  /**
   * Requests swamped mode on/off. Await-then-apply; `onConfirmed` fires only after the
   * server confirms. A no-op while any request is in flight or settings are unloaded.
   */
  readonly setSwampedMode: (
    enabled: boolean,
    actingHumanId: string,
    onConfirmed: (applied: boolean | null) => void,
  ) => void
  /** Silent background settings refresh (no `loading`); a no-op under mock. See header. */
  readonly refreshInBackground: () => void
  /** Saves the ambient-chatter policy. Same await-then-apply contract as the others. */
  readonly setAmbientPolicy: (draft: AmbientPolicyDraft) => void
  /**
   * Requests the exercise autonomy default. AWAITS the response and applies
   * it verbatim on success; on rejection, re-enables the control and surfaces
   * the error — `settings` is untouched either way until a response lands.
   * A no-op if `settings` isn't loaded yet, `level` already matches the
   * current base default, or a request is already in flight.
   */
  readonly setAutonomyDefault: (level: AutonomyDefaultLevel) => void
  /** Requests the tier-policy mode. Same await-then-apply contract as
   * {@link setAutonomyDefault}. */
  readonly setTierPolicyMode: (mode: TierPolicyMode) => void
  /**
   * Cuts this exercise's generation to `Fake` (story 07, ADP-042). Same
   * await-then-apply contract as {@link setAutonomyDefault}. When the
   * configured provider is already `Fake`, the applied response reports
   * `alreadyFake: true` — an honest no-op, not a false success.
   */
  readonly cutGenerationToFake: () => void
  /**
   * Restores this exercise's generation to the startup-configured provider
   * (story 07, §8.2 — capped at the pre-existing baseline, never a third
   * provider). Same await-then-apply contract as {@link setAutonomyDefault}.
   */
  readonly restoreGenerationProvider: () => void
  /**
   * Forces a fresh `GET /api/engine/settings` — a no-op under mock. Callers
   * refetch whenever a safety-relevant sibling state SETTLES (the kill
   * switch's live POST concluding — never the optimistic flip itself) or
   * right before the operator is about to look (the flyout opening). Queued,
   * never dropped, if a request is already in flight.
   */
  readonly refetch: () => void
}

/**
 * The per-exercise engine settings read/write hook. See the module header for
 * the full mock/live + serialization contract. Must be called under an
 * `<ExerciseContextProvider>` (fail-closed, via `useExerciseContext()`).
 */
export function useEngineSettings(): UseEngineSettingsResult {
  const identity = useControllerIdentity()
  const { exerciseId, timeZone } = useExerciseContext()

  useEffect(() => {
    if (USE_MOCK_DATA) return
    ensureLiveFetchStarted(exerciseId)
  }, [exerciseId])

  const state = useSyncExternalStore(subscribe, () => getSnapshot(exerciseId))

  const setAutonomyDefaultCb = useCallback(
    (level: AutonomyDefaultLevel) => {
      runSetAutonomyDefault(exerciseId, level, { actingHumanId: identity.actingHumanId, timeZone })
    },
    [exerciseId, identity.actingHumanId, timeZone],
  )

  const setTierPolicyModeCb = useCallback(
    (mode: TierPolicyMode) => {
      runSetTierPolicyMode(exerciseId, mode, { actingHumanId: identity.actingHumanId, timeZone })
    },
    [exerciseId, identity.actingHumanId, timeZone],
  )

  const cutGenerationToFakeCb = useCallback(() => {
    runCutGenerationToFake(exerciseId, { actingHumanId: identity.actingHumanId, timeZone })
  }, [exerciseId, identity.actingHumanId, timeZone])

  const restoreGenerationProviderCb = useCallback(() => {
    runRestoreGenerationProvider(exerciseId, { actingHumanId: identity.actingHumanId, timeZone })
  }, [exerciseId, identity.actingHumanId, timeZone])

  const setAmbientPolicyCb = useCallback(
    (draft: AmbientPolicyDraft) => {
      runSetAmbientPolicy(exerciseId, draft, { actingHumanId: identity.actingHumanId, timeZone })
    },
    [exerciseId, identity.actingHumanId, timeZone],
  )

  const setSwampedModeCb = useCallback(
    (enabled: boolean, actingHumanId: string, onConfirmed: (applied: boolean | null) => void) => {
      runSetSwampedMode(exerciseId, enabled, { actingHumanId }, onConfirmed)
    },
    [exerciseId],
  )

  const refreshInBackgroundCb = useCallback(() => {
    refreshInBackground(exerciseId)
  }, [exerciseId])

  const refetchCb = useCallback(() => {
    invalidate(exerciseId)
  }, [exerciseId])

  return {
    settings: state.settings,
    loading: state.loading,
    error: state.error,
    forbidden: state.forbidden,
    pendingAutonomyDefault: state.pendingAutonomyDefault,
    pendingTierPolicy: state.pendingTierPolicy,
    pendingProviderLever: state.pendingProviderLever,
    pendingAmbientPolicy: state.pendingAmbientPolicy,
    ambientError: state.ambientError,
    lastAppliedAt: state.lastAppliedAt,
    refreshFailures: state.refreshFailures,
    pendingSwampedMode: state.pendingSwampedMode,
    swampedError: state.swampedError,
    setSwampedMode: setSwampedModeCb,
    refreshInBackground: refreshInBackgroundCb,
    setAmbientPolicy: setAmbientPolicyCb,
    setAutonomyDefault: setAutonomyDefaultCb,
    setTierPolicyMode: setTierPolicyModeCb,
    cutGenerationToFake: cutGenerationToFakeCb,
    restoreGenerationProvider: restoreGenerationProviderCb,
    refetch: refetchCb,
  }
}
