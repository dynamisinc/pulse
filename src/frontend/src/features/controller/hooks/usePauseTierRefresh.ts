/**
 * Keeps a controller's console on the pause tier the exercise is really in (#1103). STAFF world.
 *
 * The server pushes clock changes, so a freeze and its resume arrive by themselves. "Pause
 * injects", "Pause engine" and their Resume move no clock: without this, another controller's
 * change stayed invisible on every other console. A read-only console has its own refresh
 * (`access/useReadOnlyRefresh`), which also covers the engine settings.
 */

import { useEffect } from 'react'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { useExerciseContext } from '@/core/exerciseContext'
import { refreshPauseTierFromServer } from './usePauseState'

/** How often a console re-reads the pause tier: the same as the other staff headers. */
export const PAUSE_TIER_REFRESH_MS = 15_000

/** Re-reads the pause tier on an interval while the tab is visible, and when it becomes visible. */
export function usePauseTierRefresh(enabled: boolean): void {
  const { exerciseId } = useExerciseContext()

  useEffect(() => {
    if (!enabled || USE_MOCK_DATA) return undefined
    const refresh = (): void => {
      if (document.visibilityState === 'visible') void refreshPauseTierFromServer(exerciseId)
    }
    const timer = window.setInterval(refresh, PAUSE_TIER_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, exerciseId])
}
