/**
 * features/controller/pressSettings/useFreshExerciseState.ts
 * ---------------------------------------------------------------------------
 * The exercise's lifecycle state AS OF NOW, for the mid-exercise confirm. The scope's `status` is
 * read when the console loads, so another controller's StartEx does not show in it.
 *
 * LIVE: `GET /staff/exercise-lifecycle`. It is a plain read: a failure leaves the console as it is
 * (a failed SCOPE refresh would close it). MOCK: there is no lifecycle server; the mock state is
 * the scope's status, so the scope is re-read.
 *
 * `undefined` means "could not tell" (a failed read, or an answer for another exercise); the
 * caller treats that as mid-exercise.
 */

import { useCallback } from 'react'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import {
  useExerciseContext,
  useExerciseScopeRefresh,
  type ExerciseStatus,
} from '@/core/exerciseContext'
import { fetchLifecycle, sameExercise } from '../lifecycle/lifecycleService'

export function useFreshExerciseState(): () => Promise<ExerciseStatus | undefined> {
  const { exerciseId } = useExerciseContext()
  const refreshScope = useExerciseScopeRefresh()
  return useCallback(async () => {
    try {
      if (USE_MOCK_DATA) return (await refreshScope()).status
      const lifecycle = await fetchLifecycle()
      return sameExercise(lifecycle.exerciseId, exerciseId) ? lifecycle.state : undefined
    } catch {
      return undefined
    }
  }, [exerciseId, refreshScope])
}
