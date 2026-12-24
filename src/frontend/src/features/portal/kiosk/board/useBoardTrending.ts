/**
 * features/portal/kiosk/board/useBoardTrending.ts
 * ---------------------------------------------------------------------------
 * The board's trending tags (story 19, #783; NFR-002): Social's `useTrending`
 * through story 10's burst coalescer (IMPORTED, never copied), so a 120
 * posts/min burst changes the list at most once per 4 s. A tag carried only by
 * taken-down posts is blanked at once, its slot kept. Story 10's module keeps
 * this wiring private to `TrendingModule`, hence the small hook here.
 * World: participant. No UI.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { useRemovedOnlyHashtags, useTrending, type TrendingTopic } from '@/features/social'
import { createCoalescer } from '../../modules/socialStream/coalescer'
import { excerptStatus } from '../../modules/socialStream/useSocialExcerpt'

export const BOARD_TRENDING_SIZE = 4

export function useBoardTrending() {
  const { exerciseId } = useExerciseContext()
  const store = useMemo(() => {
    void exerciseId // the store's lifetime is the exercise's
    return createCoalescer<TrendingTopic>({ size: BOARD_TRENDING_SIZE, key: topic => topic.tag })
  }, [exerciseId])
  useEffect(() => () => store.dispose(), [store])

  const { topics, loading, failed } = useTrending(BOARD_TRENDING_SIZE)
  const shownTags = useCallback(
    () => store.getSnapshot().slots.flatMap(topic => (topic ? [topic.tag] : [])),
    [store],
  )
  const gone = useRemovedOnlyHashtags(shownTags)
  useEffect(() => {
    store.push({
      items: topics.filter(topic => !gone.has(topic.tag)),
      settled: !loading,
      failed,
      isGone: topic => gone.has(topic.tag),
    })
  }, [store, topics, loading, failed, gone])

  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { slots: snapshot.slots, status: excerptStatus(snapshot) }
}
