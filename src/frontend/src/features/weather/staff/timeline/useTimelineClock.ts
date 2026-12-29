/**
 * features/weather/staff/timeline/useTimelineClock.ts
 * ---------------------------------------------------------------------------
 * Scenario "now" and "is the clock frozen" for the timeline's divider (weather story 12, COR-053).
 * STAFF world, no UI. Read-only: it never issues a pause or resume (so not `usePauseState`).
 *
 * "Now" is the server-synced exercise clock. Where that clock only mirrors the wall clock (not
 * synced yet, or mock mode) the response's own `nowScenarioTime` is used instead, so wall time is
 * never shown as scenario time. A null `nowScenarioTime` means the clock has not started: no "now".
 * Re-renders on a clock change (jump, freeze, swap) and on a slow tick while it runs.
 */

import { useEffect, useState } from 'react'
import {
  getExerciseClock,
  isServerClockInstalled,
  isWallMirroringExerciseClock,
  scenarioNow,
  serverExerciseClock,
} from '@/core/clock'
import { onExerciseClockSwapped } from '@/core/clock/exerciseClock'
import { pausableExerciseClock } from '@/features/controller/services/pausableExerciseClock'

export const TIMELINE_CLOCK_TICK_MS = 5000

/**
 * Known gap (accepted): until the server clock's first sync it still mirrors wall time, so
 * `isFrozen` reads false even if the server's clock is frozen; the timeline response carries no
 * frozen bit to fall back on. The window is a few seconds after load, and the Now divider stays
 * right meanwhile because it uses the response's `nowScenarioTime`.
 */
function isClockFrozen(): boolean {
  if (isServerClockInstalled()) return serverExerciseClock.isFrozen
  return getExerciseClock() === pausableExerciseClock && pausableExerciseClock.isFrozen
}

export interface TimelineClock {
  readonly now: Date | null
  readonly frozen: boolean
}

/** `onChange` runs on every clock change (not on ticks), so the list can re-read. */
export function useTimelineClock(
  responseNow: string | null | undefined,
  onChange: () => void,
): TimelineClock {
  const [, setVersion] = useState(0)

  useEffect(() => {
    const rerender = (): void => setVersion(version => version + 1)
    const changed = (): void => {
      rerender()
      onChange()
    }
    let unsubscribe: (() => void) | undefined
    const attach = (): void => {
      unsubscribe?.()
      unsubscribe = getExerciseClock().subscribe?.(changed)
    }
    attach()
    const unsubscribeSwap = onExerciseClockSwapped(() => {
      attach()
      changed()
    })
    const tick = setInterval(rerender, TIMELINE_CLOCK_TICK_MS)
    return () => {
      clearInterval(tick)
      unsubscribeSwap()
      unsubscribe?.()
    }
  }, [onChange])

  if (!responseNow) return { now: null, frozen: false }
  return {
    now: isWallMirroringExerciseClock() ? new Date(responseNow) : scenarioNow(),
    frozen: isClockFrozen(),
  }
}
