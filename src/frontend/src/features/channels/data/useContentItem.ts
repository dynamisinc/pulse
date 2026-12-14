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
 *   - `ContentRevised`: the frame has no body, so the item is REFETCHED (through
 *     the per-hook throttle, `cacheWrite.ts`; a running read is never cancelled).
 *   - `ContentRetracted`: reads already in flight are CANCELLED (a stale published body can
 *     never be written to the cache afterwards), then the cached item is swapped for its
 *     tombstone AT ONCE (no flash of the article). The cache is the source of truth, so a
 *     hook mounted later renders the tombstone on its first render. The retraction is also
 *     remembered locally as a second guard; one follow-up revalidation lands after it.
 *   - `ContentPublished` for this permalink (a restore, or a draft that just
 *     went live under a cached 404): refetched, and the local retraction is
 *     forgotten.
 *   - a reconnect after a gap (`onResync`): the local retraction is cleared and
 *     the item refetched (server truth wins).
 *   - frames are bound to the exercise (a frame received before a switch is
 *     dropped) and `refetchOnMount: 'always'`: a re-opened article shows its
 *     cached copy but always revalidates (a retraction missed while closed
 *     must not survive in the cache).
 * Result: `{ status, item, tombstone, isFetching, error, refetch }`, memoized
 * with correct dependencies.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type {
  ChannelContentDto,
  ChannelContentTombstoneDto,
  ChannelId,
  ContentRetractedDto,
} from '../contract'
import {
  applyToCache,
  createRefetchScheduler,
  isFetchingKey,
  reportMergeError,
  type RefetchScheduler,
} from './cacheWrite'
import { fetchContentItem, type ContentReadResult } from './contentApi'
import { contentItemKey } from './queryKeys'
import { retractContent, toTombstone } from './streamMerge'
import { useChannelStream, type UseChannelStreamOptions } from './useChannelStream'
import { useExerciseBoundFrames } from './useExerciseBoundFrames'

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
  readonly isFetching: boolean
  readonly error: Error | null
  readonly refetch: () => Promise<unknown>
}

export function useContentItem(
  channelId: ChannelId,
  outletSlug: string,
  contentSlug: string,
  options: UseContentItemOptions = {},
): UseContentItemResult {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const queryKey = useMemo(
    () => contentItemKey(exerciseId, channelId, outletSlug, contentSlug),
    [exerciseId, channelId, outletSlug, contentSlug],
  )
  const keyId = JSON.stringify(queryKey)
  const permalink = `/${channelId}/${outletSlug}/${contentSlug}`
  const enabled = outletSlug.length > 0 && contentSlug.length > 0

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchContentItem(channelId, outletSlug, contentSlug, signal),
    enabled,
    refetchOnMount: 'always',
  })

  const schedulerRef = useRef<RefetchScheduler | null>(null)
  useEffect(() => {
    const scheduler = createRefetchScheduler(queryClient, queryKey)
    schedulerRef.current = scheduler
    return () => {
      scheduler.dispose()
      schedulerRef.current = null
    }
  }, [queryClient, queryKey])

  // The retraction received while this key was mounted: a read already in flight may still
  // resolve with the stale published body, which must not show.
  const [retraction, setRetraction] = useState<{
    key: string
    frame: ContentRetractedDto | null
  }>({ key: keyId, frame: null })
  const retractionFrame = retraction.key === keyId ? retraction.frame : null
  // A different key starts clean (an A -> B -> A flip must not re-apply an old retraction).
  useEffect(() => {
    setRetraction(previous => (previous.key === keyId ? previous : { key: keyId, frame: null }))
  }, [keyId])

  const frames = useExerciseBoundFrames(exerciseId, options.stream?.scheduleFrame)

  useChannelStream({
    channelId,
    outletSlug,
    ...options.stream,
    scheduleFrame: frames,
    enabled: enabled && options.stream?.enabled !== false,
    onPublished: item => {
      if (item.permalink !== permalink) return
      setRetraction({ key: keyId, frame: null })
      schedulerRef.current?.schedule()
    },
    onRevised: frame => {
      if (frame.permalink === permalink) schedulerRef.current?.schedule()
    },
    onRetracted: frame => {
      if (frame.permalink !== permalink) return
      setRetraction({ key: keyId, frame })
      // 1. CANCEL every read of this key that started before the frame: a cancelled read cannot
      //    resolve into the cache (React Query ignores a settled-by-cancel retryer's late result
      //    and aborts the request signal), so no stale published body can be written after this
      //    point. `cancelQueries` rejects the retryer synchronously and reverts the query's
      //    state, so the write below lands on top of the revert.
      void queryClient.cancelQueries({ queryKey, exact: true })
      // 2. WRITE the tombstone. The CACHE is the source of truth for "retracted": a fresh mount of
      //    this hook (the reader navigated away and back before the revalidation below ran, which
      //    an unmount drops) reads the tombstone on its first render, with no per-instance memory.
      try {
        applyToCache<ContentReadResult>(queryClient, queryKey, data => {
          if (data.status !== 'found') return data
          const content = retractContent(data.content, frame)
          return content === data.content ? data : { status: 'found', content }
        })
      } catch (error) {
        reportMergeError(error)
      }
      // One revalidation after any running read settles (or now, if none is running).
      const scheduler = schedulerRef.current
      if (isFetchingKey(queryClient, queryKey)) scheduler?.refetchAfterSettle()
      else scheduler?.schedule()
    },
    onResync: () => {
      // Server truth wins after a gap: a restore made while disconnected must not stay hidden.
      setRetraction({ key: keyId, frame: null })
      schedulerRef.current?.schedule()
    },
  })

  // FAIL CLOSED on a published item this mount has not confirmed. A retraction that arrived while
  // no hook for this permalink was mounted (reader on another article, the home, another channel,
  // or a stream gap) was never heard, so the CACHED published copy may be of a retracted story.
  // Until a read that started after this mount has SUCCEEDED, a cached published item is not
  // exposed at all. "Succeeded" is a data write past the count this mount began with
  // (`dataUpdateCount`; NOT `isFetchedAfterMount`, which also turns true after a failed fetch).
  // A cached tombstone, a cached not-found and data this mount has confirmed (a background
  // refetch on a mounted page) are unaffected.
  const baseline = useMountBaseline(queryClient, queryKey, keyId)
  // `isFetchedAfterMount` is read only to SUBSCRIBE this render to the settle of the first read
  // (React Query re-renders on tracked props); the decision is the data-update count.
  void query.isFetchedAfterMount
  const confirmedSinceMount = dataUpdateCountOf(queryClient, queryKey) > baseline.count

  // EVERY baseline (a mount, a key change, a recreated query) must get its own confirming read.
  // `refetchOnMount: 'always'` covers a MOUNT only: on a key change React Query refetches just a
  // STALE query, so a cached published item younger than `staleTime` would start no read and
  // stay withheld forever. So when a baseline holds an unconfirmed published item and no read is
  // in flight, start one. On an ordinary mount the mount's own read is already running (or, if
  // this effect runs first, the observer's mount fetch joins it: one query never runs two
  // fetches), so there is no double read; the effect re-runs only on a NEW baseline, and the
  // read it starts confirms that baseline, so it cannot loop. `staleTime: 0` was rejected: it
  // would refetch every key change and every focus/mount for every caller.
  useEffect(() => {
    if (!enabled) return
    const current = findQuery(queryClient, queryKey)
    const cached = current?.state.data as ContentReadResult | undefined
    const unconfirmed = cached?.status === 'found'
      && cached.content.state === 'published'
      && (current?.state.dataUpdateCount ?? 0) <= baseline.count
    if (unconfirmed && !isFetchingKey(queryClient, queryKey)) {
      void queryClient.refetchQueries({ queryKey, exact: true }, { cancelRefetch: false })
    }
  }, [baseline, enabled, queryClient, queryKey])

  const { data, isError, isFetching, error, refetch } = query
  return useMemo(() => {
    let content = data?.status === 'found' ? data.content : undefined
    if (
      retractionFrame !== null && content?.state === 'published' && content.id === retractionFrame.id
    ) {
      content = toTombstone(content, retractionFrame)
    }
    const withheld = content?.state === 'published' && !confirmedSinceMount
    if (withheld) content = undefined
    let status: ContentItemStatus = 'loading'
    if (data === undefined || withheld) {
      if (isError) status = 'error'
    } else if (data.status === 'not-found') {
      status = 'not-found'
    } else {
      status = content?.state === 'published' ? 'found' : 'tombstone'
    }
    return {
      status,
      item: content?.state === 'published' ? content : undefined,
      tombstone: content?.state === 'retracted' ? content : undefined,
      isFetching,
      error,
      refetch,
    }
  }, [data, isError, isFetching, error, refetch, retractionFrame, confirmedSinceMount])
}

type QueryClientLike = ReturnType<typeof useQueryClient>

function findQuery(queryClient: QueryClientLike, queryKey: readonly unknown[]) {
  return queryClient.getQueryCache().find({ queryKey, exact: true })
}

const dataUpdateCountOf = (queryClient: QueryClientLike, queryKey: readonly unknown[]): number =>
  findQuery(queryClient, queryKey)?.state.dataUpdateCount ?? 0

interface MountBaseline {
  readonly key: string
  /** The query object the count belongs to: a query removed and recreated is a NEW baseline. */
  readonly query: unknown
  readonly count: number
}

/**
 * The query's `dataUpdateCount` as this mount (this key, this query object) first saw it. Reset
 * when the key changes or the query is recreated (a removed query restarts its count at 0, which
 * a stale higher baseline would never exceed). State, set during render (the supported "adjust
 * state on prop change" pattern), so StrictMode's double render and effects read the same value.
 */
function useMountBaseline(
  queryClient: QueryClientLike,
  queryKey: readonly unknown[],
  keyId: string,
): MountBaseline {
  const read = (): MountBaseline => ({
    key: keyId,
    query: findQuery(queryClient, queryKey),
    count: dataUpdateCountOf(queryClient, queryKey),
  })
  const [baseline, setBaseline] = useState(read)
  if (baseline.key === keyId && baseline.query === findQuery(queryClient, queryKey)) return baseline
  const next = read()
  setBaseline(next)
  return next
}
