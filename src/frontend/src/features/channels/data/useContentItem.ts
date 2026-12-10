/**
 * features/channels/data/useContentItem.ts
 * ---------------------------------------------------------------------------
 * `useContentItem(channelId, outletSlug, contentSlug)`: one content item by
 * permalink, merged with the live stream (channels-foundation story 15, #711;
 * FC-4 `GET /api/channels/{channelId}/content/{outletSlug}/{contentSlug}`).
 * Participant world; no UI.
 *
 * STATUS, NOT EXCEPTIONS. The page branches on `status`:
 *   `loading`    first read in flight
 *   `found`      `item` is the published item
 *   `tombstone`  `tombstone` is the retracted item (XC-010): render the
 *                tombstone page, not the article
 *   `not-found`  the ONE 404 (unknown, draft, scheduled, other exercise,
 *                disabled): render `ChannelNotFound`
 *   `error`      anything else (network, malformed body), after the app's
 *                `queryClient` retry defaults
 * A 404 is data (`fetchContentItem`), so it never reaches an error boundary.
 *
 * STREAM (FC-5), scoped to this permalink:
 *   - `ContentRevised`: the frame has no body, so the item is REFETCHED.
 *   - `ContentRetracted`: any in-flight read is cancelled, the cached item is
 *     swapped for its tombstone IN PLACE (no flash of the article), then the
 *     item is revalidated so a stale read can never bring the article back.
 *   - `ContentPublished` for this permalink (a restore, or a draft that just
 *     went live under a cached 404): refetched.
 *   - a reconnect after a gap (`onResync`): refetched.
 */

import { useMemo } from 'react'
import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type {
  ChannelContentDto,
  ChannelContentTombstoneDto,
  ChannelId,
} from '../contract'
import { fetchContentItem, type ContentReadResult } from './contentApi'
import { contentItemKey } from './queryKeys'
import { writeCache } from './cacheWrite'
import { retractContent } from './streamMerge'
import {
  useChannelStream,
  type UseChannelStreamOptions,
} from './useChannelStream'

export type ContentItemStatus = 'loading' | 'found' | 'tombstone' | 'not-found' | 'error'

export interface UseContentItemOptions {
  /** Stream subscription controls (`enabled`, injectable `connection` / `scheduleFrame`). */
  readonly stream?: Pick<UseChannelStreamOptions, 'enabled' | 'connection' | 'scheduleFrame'>
}

export interface UseContentItemResult {
  readonly status: ContentItemStatus
  /** Set when `status` is `found`. */
  readonly item: ChannelContentDto | undefined
  /** Set when `status` is `tombstone`. */
  readonly tombstone: ChannelContentTombstoneDto | undefined
  /** The underlying query, for `refetch` / `isFetching`. */
  readonly query: UseQueryResult<ContentReadResult>
}

function statusOf(query: UseQueryResult<ContentReadResult>): ContentItemStatus {
  const data = query.data
  // A failed background refetch keeps what is on screen: error only when there is nothing to show.
  if (data === undefined) return query.isError ? 'error' : 'loading'
  if (data.status === 'not-found') return 'not-found'
  return data.content.state === 'published' ? 'found' : 'tombstone'
}

export function useContentItem(
  channelId: ChannelId,
  outletSlug: string,
  contentSlug: string,
  options: UseContentItemOptions = {},
): UseContentItemResult {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const queryKey = contentItemKey(exerciseId, channelId, outletSlug, contentSlug)
  const permalink = `/${channelId}/${outletSlug}/${contentSlug}`
  const enabled = outletSlug.length > 0 && contentSlug.length > 0

  const query = useQuery({
    queryKey,
    queryFn: () => fetchContentItem(channelId, outletSlug, contentSlug),
    enabled,
  })

  const refetch = (): void => {
    void queryClient.invalidateQueries({ queryKey })
  }

  useChannelStream({
    channelId,
    outletSlug,
    ...options.stream,
    enabled: enabled && options.stream?.enabled !== false,
    onPublished: item => {
      if (item.permalink === permalink) refetch()
    },
    onRevised: frame => {
      if (frame.permalink === permalink) refetch()
    },
    onRetracted: frame => {
      if (frame.permalink !== permalink) return
      // Cancel an in-flight read first (it would overwrite the tombstone with the stale body),
      // set the tombstone in place, then let the server's truth land.
      void writeCache<ContentReadResult>(
        queryClient,
        queryKey,
        data => {
          if (data.status !== 'found') return data
          const content = retractContent(data.content, frame)
          return content === data.content ? data : { status: 'found', content }
        },
        { refetchAfter: true },
      )
    },
    onResync: refetch,
  })

  const { data, isError, isFetching, error } = query
  // `query` is a fresh tracking wrapper on every render, so it is NOT a dependency: the memo
  // refreshes it whenever any of the state a caller reads through it changes.
  /* eslint-disable react-hooks/exhaustive-deps */
  return useMemo(() => {
    const content = query.data?.status === 'found' ? query.data.content : undefined
    return {
      status: statusOf(query),
      item: content?.state === 'published' ? content : undefined,
      tombstone: content?.state === 'retracted' ? content : undefined,
      query,
    }
  }, [data, isError, isFetching, error])
  /* eslint-enable react-hooks/exhaustive-deps */
}
