/** The words for an exercise's lifecycle state, shared by the badge and by accessible names. */

import { isExerciseStatus, type ExerciseStatus } from '@/core/exerciseContext'

export const EXERCISE_STATUS_LABEL: Record<ExerciseStatus, string> = {
  build: 'Build',
  staged: 'Staged',
  live: 'Live',
  paused: 'Paused',
  completed: 'Completed',
  archived: 'Archived',
  // Legacy aliases, valid through the transition.
  scheduled: 'Staged',
  active: 'Live',
  complete: 'Completed',
}

/** The label for a raw wire value; an unknown one is shown as sent, never guessed. */
export function exerciseStatusLabel(status: string): string {
  return isExerciseStatus(status) ? EXERCISE_STATUS_LABEL[status] : status
}
