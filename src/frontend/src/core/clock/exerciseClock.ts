/**
 * core/clock/exerciseClock.ts
 * ---------------------------------------------------------------------------
 * Wave-0 mock exercise-clock source (feature: exercise-clock, story 04,
 * COR-053; see docs/features/exercise-clock/04-scenario-time-participant-
 * visible.md).
 *
 * Defines the minimal `IExerciseClock` contract this seam depends on — a
 * single `scenarioNow()` accessor — and backs it with a mock implementation
 * so `scenarioTime.ts` can stand alone with no backend and no dependency on
 * story 01 (the native exercise clock).
 *
 * Story 01 later REPLACES the mock clock installed here with the real
 * provider (StartEx anchor, pause/resume, discrete Director time-jumps)
 * behind this same `IExerciseClock` interface. Nothing in `scenarioTime.ts`
 * — or any other consumer of `scenarioNow()` — needs to change when that
 * happens.
 *
 * Wave-0 decoupling: this is one of Pulse's three Wave-0 foundation seams
 * (alongside exercise-isolation/10 and telemetry/01). It must NOT import
 * `core/exerciseContext` or `core/telemetry` (or anything from another
 * seam) — it stands alone. It also has no UI/React dependency: it is a pure
 * data source.
 *
 * Mock behavior: absent a real provider, scenario time tracks wall-clock
 * time 1:1 (`scenarioNow()` returns `new Date()`). There is no StartEx
 * anchor, no time-jump, and no suspension yet — those arrive with stories
 * 01/02/03. Tests and standalone usage may swap in a fixed-instant fake via
 * `setExerciseClock()` / `resetExerciseClock()`.
 */

/**
 * The exercise-clock contract every scenario-time consumer relies on.
 *
 * Story 01 (native clock) replaces the Wave-0 mock behind this interface. Two
 * requirements it MUST satisfy that the mock only stubs:
 *  - **Change-notification** (`subscribe`): a Director time-jump (COR-051) or a
 *    pause/Freeze (COR-052) must propagate to participant surfaces promptly, not
 *    after the next poll. Consumers (`useScenarioTime`) subscribe when it's
 *    present and fall back to polling when it isn't (the mock).
 *  - **Exercise scoping:** the real provider resolves the CURRENT exercise's
 *    clock (per-exercise StartEx anchor + logged jumps, COR-030/050). The Wave-0
 *    mock is a single ambient clock; a staff surface observing multiple
 *    exercises will need a keyed/scoped accessor — design story 01 for that
 *    rather than assuming one ambient clock per runtime.
 */
export interface IExerciseClock {
  /** The current scenario-time instant. */
  scenarioNow(): Date
  /**
   * Optional: subscribe to scenario-time changes (jump/pause/resume/tick).
   * Returns an unsubscribe function. Absent on the Wave-0 mock (consumers then
   * poll); story 01's real provider should implement it.
   */
  subscribe?(listener: () => void): () => void
  /**
   * Optional: `true` when `scenarioNow()` follows the wall clock with no
   * scenario anchor (the Wave-0 mock, the controller's pausable clock).
   * Surfaces that format "now" itself (the participant dateline) render
   * nothing under such a clock, because "now" would be the real date
   * (COR-053; mobile-tablet story 17). Story 01's real provider omits it.
   */
  readonly mirrorsWallClock?: boolean
  /**
   * Optional: `true` only when the clock's SOURCE has said scenario time has not
   * begun (the server's `GET /api/clock` / `ScenarioClockChanged` read
   * `started: false`). `scenarioNow()` is then the wall clock, so a surface that
   * shows "now" as scenario time must say the clock is not started instead (F4).
   * Not set before the first read, or by a clock with no server source.
   */
  readonly notStarted?: boolean
  /**
   * Optional: `true` while the clock HAS a server source but no read has landed
   * yet (just installed, or reset on a session switch). `scenarioNow()` is then
   * the wall clock and whether the clock is running is unknown, so a surface
   * showing "now" as scenario time shows a neutral placeholder. Never set by a
   * clock with no server source (the mock), which keeps rendering its time.
   */
  readonly awaitingServer?: boolean
}

/**
 * What a surface may say about the active clock (F4):
 *  - `started`: `scenarioNow()` is scenario time (a running or frozen server
 *    clock, or a clock with no server source such as the mock);
 *  - `notStarted`: the server said the scenario clock has not started;
 *  - `unknown`: a server clock with no read yet.
 * Under the last two `scenarioNow()` is wall time and must not be shown as
 * scenario time.
 */
export type ScenarioClockStatus = 'started' | 'notStarted' | 'unknown'

/**
 * Default Wave-0 mock: scenario time mirrors wall-clock time until story 01
 * installs the real native/Cadence-linked provider behind this interface.
 */
const mockExerciseClock: IExerciseClock = {
  scenarioNow: () => new Date(),
  mirrorsWallClock: true,
}

let activeClock: IExerciseClock = mockExerciseClock

/**
 * Returns the exercise clock currently backing `scenarioNow()`. Story 01
 * swaps the active clock for the real provider; callers should not cache
 * the returned reference across renders/ticks.
 */
export function getExerciseClock(): IExerciseClock {
  return activeClock
}

/**
 * Test/standalone seam: substitute the active exercise clock (e.g. a
 * fixed-instant fake) so scenario-time formatting can be exercised
 * deterministically. Not for production use — production wiring is story
 * 01's native-clock provider.
 */
export function setExerciseClock(clock: IExerciseClock): void {
  activeClock = clock
  notifyClockSwapped()
}

const swapListeners = new Set<() => void>()

function notifyClockSwapped(): void {
  for (const listener of Array.from(swapListeners)) listener()
}

/**
 * Additive: be told when the ACTIVE clock object is swapped (`setExerciseClock` /
 * `resetExerciseClock`), so a long-lived consumer (the shared relative-time ticker)
 * can re-subscribe to the new clock's own `subscribe`. Returns an unsubscribe.
 * NOTE for exercise-clock story 01: a real provider that changes the clock per
 * exercise should route through `setExerciseClock` so this fires.
 */
export function onExerciseClockSwapped(listener: () => void): () => void {
  swapListeners.add(listener)
  return () => { swapListeners.delete(listener) }
}

/**
 * True while the active clock follows wall time with no scenario anchor
 * (`mirrorsWallClock`): the default Wave-0 mock, or the controller's pausable
 * clock (wall time minus frozen time). False once a real provider is installed.
 *
 * Why it exists (mobile-tablet story 17, COR-053): under the default clock
 * `scenarioNow()` IS wall-clock time. A surface that renders "now" with no
 * scenario anchor — the participant `ChannelNav` dateline — would show the
 * real date ("OCT 16, 2026") beside posts stamped in scenario time
 * ("Sep 4, 2033"). Such surfaces check this and render nothing until a real
 * provider (exercise-clock story 01, #77) is installed. Timestamps that come
 * FROM content (post.scenarioTime, alert.scenarioTime) are unaffected.
 */
export function isWallMirroringExerciseClock(): boolean {
  return activeClock.mirrorsWallClock === true
}

/**
 * The active clock's {@link ScenarioClockStatus}. See `useScenarioClockStatus`
 * for the React form.
 */
export function getScenarioClockStatus(): ScenarioClockStatus {
  if (activeClock.notStarted === true) return 'notStarted'
  if (activeClock.awaitingServer === true) return 'unknown'
  return 'started'
}

/** Restores the default Wave-0 mock (wall-clock-mirroring) exercise clock. */
export function resetExerciseClock(): void {
  activeClock = mockExerciseClock
  notifyClockSwapped()
}
