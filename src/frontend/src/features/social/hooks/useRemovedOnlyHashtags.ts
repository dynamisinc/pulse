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
 * remembers the tags of each post it has seen. Participant world; no UI.
 */

import { useCallback, useMemo } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import { useExploreBaseline } from '../explore/useExploreFeed'
import { isVisiblePost } from '../explore/visibility'
import { parseHashtags } from '../utils/hashtags'
import { useRemovedPostIds } from './useRemovedPostIds'
import { useUnlistedPostIds } from './useUnlistedPostIds'

function tagsOf(text: string): string[] {
  return parseHashtags(text).flatMap(token => (token.type === 'text' ? [] : [token.tag]))
}

/** The tags of every post seen: it outlives the baseline, which drops a removed post. */
function createTagMemory() {
  const byId = new Map<string, readonly string[]>()
  return {
    remember: (id: string, tags: readonly string[]) => {
      byId.set(id, tags)
    },
    ids: () => [...byId.keys()],
    entries: () => [...byId],
  }
}

/** Normalized tags (no `#`), as `TrendingTopic.tag`. */
export function useRemovedOnlyHashtags(): ReadonlySet<string> {
  const { exerciseId } = useExerciseContext()
  const { posts } = useExploreBaseline()
  const removed = useRemovedPostIds()
  const seen = useMemo(() => {
    void exerciseId // the memory's lifetime is the exercise's
    return createTagMemory()
  }, [exerciseId])
  const getIds = useCallback(() => seen.ids(), [seen])
  const unlisted = useUnlistedPostIds(getIds)

  return useMemo(() => {
    const isGone = (id: string) => removed.has(id) || unlisted.has(id)
    const carried = new Set<string>()
    for (const post of posts) {
      const tags = tagsOf(post.text)
      if (tags.length === 0) continue
      seen.remember(post.id, tags)
      if (isVisiblePost(post) && !isGone(post.id)) tags.forEach(tag => carried.add(tag))
    }
    const gone = new Set<string>()
    for (const [id, tags] of seen.entries()) {
      if (!isGone(id)) continue
      for (const tag of tags) {
        if (!carried.has(tag)) gone.add(tag)
      }
    }
    return gone
  }, [posts, removed, unlisted, seen])
}
