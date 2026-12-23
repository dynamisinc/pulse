/**
 * features/press/composer/sheet/autosaveText.ts
 * ---------------------------------------------------------------------------
 * The autosave status WORDS and the scenario-time "saved at" rendering, shared by the status
 * line (`AutosaveStatus`) and the composer's live region (press-room story 07; COR-053: the
 * time is scenario time in the exercise zone, never the wall clock).
 */

import { useExerciseContext } from '@/core/exerciseContext'
import { createScenarioTimeFormatter } from '@/features/channels/primitives/dateline/datelineFormats'
import type { AutosaveState } from './useReleaseAutosave'

/** The status words for `state` (also what the live region announces). */
export function autosaveText(state: AutosaveState, savedTime: string): string {
  switch (state) {
    case 'saving': return 'Saving\u2026'
    case 'saved': return savedTime === '' ? 'Saved' : `Saved at ${savedTime}`
    case 'error': return 'Not saved \u2014 retry'
    case 'rejected': return 'Not saved'
    case 'reload': return 'Not saved'
    case 'conflict': return 'Changed elsewhere'
    case 'idle': return 'Saves automatically'
  }
}

export function useSavedTime(savedAt: string | null): string {
  const { timeZone } = useExerciseContext()
  return savedAt === null ? '' : createScenarioTimeFormatter(savedAt, timeZone, () => '').time()
}
