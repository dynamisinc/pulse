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
 *   must still reach its parent's list.
 *     revise / retract  applied BY ID, at once (a non-member is a no-op). A
 *                       retraction is also remembered locally, so a stale page
 *                       arriving later can never show the row again.
 *     publish           `publishAction`: inserted when it surely belongs,
 *                       ignored on a category mismatch, and the list is
 *                       REVALIDATED when the client cannot know: a `featured`
 *                       list (an ordering, not a filter) or an item from
 *                       another outlet on an outlet-filtered list.
 *     resync            a reconnect after a gap clears the local retraction
 *                       memory, asks for a recheck and revalidates (server truth
 *                       wins). The rows stay while that read runs; if it FAILS they
 *                       are withheld (`error`, then `loading` during a retry) until
 *                       a read begun after the reconnect succeeds, because a story
 *                       retracted during the gap may still be cached.
 *   BURST SAFETY (HIGH-1; see `cacheWrite.ts`). Revalidations from frames go
 *   through a per-hook trailing-edge throttle (`STREAM_REFETCH_WINDOW_MS`, about
 *   2 s: a burst of N frames is at most one refetch cycle per window), never
 *   cancel a running fetch (so "Load more" completes), and a write made while a
 *   fetch is in flight triggers ONE follow-up refetch when it settles. The
 *   measured ceiling is one refetch cycle per window while the tab is visible
 *   (a cycle refetches EVERY loaded page: 93 requests for 120 frames over 60 s
 *   with 3 pages loaded); while the tab is hidden none run, and one is made up
 *   when it becomes visible. Cache writes (retractions included) apply at once
 *   either way. The first `Connected` after a mount before the hub was up
 *   resyncs while the mount fetch may still be in flight, costing one extra
 *   refetch; that is kept on purpose (frames can be missed in that gap). The
 *   frame callbacks are bound to the exercise: a frame received before an
 *   exercise switch is dropped, never applied to the new exercise's cache.
 * - NEW-ITEM COUNT. `stream.newItemCount` / `announcement` count only stories
 *   this list will show or refetch for: a category mismatch is not counted. On
 *   an outlet-filtered list an item from ANOTHER outlet IS counted, because it
 *   may be a child outlet's story that the server's filter includes and the
 *   client cannot rule out; so the count can overstate by those. (The raw
 *   channel-wide count from `useChannelStream` is not exposed.)
 * - Result: `{ items, status, hasNextPage, isFetchingNextPage, fetchNextPage,
 *   isFetchNextPageError, isFetching, error, refetch, stream }`, memoized with
 *   correct dependencies (no stale query snapshot). `items` is every loaded
 *   page flattened and de-duplicated by id (first occurrence wins; the server's
 *   featured cursor is an offset, so a publish between pages repeats a row).
 *   `status` is `loading | ready | not-found | error`: the server's genuine 404
 *   (unknown / disabled channel or outlet) is `not-found` (never with items);
 *   `error` only when there is nothing to show.
 * - FRESHNESS, FAIL CLOSED (LOW-1; Critical). `refetchOnMount: 'always'`: re-opening a list
 *   always revalidates, because frames only reach MOUNTED hooks and a row retracted while the
 *   list was closed (or while another channel was open, or in a stream gap) must not survive
 *   in the cache. And the CACHED rows are NOT SHOWN meanwhile: until a read that started
 *   after this baseline (a mount, a key change, a recreated query) has SUCCEEDED the hook is
 *   `loading` (no rows), or `error` if that read failed, never the cached rows. Confirmation
 *   is "a server read succeeded", not "the cache was written" (a frame merge also writes the
 *   cache): see `readConfirmation.ts`. Frames that arrive meanwhile still merge into the cache
 *   (nothing shows; the confirming read's result wins). Once confirmed the rows stay through
 *   background refetches (also failed ones), merges, load-more and bursts: a mounted, confirmed
 *   list never drops back to loading (NFR-002). The ONE exception is a failed read after a
 *   stream gap (see resync above). PAGING: the confirming read refetches EVERY
 *   cached page in sequence, so the reader sees loading until all of them have landed, then all
 *   of them; a retracted row on a later cached page is withheld with the rest, and a failing
 *   page is the error state. `hasNextPage` / `fetchNextPage` are inert until confirmed. Cost:
 *   a return to a list always passes through loading (a short wait that grows with the pages
 *   loaded; offline it stays loading/error by design).
 * - `options.stream` lets a page turn the subscription off or inject a
 *   connection (tests); it never changes what is fetched.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelContentSummaryDto, ChannelId } from '../contract'
import {
  applyToCache,
  createRefetchScheduler,
  isFetchingKey,
  reportMergeError,
  type RefetchScheduler,
} from './cacheWrite'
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
import { stampRead, useReadConfirmation } from './readConfirmation'
import { useChannelStream, type UseChannelStreamOptions } from './useChannelStream'
import { useExerciseBoundFrames } from './useExerciseBoundFrames'
import { useNewItemTracker } from './useNewItemTracker'

export interface UseContentListParams extends ContentListFilters {
  readonly channelId: ChannelId
}

export interface UseContentListOptions {
  /** Stream subscription controls (`enabled`, injectable `connection` / `scheduleFrame`). */
  readonly stream?: Pick<UseChannelStreamOptions, 'enabled' | 'connection' | 'scheduleFrame'>
}

/** The live "new stories" state for THIS list (see the module header for what is counted). */
export interface ContentListStream {
  readonly newItemCount: number
  readonly clearNewItems: () => void
  readonly announcement: string
  readonly announcementSeq: number
}

export interface UseContentListResult {
  /** Every loaded page's rows, flattened, de-duplicated by id, in server order. */
  readonly items: readonly ChannelContentSummaryDto[]
  readonly status: ChannelReadStatus
  readonly hasNextPage: boolean
  readonly isFetchingNextPage: boolean
  readonly fetchNextPage: () => Promise<unknown>
  /** The last "Load more" failed (the rows already loaded stay on screen). */
  readonly isFetchNextPageError: boolean
  readonly isFetching: boolean
  readonly error: Error | null
  readonly refetch: () => Promise<unknown>
  readonly stream: ContentListStream
}

const NONE: ReadonlySet<string> = new Set()

export function useContentList(
  params: UseContentListParams,
  options: UseContentListOptions = {},
): UseContentListResult {
  const { channelId, outletSlug, category, featured, limit } = params
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const filters = useMemo(
    () => normalizeFilters({ outletSlug, category, featured, limit }),
    [outletSlug, category, featured, limit],
  )
  const queryKey = useMemo(
    () => contentListKey(exerciseId, channelId, filters),
    [exerciseId, channelId, filters],
  )
  const keyId = JSON.stringify(queryKey)

  const query = useInfiniteQuery<
    ContentListPage,
    Error,
    ContentListData,
    typeof queryKey,
    string | null
  >({
    queryKey,
    queryFn: ({ pageParam, signal }) => {
      // A read from the first page (cursor null) refetches every cached page: a FULL read, the
      // only kind that can confirm a baseline. "Load more" (a cursor) is not.
      stampRead(queryClient, queryKey, signal, pageParam === null)
      return fetchContentPage(channelId, filters, pageParam, signal)
    },
    initialPageParam: null,
    getNextPageParam: lastPage => lastPage.nextCursor,
    refetchOnMount: 'always',
  })

  // Per hook instance and key: created in an effect (so StrictMode's simulated unmount cannot
  // leave it disposed) and disposed on unmount / key change.
  const schedulerRef = useRef<RefetchScheduler | null>(null)
  useEffect(() => {
    const scheduler = createRefetchScheduler(queryClient, queryKey)
    schedulerRef.current = scheduler
    return () => {
      scheduler.dispose()
      schedulerRef.current = null
    }
  }, [queryClient, queryKey])

  // Rows retracted while this key was mounted: a stale page must never bring one back.
  const [retracted, setRetracted] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: keyId,
    ids: NONE,
  })
  const retractedIds = retracted.key === keyId ? retracted.ids : NONE
  // A different key starts clean, so an A -> B -> A flip inside one mount never re-applies an
  // old retraction.
  useEffect(() => {
    setRetracted(previous => (previous.key === keyId ? previous : { key: keyId, ids: NONE }))
  }, [keyId])

  const tracker = useNewItemTracker(keyId)
  const { noteNew, forget } = tracker

  // FAIL CLOSED (see `readConfirmation.ts`): cached rows are not exposed until a read that started
  // after this baseline (mount, key change, recreated query) has SUCCEEDED. Frames merged
  // meanwhile still write the cache, but nothing shows and the confirming read's result wins.
  // After a stream gap (`recheck`), a failed read withholds them again.
  const { confirmed, failed, recheck, recheckWithheld, recheckFailed } = useReadConfirmation({
    queryClient, queryKey, enabled: true,
  })

  /** Applies a merge at once; a write during a running fetch asks for one follow-up refetch. */
  const write = (transform: (data: ContentListData) => ContentListData): void => {
    try {
      const changed = applyToCache<ContentListData>(queryClient, queryKey, transform)
      if (changed && isFetchingKey(queryClient, queryKey)) {
        schedulerRef.current?.refetchAfterSettle()
      }
    } catch (error) {
      reportMergeError(error)
    }
  }

  const frames = useExerciseBoundFrames(exerciseId, options.stream?.scheduleFrame)

  // NOT filtered by outlet: see the module header (child outlets).
  useChannelStream({
    channelId,
    ...options.stream,
    scheduleFrame: frames,
    onPublished: item => {
      const action = publishAction(item, filters)
      if (action === 'ignore') return
      noteNew(item.id)
      setRetracted(previous =>
        previous.key === keyId && previous.ids.has(item.id)
          ? { key: keyId, ids: new Set([...previous.ids].filter(id => id !== item.id)) }
          : previous,
      )
      if (action === 'insert') write(data => insertPublished(data, item, filters))
      else schedulerRef.current?.schedule()
    },
    onRevised: frame => write(data => applyRevised(data, frame)),
    onRetracted: frame => {
      forget(frame.id)
      setRetracted(previous => ({
        key: keyId,
        ids: new Set([...(previous.key === keyId ? previous.ids : NONE), frame.id]),
      }))
      write(data => removeRetracted(data, frame.id))
    },
    onResync: () => {
      // Server truth wins after a gap: a restore made while disconnected must not stay hidden.
      setRetracted({ key: keyId, ids: NONE })
      // Retractions may have been missed too: if the read below fails, the rows are withheld.
      recheck()
      // It must START after the reconnect: a running read is joined, then refetched once.
      const scheduler = schedulerRef.current
      if (isFetchingKey(queryClient, queryKey)) scheduler?.refetchAfterSettle()
      else scheduler?.schedule()
    },
  })

  const cachedPages = query.data?.pages
  const notFound = cachedPages?.[0]?.notFound === true
  // A cached 404 carries no rows, so it is not withheld; every cached row is.
  const pages = (confirmed && !recheckWithheld) || notFound ? cachedPages : undefined
  const items = useMemo(() => {
    if (pages === undefined || notFound) return []
    const seen = new Set<string>()
    const out: ChannelContentSummaryDto[] = []
    for (const page of pages) {
      for (const row of page.items) {
        if (seen.has(row.id) || retractedIds.has(row.id)) continue
        seen.add(row.id)
        out.push(row)
      }
    }
    return out
  }, [pages, notFound, retractedIds])

  let status: ChannelReadStatus = 'loading'
  if (pages !== undefined) status = notFound ? 'not-found' : 'ready'
  // While withheld, `error` only for THIS baseline's own failed read (readConfirmation.ts). A
  // frame merged after a failed recheck clears `query.isError`; `recheckFailed` still holds, so
  // the reader keeps the error state and its retry.
  else if (recheckFailed || (query.isError && failed)) status = 'error'

  const exposed = pages !== undefined
  const hasNextPage = exposed && query.hasNextPage
  const isFetchingNextPage = exposed && query.isFetchingNextPage
  const isFetchNextPageError = exposed && query.isFetchNextPageError
  const rawFetchNextPage = query.fetchNextPage
  // A "Load more" on an unconfirmed list would cancel the confirming read: a no-op until then.
  const fetchNextPage = useCallback(
    (): Promise<unknown> => (exposed ? rawFetchNextPage() : Promise.resolve()),
    [exposed, rawFetchNextPage],
  )
  const { isFetching, error, refetch } = query
  const { newItemCount, clearNewItems, announcement, announcementSeq } = tracker
  return useMemo(
    () => ({
      items,
      status,
      hasNextPage,
      isFetchingNextPage,
      fetchNextPage,
      isFetchNextPageError,
      isFetching,
      error,
      refetch,
      stream: { newItemCount, clearNewItems, announcement, announcementSeq },
    }),
    [
      items, status, hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError,
      isFetching, error, refetch, newItemCount, clearNewItems, announcement, announcementSeq,
    ],
  )
}
