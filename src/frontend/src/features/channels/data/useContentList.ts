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
 * - STREAM MERGE (FC-5): the hook subscribes through `useChannelStream` (story
 *   09; it owns the one connection) and applies `ContentPublished` /
 *   `ContentRevised` / `ContentRetracted` straight into the cached pages with
 *   `streamMerge.ts`: no refetch of the page. A reconnect after a gap
 *   (`onResync`) refetches, because pushes may have been missed.
 * - `items` is the flattened list; `stream` is the stream hook's result
 *   (`newItemCount`, `announcement`, ...) for a channel that renders an
 *   "N new stories" pill or a live region.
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
import type { ChannelContentListDto, ChannelContentSummaryDto, ChannelId } from '../contract'
import { fetchContentPage, type ContentListFilters } from './contentApi'
import { contentListKey, normalizeFilters } from './queryKeys'
import {
  applyRevised,
  insertPublished,
  removeRetracted,
  type ContentListData,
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

export type UseContentListResult = UseInfiniteQueryResult<
  ContentListData,
  Error
> & {
  /** Every loaded page's rows, newest first. */
  readonly items: readonly ChannelContentSummaryDto[]
  /** The live stream state for this list's channel / outlet. */
  readonly stream: UseChannelStreamResult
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
    ChannelContentListDto,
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

  const update = (transform: (data: ContentListData) => ContentListData): void => {
    queryClient.setQueryData<ContentListData>(queryKey, data => (data ? transform(data) : data))
  }

  const stream = useChannelStream({
    channelId,
    outletSlug: filters.outletSlug,
    ...options.stream,
    onPublished: item => update(data => insertPublished(data, item, filters)),
    onRevised: frame => update(data => applyRevised(data, frame)),
    onRetracted: frame => update(data => removeRetracted(data, frame.id)),
    onResync: () => {
      void queryClient.invalidateQueries({ queryKey })
    },
  })

  const pages = query.data?.pages
  const items = useMemo(() => pages?.flatMap(page => page.items) ?? [], [pages])

  return { ...query, items, stream }
}
