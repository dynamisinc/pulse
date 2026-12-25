/**
 * features/portal/modules/socialStream/useSocialExcerpt.ts
 * ---------------------------------------------------------------------------
 * The "latest from Pulse" excerpt (exercise-portal story 10, #774; PRT-005): the five
 * newest public posts, burst-coalesced. The portal module renders it, and the kiosk
 * board (story 19) reuses `useSocialExcerpt`.
 *
 * DATA. Posts are Social's `useRecentPublicPosts` (the shared Explore baseline: the
 * one `GET /api/feed` read and arrival stream, so nothing second is opened) and authors
 * are the exercise cast (`usePersonas`, the read Social and news embeds use). No
 * portal endpoint and no exercise id (XC-001): both reads are session-scoped. The
 * excerpt state is rebuilt when the session's exercise changes, so a paused list
 * never carries posts across exercises.
 *
 * TAKEDOWN. Social's `useRemovedPostIds` (every `PostRemoved` push) blanks a shown post
 * at once, however long ago it left the source window. `useUnlistedPostIds` does the
 * same for a takedown no push reported (a connection gap; a mount with no hub), and
 * the window heuristic below covers a post that vanishes from the live read. A mount with
 * no stream that cannot re-read (`stale`) blanks every slot and reports `error`.
 *
 * `useSocialExcerptStore` / `useSocialExcerptFeed` are the two halves the module keeps
 * in separate components, so the visible list commits only when it actually changes,
 * not on every source batch.
 *
 * Participant world: no COBRA, no MUI.
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { usePersonas } from '@/features/personas'
import {
  toPostView,
  useRecentPublicPosts,
  useRemovedPostIds,
  useUnlistedPostIds,
  type PostView,
} from '@/features/social'
import { createCoalescer, type Coalescer, type CoalescerSnapshot, type HoldSource } from './coalescer'
import { useSharedPause } from './pauseStore'

export const EXCERPT_SIZE = 5
/** Read deeper than five so arrivals are counted and a removal is told from a push-down. */
const SOURCE_LIMIT = 20

export type ExcerptStatus = 'loading' | 'ready' | 'empty' | 'error'

export function excerptStatus<T>(snapshot: CoalescerSnapshot<T>): ExcerptStatus {
  // Paused with every slot blanked stays up, so Resume is still there.
  if (snapshot.slots.some(item => item !== null)) return 'ready'
  if (snapshot.paused && snapshot.slots.length > 0) return 'ready'
  if (!snapshot.settled) return 'loading'
  return snapshot.failed ? 'error' : 'empty'
}

/** A fresh excerpt store per exercise. */
export function useSocialExcerptStore(): Coalescer<PostView> {
  const { exerciseId } = useExerciseContext()
  const store = useMemo(() => {
    void exerciseId // the store's lifetime is the exercise's
    return createCoalescer<PostView>({
      size: EXCERPT_SIZE,
      key: post => post.id,
      time: post => Date.parse(post.scenarioTime),
    })
  }, [exerciseId])
  useEffect(() => () => store.dispose(), [store])
  return store
}

/** Feeds `store` from the live sources. */
export function useSocialExcerptFeed(store: Coalescer<PostView>): void {
  const { posts, loading, failed } = useRecentPublicPosts({ limit: SOURCE_LIMIT })
  const { personas, loading: personasLoading, error } = usePersonas()
  const removed = useRemovedPostIds()
  const sourceRef = useRef(posts)
  useEffect(() => {
    sourceRef.current = posts
  }, [posts])
  // Everything that is, or could next be, on screen.
  const candidateIds = useCallback(() => [...new Set([
    ...sourceRef.current.map(post => post.id),
    ...store.getSnapshot().slots.flatMap(post => (post ? [post.id] : [])),
  ])], [store])
  const { ids: unlisted, stale } = useUnlistedPostIds(candidateIds)

  useEffect(() => {
    const byId = new Map(personas.map(persona => [persona.id, persona]))
    const items: PostView[] = []
    for (const post of posts) {
      const author = byId.get(post.authorPersonaId)
      // An author outside the cast is skipped, as Social's own feed does.
      const gone = removed.has(post.id) || unlisted.has(post.id)
      if (author !== undefined && !gone) items.push(toPostView(post, author))
    }
    const present = new Set(posts.map(post => post.id))
    const times = posts.map(post => Date.parse(post.scenarioTime))
    const oldest = Math.min(...times)
    // Stale: nothing held can be vouched for, so nothing is offered and every slot blanks.
    if (stale) {
      store.push({ items: [], settled: true, failed: true, isGone: () => true })
      return
    }
    store.push({
      items,
      settled: !loading && !personasLoading,
      failed: failed || (error !== undefined && personas.length === 0),
      // Gone = taken down, or missing although the window still reaches further back.
      isGone: post =>
        removed.has(post.id) || unlisted.has(post.id) || (
          !present.has(post.id) &&
          !(failed && posts.length === 0) &&
          (posts.length < SOURCE_LIMIT || oldest < Date.parse(post.scenarioTime))
        ),
    })
  }, [store, posts, loading, failed, personas, personasLoading, error, removed, unlisted, stale])
}

export interface SocialExcerpt {
  /** Newest first, at most five. `null` is a removed post whose slot is kept. */
  readonly slots: readonly (PostView | null)[]
  readonly status: ExcerptStatus
  readonly paused: boolean
  /** Running count for one polite summary; rises at most every 30 s. */
  readonly arrivals: number
  readonly setPaused: (paused: boolean) => void
  /** Hold updates while the pointer or focus is in the list. */
  readonly setHeld: (source: HoldSource, held: boolean) => void
}

/** The coalesced excerpt as one hook (the kiosk board's entry point). */
export function useSocialExcerpt(): SocialExcerpt {
  const store = useSocialExcerptStore()
  useSocialExcerptFeed(store)
  const setPaused = useSharedPause(store)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const setHeld = useCallback(
    (source: HoldSource, held: boolean) => store.setHeld(source, held),
    [store],
  )
  return {
    slots: snapshot.slots,
    status: excerptStatus(snapshot),
    paused: snapshot.paused,
    arrivals: snapshot.arrivals,
    setPaused,
    setHeld,
  }
}
