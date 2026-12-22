/**
 * features/portal/modules/socialStream/pauseStore.ts
 * ---------------------------------------------------------------------------
 * The ONE "updates paused" flag both Pulse modules follow (exercise-portal story 10;
 * WCAG 2.2.2). Trending re-orders by itself too, so each module shows the Pause/Resume
 * button and either alone is enough: the other may be left out, disabled or hidden.
 * A module singleton keyed by exercise id, so it survives leaving the portal page and
 * never carries over to another exercise; sign-out clears it (`runSessionResets`).
 * Participant world: no UI.
 */

import { useLayoutEffect } from 'react'
import { registerSessionReset } from '@/core/auth/sessionReset'
import { useExerciseContext } from '@/core/exerciseContext'

const paused = new Set<string>()
const listeners = new Set<() => void>()

export const pauseStore = {
  isPaused: (exerciseId: string): boolean => paused.has(exerciseId),
  setPaused(exerciseId: string, next: boolean): void {
    if (paused.has(exerciseId) === next) return
    if (next) paused.add(exerciseId)
    else paused.delete(exerciseId)
    for (const listener of [...listeners]) listener()
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  /** Sign-out: forgets every pause. Silent; the modules are unmounting. */
  reset(): void {
    paused.clear()
  },
  resetForTests(): void {
    paused.clear()
    listeners.clear()
  },
}

registerSessionReset(() => pauseStore.reset(), import.meta.hot)

/**
 * Makes `target` follow the shared flag, and returns the setter for it. A layout effect,
 * so the flag is applied before any feed pushes its first content.
 */
export function useSharedPause(target: { readonly setPaused: (paused: boolean) => void }) {
  const { exerciseId } = useExerciseContext()
  useLayoutEffect(() => {
    const follow = () => target.setPaused(pauseStore.isPaused(exerciseId))
    follow()
    return pauseStore.subscribe(follow)
  }, [target, exerciseId])
  return (next: boolean) => pauseStore.setPaused(exerciseId, next)
}
