/**
 * features/evaluator/hooks/useTimelineEvents.ts
 * ---------------------------------------------------------------------------
 * The live timeline's data hook (evaluation-timeline story 06, EVL-001/002). React Query over
 * `services/timelineService.ts`; the same hook serves mock builds (the service swaps in a mock
 * adapter). STAFF world, read-only.
 *
 *  - The newest page is re-read every 10 s, not while the tab is hidden, and merged into the
 *    held list by `services/timelineFeed.ts`.
 *  - `loadEarlier` pages back with `before`; its progress and failure are kept per query key.
 *  - While the reader is `holding` the list, polls do not trim it to the row cap; `trim` does,
 *    when the list is released.
 *  - A failed poll stays reported until a poll succeeds (a "Load earlier" does not clear it).
 *    A superseded poll (Retry cancels the one in flight) is aborted and reports nothing.
 *  - `noteSaved` (evaluator-tools 02) re-reads at once: a poll already in flight is cancelled, so
 *    it cannot miss the new row, and the row is never held back as "new". Rows merge by id.
 *  - `rereadNotes` does the same after a save that got no answer. It takes the note ids held when
 *    the save STARTED (`noteIds`): every note row not among them, whether a poll brought it in
 *    while the save waited or the re-read does, may be the reader's own, so it is shown at once
 *    and not announced as new.
 *  - Exercise isolation (XC-001): `exerciseId` is in the query key (never in the request) and
 *    nothing is cached past unmount (`gcTime: 0`), so a new scope starts from nothing.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  appendEarlierPage,
  capFeed,
  mergeNewestPage,
  ownNewNotes,
  type TimelineFeed,
} from '../services/timelineFeed'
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
  loadEarlier: () => Promise<void>
  /** Applies the row cap that polls skipped while the list was held. */
  trim: () => void
  /** Shows a just-saved note (by row id) without waiting for the next poll. */
  noteSaved: (id: string) => Promise<void>
  /** The note rows held now: taken as a save starts. */
  noteIds: () => ReadonlySet<string>
  /** Re-reads after a save with no answer, showing every note row not in `before`. */
  rereadNotes: (before: ReadonlySet<string>) => Promise<void>
  isLoadingEarlier: boolean
  isEarlierError: boolean
}

type EarlierStatus = 'loading' | 'error' | 'idle'

export function useTimelineEvents(
  filters: TimelineQuery,
  holding = false,
): UseTimelineEventsResult {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const filtersKey = JSON.stringify(filters)
  const queryKey = [TIMELINE_QUERY_KEY, exerciseId, filters] as const

  // Everything about one filter set is filed under this: a late settle cannot touch another.
  const scopeKey = JSON.stringify([exerciseId, filtersKey])
  const [pollFailed, setPollFailed] = useState<Readonly<Record<string, boolean>>>({})
  const [earlier, setEarlier] = useState<Readonly<Record<string, EarlierStatus>>>({})
  const inFlight = useRef(new Set<string>())
  // Set by `rereadNotes` until a newest-page read has been merged with it.
  const unconfirmed = useRef<ReadonlySet<string> | null>(null)
  const holdingRef = useRef(holding)
  useEffect(() => {
    holdingRef.current = holding
  }, [holding])

  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        const page = await fetchTimeline(filters, undefined, signal)
        // Superseded: React Query discards the result, and so must the failure flag.
        signal.throwIfAborted()
        setPollFailed(failed => ({ ...failed, [scopeKey]: false }))
        // Read what is held AFTER the request, so a "Load earlier" that landed meanwhile is kept.
        const notesBeforeSave = unconfirmed.current
        unconfirmed.current = null
        return mergeNewestPage(client.getQueryData<TimelineFeed>(queryKey), page, {
          trim: !holdingRef.current,
          ...(notesBeforeSave ? { notesBeforeSave } : {}),
        })
      } catch (error) {
        if (!signal.aborted) setPollFailed(failed => ({ ...failed, [scopeKey]: true }))
        throw error
      }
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

  const loadEarlier = async () => {
    const key = [TIMELINE_QUERY_KEY, exerciseId, filters] as const
    const start = client.getQueryData<TimelineFeed>(key)
    const before = start?.nextBefore
    if (!start || !before || inFlight.current.has(scopeKey)) return
    inFlight.current.add(scopeKey)
    setEarlier(all => ({ ...all, [scopeKey]: 'loading' }))
    let status: EarlierStatus = 'idle'
    try {
      const page = await fetchTimeline(filters, before)
      const ids = new Set(start.items.map(row => row.id))
      client.setQueryData<TimelineFeed>(key, held => {
        // Dropped if the list was reset (or already paged) while this was in flight.
        if (!held || held.generation !== start.generation || held.nextBefore !== before) {
          return held
        }
        return appendEarlierPage(held, page, ids)
      })
    } catch {
      status = 'error'
    } finally {
      inFlight.current.delete(scopeKey)
      setEarlier(all => ({ ...all, [scopeKey]: status }))
    }
  }

  const trim = () => {
    client.setQueryData<TimelineFeed>(queryKey, held => (held ? capFeed(held) : held))
  }

  const noteSaved = useCallback(async (id: string) => {
    const scope = { queryKey: [TIMELINE_QUERY_KEY, exerciseId] }
    await client.cancelQueries(scope)
    client.setQueriesData<TimelineFeed>(scope, held => (
      held && { ...held, ownIds: new Set(held.ownIds).add(id) }
    ))
    await client.refetchQueries(scope)
  }, [client, exerciseId])

  const noteIds = useCallback((): ReadonlySet<string> => new Set(
    client.getQueriesData<TimelineFeed>({ queryKey: [TIMELINE_QUERY_KEY, exerciseId] }).flatMap(
      ([, held]) => held?.items.filter(row => row.kind === 'note').map(row => row.id) ?? [],
    ),
  ), [client, exerciseId])

  const rereadNotes = useCallback(async (before: ReadonlySet<string>) => {
    const scope = { queryKey: [TIMELINE_QUERY_KEY, exerciseId] }
    await client.cancelQueries(scope)
    // A poll may already have brought the note in while the save waited.
    client.setQueriesData<TimelineFeed>(scope, held => (
      held && ownNewNotes(held, held.items, before)
    ))
    unconfirmed.current = before
    await client.refetchQueries(scope)
  }, [client, exerciseId])

  const { refetch } = query
  const retry = useCallback(() => {
    void refetch()
  }, [refetch])

  const isError = pollFailed[scopeKey] === true

  return {
    feed: query.data,
    isLoading: query.data === undefined && !isError,
    isError,
    retry,
    loadEarlier,
    trim,
    noteSaved,
    noteIds,
    rereadNotes,
    isLoadingEarlier: earlier[scopeKey] === 'loading',
    isEarlierError: earlier[scopeKey] === 'error',
  }
}
