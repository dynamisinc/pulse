/**
 * features/social/hooks/usePersonaTimeline.ts
 * ---------------------------------------------------------------------------
 * The profile's "Posts" / "Media" source (persona-management story 04, #56): one persona's own
 * top-level posts in SCENARIO-TIME order, newest first, fetched a page at a time from
 * `GET /api/personas/{id}/posts` (`personaPostsService`) with keyset paging, so backdated history
 * older than the feed window is reachable ("Load older posts"). Participant world: a data hook.
 *
 * REACT QUERY `useInfiniteQuery`. The key carries the EXERCISE id and the persona id, so two
 * exercises (or two profiles) never share a cache entry (COR-001). The next page's cursor is the
 * `(scenarioTime, id)` of the oldest post in the last page; a page shorter than the page size
 * is the end.
 * Pages are converged through the same `assembleFeedView` as the feed (XC-002 narrowing, author
 * resolution, newest-first), de-duplicated by id so a boundary tie never shows a post twice.
 *
 * `loading` is true only while there is nothing to show (first page in flight), so a refetch or a
 * next page never blanks the list (burst legibility, NFR-002). The persona cast comes from the
 * caller (the profile's shared directory), so no second cast read happens here.
 *
 * NO-PROVIDER FALLBACK. The app always mounts the shared `QueryClientProvider` (`App.tsx`), and
 * this hook uses it. A page mounted without one (the profile's many isolated tests) gets a private,
 * per-mount client instead of throwing, so nothing is shared between two mounts and no cache can
 * leak from one exercise or test to the next.
 */

import { QueryClient, QueryClientContext, useInfiniteQuery } from '@tanstack/react-query'
import { useContext, useMemo, useState, useSyncExternalStore } from 'react'
import { useExerciseContext } from '@/core/exerciseContext'
import type { Persona } from '@/features/personas'
import type { Post, PostView } from '@/features/social'
import { assembleFeedView } from '../services/feedService'
import {
  PERSONA_TIMELINE_KEY,
  resolvePersonaPosts,
  TIMELINE_PAGE_SIZE,
} from '../services/personaPostsService'
import { cursorAfter, type PostCursor } from '../services/postPaging'
import { removedPosts } from '../services/removedPosts'
import { useHeldPosts } from './useHeldPosts'

export interface UsePersonaTimelineResult {
  readonly posts: readonly PostView[]
  readonly loading: boolean
  readonly error: unknown
  /** True while an older page can still be asked for. */
  readonly hasMore: boolean
  readonly loadingMore: boolean
  /** The last `loadMore` failed; calling it again retries. */
  readonly loadMoreFailed: boolean
  readonly loadMore: () => void
}

export function usePersonaTimeline(
  personaId: string,
  personas: readonly Persona[],
): UsePersonaTimelineResult {
  const { exerciseId } = useExerciseContext()
  const provided = useContext(QueryClientContext)
  const [fallback] = useState<QueryClient | undefined>(() =>
    provided === undefined
      ? new QueryClient({ defaultOptions: { queries: { retry: false } } })
      : undefined)
  const query = useInfiniteQuery({
    queryKey: [...PERSONA_TIMELINE_KEY, exerciseId, personaId],
    initialPageParam: undefined as PostCursor | undefined,
    queryFn: ({ pageParam }) =>
      resolvePersonaPosts(personaId, {
        ...pageParam,
        take: TIMELINE_PAGE_SIZE,
      }),
    getNextPageParam: (lastPage: Post[]) => cursorAfter(lastPage, TIMELINE_PAGE_SIZE),
  }, provided ?? fallback)

  useHeldPosts(() => (query.data?.pages ?? []).flat())

  // Posts taken down this session leave at once, as they do on the feed (demo-polish C5).
  const removed = useSyncExternalStore(removedPosts.subscribe, removedPosts.getAll)
  const posts = useMemo(() => {
    const seen = new Set<string>()
    const unique = (query.data?.pages ?? []).flat().filter(post => {
      if (seen.has(post.id) || removed.has(post.id)) return false
      seen.add(post.id)
      return true
    })
    return assembleFeedView(unique, personas)
  }, [query.data, personas, removed])

  return {
    posts,
    loading: query.isPending,
    error: query.error ?? undefined,
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMoreFailed: query.isFetchNextPageError,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage()
    },
  }
}
