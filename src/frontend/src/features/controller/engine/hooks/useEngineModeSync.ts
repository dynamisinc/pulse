/**
 * Keeps the kill-switch position this console shows, and that a pause remembers, equal to the
 * server's (#1103). The local store starts from LIVE and otherwise knows only this console's own
 * presses, so after a page reload an engine that somebody had stopped by hand looked live, and
 * the next Pause then Resume started it again. Every engine-settings read now corrects it, and a
 * change of pause tier asks for a fresh read at once.
 */

import { useEffect, useRef } from 'react'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { useExerciseContext } from '@/core/exerciseContext'
import { usePauseState } from '../../hooks/usePauseState'
import { engineControlStore, type EngineMode } from './useEngineControl'
import {
  settingsReadAt,
  type EngineSettingsAutonomy,
  type EngineSettingsDto,
} from './useEngineSettings'

/**
 * The engine mode as the SERVER reports it, built from the settings snapshot: stopped, else any
 * safety clamp (Suggest-only), else live. A clamp with a degraded reason counts too: the server
 * does not say whether somebody had also chosen Suggest-only, and a pause that remembered LIVE
 * would lift their choice on Resume. `null` before the first read: a guess would be worse than
 * silence.
 */
export function serverModeOf(autonomy: EngineSettingsAutonomy | null): EngineMode | null {
  if (!autonomy) return null
  if (autonomy.generationStopped) return 'stop'
  if (autonomy.safetyClampActive) return 'suggest-only'
  return 'live'
}

export function useEngineModeSync(
  settings: EngineSettingsDto | null,
  refreshInBackground: () => void,
): void {
  const { exerciseId } = useExerciseContext()
  const { tier } = usePauseState()

  // Runs once per settings read: each applied read is a new object.
  useEffect(() => {
    if (USE_MOCK_DATA) return // the mock snapshot never follows the mock kill switch
    const mode = serverModeOf(settings?.autonomy ?? null)
    if (mode !== null) {
      engineControlStore.followServerMode(exerciseId, mode, settingsReadAt(settings))
    }
  }, [exerciseId, settings])

  const seenTier = useRef(tier)
  useEffect(() => {
    if (seenTier.current === tier) return
    seenTier.current = tier
    refreshInBackground()
  }, [tier, refreshInBackground])
}
