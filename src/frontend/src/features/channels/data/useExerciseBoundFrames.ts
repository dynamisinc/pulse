/**
 * features/channels/data/useExerciseBoundFrames.ts
 * ---------------------------------------------------------------------------
 * A frame scheduler whose IDENTITY changes with the exercise (Gate 1 LOW-2).
 * `useChannelStream` re-subscribes when `scheduleFrame` changes, and that
 * cleanup drops every queued frame and resets its per-exercise refs, so a frame
 * received under exercise A can never be flushed, after a switch to B, into B's
 * cache keys. The scheduler itself just delegates (default: animation frame).
 * Participant world; no UI.
 */

import { useMemo } from 'react'
import { animationFrameScheduler, type FrameScheduler } from './useChannelStream'

export function useExerciseBoundFrames(
  exerciseId: string,
  injected?: FrameScheduler,
): FrameScheduler {
  return useMemo<FrameScheduler>(() => {
    const base = injected ?? animationFrameScheduler
    void exerciseId // part of the identity on purpose
    return callback => base(callback)
  }, [exerciseId, injected])
}
