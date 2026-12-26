/**
 * features/evaluator/hooks/useTimelineEvents.ts
 * ---------------------------------------------------------------------------
 * The live timeline's data hook (evaluation-timeline story 06, EVL-001/002). React Query over
 * `services/timelineService.ts`; the same hook serves mock builds (the service swaps in a mock
 * adapter). STAFF world, read-only.
 *
 *  - The newest page is re-read every 10 s, not while the tab is hidden, and merged into the
 *    held list by `services/timelineFeed.ts`.
 *  - `loadEarlier` pages back with `before`.
 *  - Exercise isolation (XC-001): `exerciseId` is in the query key (never in the request) and
 *    nothing is cached past unmount (`gcTime: 0`), so a new scope starts from nothing.
 */

import { useCallback, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { appendEarlierPage, mergeNewestPage, type TimelineFeed } from '../services/timelineFeed'
import { fetchTimeline, type TimelineQuery } from '../services/timelineService'

export const TIMELINE_QUERY_KEY = 'evaluation-timeline'
export const TIMELINE_POLL_MS = 10_000

export interface UseTimelineEventsResult {
  feed: TimelineFeed | undefined
  /** No data yet and no failure to report. */
  isLoading: boolean
  /** The last read failed. Rows already loaded are still in `feed`. */
  isError: boolean
  retry: () => void
  /** Resolves `true` when that page was the last one (there is nothing earlier). */
  loadEarlier: () => Promise<boolean>
  isLoadingEarlier: boolean
  isEarlierError: boolean
}

interface EarlierState {
  filtersKey: string
  status: 'loading' | 'error'
}

export function useTimelineEvents(filters: TimelineQuery): UseTimelineEventsResult {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const filtersKey = JSON.stringify(filters)
  const queryKey = [TIMELINE_QUERY_KEY, exerciseId, filters] as const

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const page = await fetchTimeline(filters)
      // Read what is held AFTER the request, so a "Load earlier" that landed meanwhile is kept.
      return mergeNewestPage(client.getQueryData<TimelineFeed>(queryKey), page)
    },
    refetchInterval: TIMELINE_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // `mergeNewestPage` keeps unchanged row objects itself.
    structuralSharing: false,
  })

  const [earlier, setEarlier] = useState<EarlierState | null>(null)
  const inFlight = useRef<string | null>(null)

  const loadEarlier = async () => {
    const key = [TIMELINE_QUERY_KEY, exerciseId, filters] as const
    const start = client.getQueryData<TimelineFeed>(key)
    const before = start?.nextBefore
    if (!start || !before || inFlight.current === filtersKey) return false
    inFlight.current = filtersKey
    setEarlier({ filtersKey, status: 'loading' })
    try {
      const page = await fetchTimeline(filters, before)
      const ids = new Set(start.items.map(row => row.id))
      let reachedEnd = false
      client.setQueryData<TimelineFeed>(key, held => {
        // Dropped if the list was reset (or already paged) while this was in flight.
        if (!held || held.generation !== start.generation || held.nextBefore !== before) {
          return held
        }
        reachedEnd = page.nextBefore === null
        return appendEarlierPage(held, page, ids)
      })
      setEarlier(null)
      return reachedEnd
    } catch {
      setEarlier({ filtersKey, status: 'error' })
      return false
    } finally {
      inFlight.current = null
    }
  }

  const { refetch } = query
  const retry = useCallback(() => {
    void refetch()
  }, [refetch])

  // A refetch of a query with no data reports "pending" again; keep showing the failure.
  const isError = query.isError || (query.data === undefined && query.errorUpdateCount > 0)
  const earlierStatus = earlier?.filtersKey === filtersKey ? earlier.status : null

  return {
    feed: query.data,
    isLoading: query.data === undefined && !isError,
    isError,
    retry,
    loadEarlier,
    isLoadingEarlier: earlierStatus === 'loading',
    isEarlierError: earlierStatus === 'error',
  }
}
