/**
 * features/social/hooks/useRemovedOnlyHashtags.ts
 * ---------------------------------------------------------------------------
 * The hashtags that have gone because of a TAKEDOWN (exercise-portal story 10): carried
 * by a removed post and by no post still in the baseline. A channel that freezes a
 * trend list uses it to drop such a tag at once, without mistaking an ordinary change
 * of rank (or a tag ageing out of the ranking window) for a removal.
 *
 * "Removed" is a pushed takedown (`useRemovedPostIds`) or a post a re-read no longer
 * lists (`useUnlistedPostIds`). The shared baseline drops a removed post, so the hook
 * remembers post tags. That memory is bounded: the current baseline, plus posts carrying
 * a tag the caller is showing. Participant world; no UI.
 */

import { useCallback, useEffect, useMemo } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ParticipantPostView } from '../types/post'
import { useExploreBaseline } from '../explore/useExploreFeed'
import { isVisiblePost } from '../explore/visibility'
import { parseHashtags } from '../utils/hashtags'
import { useRemovedPostIds } from './useRemovedPostIds'
import { useUnlistedPostIds } from './useUnlistedPostIds'

function tagsOf(text: string): string[] {
  return parseHashtags(text).flatMap(token => (token.type === 'text' ? [] : [token.tag]))
}

/** Post tags that outlive the baseline, which drops a removed post. */
export function createTagMemory() {
  const byId = new Map<string, readonly string[]>()
  return {
    /** Remembers `posts`; forgets any other post that carries none of the `shown` tags. */
    update(posts: readonly Pick<ParticipantPostView, 'id' | 'text'>[], shown: readonly string[]) {
      const current = new Set<string>()
      for (const post of posts) {
        const tags = tagsOf(post.text)
        if (tags.length === 0) continue
        current.add(post.id)
        byId.set(post.id, tags)
      }
      for (const [id, tags] of byId) {
        if (!current.has(id) && !tags.some(tag => shown.includes(tag))) byId.delete(id)
      }
    },
    ids: () => [...byId.keys()],
    entries: () => [...byId],
  }
}

export interface RemovedOnlyHashtags {
  /** The tags that have gone. */
  readonly tags: ReadonlySet<string>
  /** As `useUnlistedPostIds`: takedowns cannot currently be asked about (no stream). */
  readonly stale: boolean
}

/**
 * Normalized tags (no `#`), as `TrendingTopic.tag`. `getShownTags` names the tags on
 * screen and must be stable.
 */
export function useRemovedOnlyHashtags(
  getShownTags: () => readonly string[],
): RemovedOnlyHashtags {
  const { exerciseId } = useExerciseContext()
  const { posts } = useExploreBaseline()
  const removed = useRemovedPostIds()
  const memory = useMemo(() => {
    void exerciseId // the memory's lifetime is the exercise's
    return createTagMemory()
  }, [exerciseId])
  const getIds = useCallback(() => memory.ids(), [memory])
  const { ids: unlisted, stale } = useUnlistedPostIds(getIds)

  useEffect(() => {
    memory.update(posts, getShownTags())
  }, [memory, posts, getShownTags])

  // `memory` holds what earlier batches carried; the current one is read directly.
  const tags = useMemo(() => {
    const isGone = (id: string) => removed.has(id) || unlisted.has(id)
    const carried = new Set<string>()
    for (const post of posts) {
      if (!isVisiblePost(post) || isGone(post.id)) continue
      tagsOf(post.text).forEach(tag => carried.add(tag))
    }
    const gone = new Set<string>()
    for (const [id, tags] of memory.entries()) {
      if (!isGone(id)) continue
      for (const tag of tags) {
        if (!carried.has(tag)) gone.add(tag)
      }
    }
    return gone
  }, [posts, removed, unlisted, memory])
  return useMemo(() => ({ tags, stale }), [tags, stale])
}
