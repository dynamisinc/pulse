/**
 * features/portal/modules/socialStream/useTrendingExcerpt.ts
 * ---------------------------------------------------------------------------
 * Trending's data wiring (exercise-portal story 10, #774), shared by `TrendingModule` and
 * the kiosk board (story 19): Social's `useTrending` through the burst coalescer.
 *
 * TAKEDOWN. A tag carried only by taken-down posts (`useRemovedOnlyHashtags`) is blanked
 * at once; a change of rank, however far, waits its turn. On a mount with no stream that
 * cannot re-read (`stale`), every tag blanks and the status is `error`: fail closed.
 *
 * `useTrendingStore` / `useTrendingFeed` are the two halves the module keeps in separate
 * components, so the visible list commits only when it changes. Participant world: no UI.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { useRemovedOnlyHashtags, useTrending, type TrendingTopic } from '@/features/social'
import { createCoalescer, type Coalescer } from './coalescer'
import { excerptStatus, type ExcerptStatus } from './useSocialExcerpt'

/** A fresh trending store per exercise. */
export function useTrendingStore(size: number): Coalescer<TrendingTopic> {
  const { exerciseId } = useExerciseContext()
  const store = useMemo(() => {
    void exerciseId // the store's lifetime is the exercise's
    return createCoalescer<TrendingTopic>({ size, key: topic => topic.tag })
  }, [exerciseId, size])
  useEffect(() => () => store.dispose(), [store])
  return store
}

/** Feeds `store` from the live ranking. */
export function useTrendingFeed(store: Coalescer<TrendingTopic>, size: number): void {
  const { topics, loading, failed } = useTrending(size)
  const shownTags = useCallback(
    () => store.getSnapshot().slots.flatMap(topic => (topic ? [topic.tag] : [])),
    [store],
  )
  const { tags: gone, stale } = useRemovedOnlyHashtags(shownTags)
  useEffect(() => {
    if (stale) {
      store.push({ items: [], settled: true, failed: true, isGone: () => true })
      return
    }
    store.push({
      // A re-read can know of a removal the ranking has not heard of: filter it out too.
      items: topics.filter(topic => !gone.has(topic.tag)),
      settled: !loading,
      failed,
      isGone: topic => gone.has(topic.tag),
    })
  }, [store, topics, loading, failed, gone, stale])
}

export interface TrendingExcerpt {
  /** At most `size` topics, in rank order. `null` is a removed tag whose slot is kept. */
  readonly slots: readonly (TrendingTopic | null)[]
  readonly status: ExcerptStatus
}

/** The coalesced ranking as one hook (the kiosk board's entry point). */
export function useTrendingExcerpt(size: number): TrendingExcerpt {
  const store = useTrendingStore(size)
  useTrendingFeed(store, size)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { slots: snapshot.slots, status: excerptStatus(snapshot) }
}
