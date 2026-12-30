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
 *   - a reconnect after a gap (`onResync`): the item is refetched. The published
 *     article stays while that read runs; if it FAILS, or has not answered in
 *     `RECHECK_DEADLINE_MS`, it is withheld (`error`; `loading` during the
 *     reader's `refetch`, which cancels a hung read), because it may have been
 *     retracted during the gap. It also retries by itself
 *     (`useRecheckRecovery`). The local retraction is dropped (server truth
 *     wins) only once a read begun after the reconnect has succeeded.
 *   - while the connection is down the item is re-read about every 30 s (`useOutageReads`); a
 *     failed read changes nothing.
 *   - frames are bound to the exercise (a frame received before a switch is
 *     dropped) and `refetchOnMount: 'always'`: a re-opened article shows its
 *     cached copy but always revalidates (a retraction missed while closed
 *     must not survive in the cache).
 * Result: `{ status, item, tombstone, isFetching, error, refetch }`, memoized
 * with correct dependencies.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { stampRead, useReadConfirmation } from './readConfirmation'
import { useRecheckRecovery } from './useRecheckRecovery'
import { useChannelStream, type UseChannelStreamOptions } from './useChannelStream'
import { useExerciseBoundFrames } from './useExerciseBoundFrames'
import { useOutageReads } from './useOutageReads'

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
    queryFn: ({ signal }) => {
      stampRead(queryClient, queryKey, signal, true)
      return fetchContentItem(channelId, outletSlug, contentSlug, signal)
    },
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
  // `releasable`: heard before a reconnect, so a verifying read may drop it.
  const [retraction, setRetraction] = useState<{
    key: string
    frame: ContentRetractedDto | null
    releasable?: boolean
  }>({ key: keyId, frame: null })
  const retractionFrame = retraction.key === keyId ? retraction.frame : null
  // A different key starts clean (an A -> B -> A flip must not re-apply an old retraction).
  useEffect(() => {
    setRetraction(previous => (previous.key === keyId ? previous : { key: keyId, frame: null }))
  }, [keyId])

  // FAIL CLOSED on a published item this baseline has not confirmed. A retraction that arrived
  // while no hook for this permalink was mounted (reader on another article, the home, another
  // channel, or a stream gap) was never heard, so the CACHED published copy may be of a retracted
  // story. Until a read that started after this baseline has SUCCEEDED, a cached published item
  // is not exposed at all. The mechanism (a read ledger, NOT `dataUpdateCount`, which any
  // `setQueryData` advances) and the per-baseline confirming read live in `readConfirmation.ts`.
  // A cached tombstone, a cached not-found and data this baseline has confirmed (a background
  // refetch on a mounted page) are unaffected, EXCEPT after a stream gap under a mounted page
  // (`recheck`), where a read that fails, or has not answered within `RECHECK_DEADLINE_MS`,
  // withholds the published item again. The only non-read writer to an item cache is the
  // tombstone below (published -> retracted), so the old count could not be fooled by a write; it
  // COULD be by a read begun before the baseline that landed after it, which the ledger fixes.
  const confirmation = useReadConfirmation({
    queryClient,
    queryKey,
    enabled,
    needsRead: needsConfirmingRead,
  })
  const {
    confirmed: confirmedSinceMount, failed, recheck, recheckWithheld, recheckFailed,
    recheckVerified, retryRead,
  } = confirmation
  useRecheckRecovery(confirmation)
  // Server truth wins once verified: a restore made while disconnected must not stay hidden.
  if (recheckVerified !== 0 && retraction.releasable === true) {
    setRetraction({ key: retraction.key, frame: null })
  }

  const frames = useExerciseBoundFrames(exerciseId, options.stream?.scheduleFrame)

  const streaming = enabled && options.stream?.enabled !== false
  useOutageReads({
    queryKey,
    enabled: streaming && confirmedSinceMount && !recheckWithheld,
    connection: options.stream?.connection,
  })

  useChannelStream({
    channelId,
    outletSlug,
    ...options.stream,
    scheduleFrame: frames,
    enabled: streaming,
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
      // Keep a retraction already heard until the read below verifies the item.
      setRetraction(previous => ({ ...previous, releasable: previous.frame !== null }))
      // A retraction may have been missed: if the read fails, the article is withheld.
      recheck()
      // Joins a running read, then reads again, so one STARTS after the reconnect.
      schedulerRef.current?.schedule()
    },
  })

  const { data, isError, isFetching, error, refetch: rawRefetch } = query
  const refetch = useCallback(() => retryRead(() => rawRefetch()), [retryRead, rawRefetch])
  return useMemo(() => {
    let content = data?.status === 'found' ? data.content : undefined
    if (
      retractionFrame !== null && content?.state === 'published' && content.id === retractionFrame.id
    ) {
      content = toTombstone(content, retractionFrame)
    }
    const withheld = content?.state === 'published' && (!confirmedSinceMount || recheckWithheld)
    if (withheld) content = undefined
    let status: ContentItemStatus = 'loading'
    if (data === undefined || withheld) {
      // While withheld, `error` only for THIS baseline's own failed read (readConfirmation.ts).
      if (recheckFailed || (isError && (data === undefined || failed))) status = 'error'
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
  }, [
    data, isError, isFetching, error, refetch, retractionFrame, confirmedSinceMount, failed,
    recheckWithheld, recheckFailed,
  ])
}

/** A cached published item (or nothing cached yet) needs this baseline's own confirming read. */
function needsConfirmingRead(cached: ContentReadResult | undefined): boolean {
  if (cached === undefined) return true
  return cached.status === 'found' && cached.content.state === 'published'
}
