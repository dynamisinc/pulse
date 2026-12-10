/**
 * features/news/article/articleTestSetup.ts
 * ---------------------------------------------------------------------------
 * TEST-ONLY: the shared `vi.mock` target for the exercise context (the exercise zone), and a
 * scenario-clock pin with the WALL clock set years away, so any wall-clock leak is visible.
 */

import { afterEach, beforeEach, vi } from 'vitest'
import { pinScenarioClock, resetExerciseClock } from '@/features/channels/primitives/primitivesTestUtils'

/** Installs the clock pin and fake wall clock around each test of the calling file. */
export function installScenarioClock(): void {
  beforeEach(() => {
    pinScenarioClock('2026-12-02T16:05:00Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2031-01-01T00:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
    resetExerciseClock()
  })
}
