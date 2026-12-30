/**
 * features/social/hooks/usePostPages.ts
 * ---------------------------------------------------------------------------
 * Paged posts for one participant view (feeds-discovery/08, #345): the first page, the older
 * pages the reader asked for, and a fresh first page on demand. Participant world: a data hook.
 *
 * FROZEN. Nothing is read again on its own. The feed must not move under the reader (D1-005),
 * so only `loadMore()` and `refresh()` change what is held. (That is why this is not React Query,
 * whose background refetch would rewrite the list.)
 *
 * `fetchPage` IS THE IDENTITY of what is being read, so pass a `useCallback`. When it changes,
 * the previous posts are dropped in the same render and an answer to the old one is ignored.
 *
 * A first page that lands replaces everything (but see `refresh`) and voids an older
 * page still in flight, so pages from two reads are never joined with a hole between them. A
 * failed `loadMore` or `refresh`
 * leaves what is held alone.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Post } from '@/features/social'
import { cursorAfter, type PostCursor, type PostPageRequest } from '../services/postPaging'
import { useHeldPosts } from './useHeldPosts'

export type FetchPostPage = (page: PostPageRequest) => Promise<Post[]>

export interface UsePostPagesResult {
  /** Every page held, newest first, in the server's order. Empty until the first one lands. */
  readonly pages: readonly (readonly Post[])[]
  /** How many of `pages`, from the front, came from first-page reads rather than `loadMore`. */
  readonly newestPages: number
  /** True until the first page has settled. */
  readonly loading: boolean
  /** The first page's failure, or `undefined`. */
  readonly error: unknown
  readonly hasMore: boolean
  readonly loadingMore: boolean
  /** The last `loadMore` failed; calling it again retries. */
  readonly loadMoreFailed: boolean
  readonly loadMore: () => void
  /**
   * Reads a fresh first page and replaces everything held with it. With `keepOlder`, what is held
   * stays below it when the two overlap, since nothing can then be missing between them; the posts
   * they share are in both. Resolves with `undefined` when a newer read or an unmount overtook it.
   * Rejects, changing nothing, when it fails.
   */
  readonly refresh: (keepOlder?: boolean) => Promise<RefreshedPage | undefined>
}

export interface RefreshedPage {
  readonly page: readonly Post[]
  /** What was held is still there, below `page`. */
  readonly keptOlder: boolean
}

interface State {
  readonly source: FetchPostPage | undefined
  readonly pages: readonly (readonly Post[])[]
  readonly newestPages: number
  readonly settled: boolean
  readonly error: unknown
  readonly hasMore: boolean
  readonly more: 'idle' | 'loading' | 'failed'
}

const EMPTY: State = {
  source: undefined,
  pages: [],
  newestPages: 0,
  settled: false,
  error: undefined,
  hasMore: false,
  more: 'idle',
}

/**
 * @param fetchPage Reads one page. Stable per thing being read (see the header).
 * @param pageSize  Posts per page. A shorter page is the last.
 * @param enabled   Read while true; the first page is read again on each return to true.
 */
export function usePostPages(
  fetchPage: FetchPostPage,
  pageSize: number,
  enabled = true,
): UsePostPagesResult {
  const [held, setHeld] = useState<State>(EMPTY)
  const state = held.source === fetchPage ? held : EMPTY
  useHeldPosts(() => state.pages.flat())

  // Bumped whenever answers in flight stop being wanted.
  const generation = useRef(0)
  const heldPages = useRef(state.pages)
  useLayoutEffect(() => { heldPages.current = state.pages }, [state.pages])
  const next = useRef<{ source: FetchPostPage; cursor: PostCursor } | undefined>(undefined)
  const loadingMore = useRef(false)

  const refresh = useCallback(async (keepOlder = false) => {
    const mine = ++generation.current
    loadingMore.current = false
    setHeld(previous => (previous.more === 'loading' ? { ...previous, more: 'idle' } : previous))
    const page = await fetchPage({ take: pageSize })
    if (mine !== generation.current) return undefined
    generation.current += 1
    loadingMore.current = false
    const heldIds = new Set(heldPages.current.flat().map(post => post.id))
    if (keepOlder && page.some(post => heldIds.has(post.id))) {
      setHeld(previous => ({
        ...previous,
        pages: [page, ...previous.pages],
        newestPages: previous.newestPages + 1,
        error: undefined,
        more: 'idle', // an older page asked for during this read is void: it can be asked again
      }))
      return { page, keptOlder: true }
    }
    const cursor = cursorAfter(page, pageSize)
    next.current = cursor && { source: fetchPage, cursor }
    setHeld({
      source: fetchPage,
      pages: [page],
      newestPages: 1,
      settled: true,
      error: undefined,
      hasMore: cursor !== undefined,
      more: 'idle',
    })
    return { page, keptOlder: false }
  }, [fetchPage, pageSize])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    refresh().catch((error: unknown) => {
      if (cancelled) return
      setHeld(previous => ({
        ...(previous.source === fetchPage ? previous : { ...EMPTY, source: fetchPage }),
        settled: true,
        error,
      }))
    })
    return () => {
      cancelled = true
      generation.current += 1
    }
  }, [enabled, fetchPage, refresh])

  const loadMore = useCallback(() => {
    const from = next.current
    if (from === undefined || from.source !== fetchPage || loadingMore.current) return
    loadingMore.current = true
    const mine = generation.current
    setHeld(previous => ({ ...previous, more: 'loading' }))
    fetchPage({ take: pageSize, ...from.cursor }).then(
      page => {
        if (mine !== generation.current) return
        loadingMore.current = false
        const cursor = cursorAfter(page, pageSize)
        next.current = cursor && { source: fetchPage, cursor }
        setHeld(previous => ({
          ...previous,
          pages: [...previous.pages, page],
          hasMore: cursor !== undefined,
          more: 'idle',
        }))
      },
      () => {
        if (mine !== generation.current) return
        loadingMore.current = false
        setHeld(previous => ({ ...previous, more: 'failed' }))
      },
    )
  }, [fetchPage, pageSize])

  return {
    pages: state.pages,
    newestPages: state.newestPages,
    loading: !state.settled,
    error: state.error,
    hasMore: state.hasMore,
    loadingMore: state.more === 'loading',
    loadMoreFailed: state.more === 'failed',
    loadMore,
    refresh,
  }
}
