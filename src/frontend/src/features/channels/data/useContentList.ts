/**
 * features/channels/data/useContentList.ts
 * ---------------------------------------------------------------------------
 * `useContentList({ channelId, outletSlug?, category?, featured?, limit? })`:
 * the published list of a channel, an INFINITE query over the FC-4 cursor
 * (`nextCursor`), merged with the live stream (channels-foundation story 15,
 * #711). Participant world; no UI.
 *
 * - Pages are guarded (`isChannelContentListDto`); the cache key carries the
 *   session's `exerciseId` and the normalized filters. The id is a KEY only,
 *   never a URL or a parameter (XC-001).
 * - STREAM MERGE (FC-5): the hook subscribes CHANNEL-WIDE through
 *   `useChannelStream` (story 09; it owns the one connection) and never filters
 *   the stream by outlet: the server's `?outlet=` returns the outlet AND its
 *   child outlets, which the client cannot tell apart, so a child outlet's item
 *   must still reach its parent's list. Frames are written with `writeCache`
 *   (an in-flight fetch is cancelled first, then revalidated, so a stale page
 *   cannot overwrite a frame):
 *     revise / retract  applied BY ID (a non-member is a no-op);
 *     publish           `publishAction`: inserted when it surely belongs,
 *                       ignored on a category mismatch, and the list is
 *                       INVALIDATED (refetched) when the client cannot know:
 *                       a `featured` list (an ordering, not a filter) or an
 *                       item from another outlet on an outlet-filtered list.
 *   A reconnect after a gap (`onResync`) refetches.
 * - Result: `{ items, status, hasNextPage, isFetchingNextPage, fetchNextPage,
 *   stream, query }`, memoized. `items` is every loaded page flattened and
 *   de-duplicated by id (first occurrence wins; the server's featured cursor is
 *   an offset, so a publish between pages repeats a row). `status` is
 *   `loading | ready | not-found | error`: a 404 (unknown / disabled channel or
 *   outlet) is `not-found` so the page renders `ChannelNotFound`; `error` only
 *   when there is nothing to show.
 * - `options.stream` lets a page turn the subscription off or inject a
 *   connection (tests); it never changes what is fetched.
 */

import { useMemo } from 'react'
import {
  useInfiniteQuery,
  useQueryClient,
  type UseInfiniteQueryResult,
} from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelContentSummaryDto, ChannelId } from '../contract'
import { writeCache } from './cacheWrite'
import { fetchContentPage, type ChannelReadStatus, type ContentListFilters } from './contentApi'
import { contentListKey, normalizeFilters } from './queryKeys'
import {
  applyRevised,
  insertPublished,
  publishAction,
  removeRetracted,
  type ContentListData,
  type ContentListPage,
} from './streamMerge'
import {
  useChannelStream,
  type UseChannelStreamOptions,
  type UseChannelStreamResult,
} from './useChannelStream'

export interface UseContentListParams extends ContentListFilters {
  readonly channelId: ChannelId
}

export interface UseContentListOptions {
  /** Stream subscription controls (`enabled`, injectable `connection` / `scheduleFrame`). */
  readonly stream?: Pick<UseChannelStreamOptions, 'enabled' | 'connection' | 'scheduleFrame'>
}

export interface UseContentListResult {
  /** Every loaded page's rows, flattened, de-duplicated by id, in server order. */
  readonly items: readonly ChannelContentSummaryDto[]
  readonly status: ChannelReadStatus
  readonly hasNextPage: boolean
  readonly isFetchingNextPage: boolean
  readonly fetchNextPage: () => Promise<unknown>
  /** The live stream state for this list's channel (`newItemCount`, `announcement`, ...). */
  readonly stream: UseChannelStreamResult
  /** The underlying infinite query, for `refetch` / `isFetching` / `error`. */
  readonly query: UseInfiniteQueryResult<ContentListData, Error>
}

export function useContentList(
  params: UseContentListParams,
  options: UseContentListOptions = {},
): UseContentListResult {
  const { channelId, ...rawFilters } = params
  const filters = normalizeFilters(rawFilters)
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const queryKey = contentListKey(exerciseId, channelId, filters)

  const query = useInfiniteQuery<
    ContentListPage,
    Error,
    ContentListData,
    typeof queryKey,
    string | null
  >({
    queryKey,
    queryFn: ({ pageParam }) => fetchContentPage(channelId, filters, pageParam),
    initialPageParam: null,
    getNextPageParam: lastPage => lastPage.nextCursor,
  })

  const write = (transform: (data: ContentListData) => ContentListData): void => {
    void writeCache<ContentListData>(queryClient, queryKey, transform)
  }
  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey, exact: true })
  }

  // NOT filtered by outlet: see the module header (child outlets).
  const stream = useChannelStream({
    channelId,
    ...options.stream,
    onPublished: item => {
      const action = publishAction(item, filters)
      if (action === 'insert') write(data => insertPublished(data, item, filters))
      else if (action === 'invalidate') invalidate()
    },
    onRevised: frame => write(data => applyRevised(data, frame)),
    onRetracted: frame => write(data => removeRetracted(data, frame.id)),
    onResync: invalidate,
  })

  const pages = query.data?.pages
  const items = useMemo(() => {
    const seen = new Set<string>()
    const out: ChannelContentSummaryDto[] = []
    for (const page of pages ?? []) {
      for (const row of page.items) {
        if (seen.has(row.id)) continue
        seen.add(row.id)
        out.push(row)
      }
    }
    return out
  }, [pages])

  const status: ChannelReadStatus =
    pages === undefined
      ? (query.isError ? 'error' : 'loading')
      : pages[0]?.notFound === true ? 'not-found' : 'ready'

  const { newItemCount, clearNewItems, announcement, announcementSeq } = stream
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetching, isError, error } = query
  // `query` is a fresh tracking wrapper on every render, so it is NOT a dependency: the memo
  // refreshes it whenever any of the state a caller reads through it changes.
  /* eslint-disable react-hooks/exhaustive-deps */
  return useMemo(
    () => ({
      items,
      status,
      hasNextPage,
      isFetchingNextPage,
      fetchNextPage,
      stream: { newItemCount, clearNewItems, announcement, announcementSeq },
      query,
    }),
    [
      items, status, hasNextPage, isFetchingNextPage, fetchNextPage, isFetching, isError, error,
      newItemCount, clearNewItems, announcement, announcementSeq,
    ],
  )
  /* eslint-enable react-hooks/exhaustive-deps */
}
