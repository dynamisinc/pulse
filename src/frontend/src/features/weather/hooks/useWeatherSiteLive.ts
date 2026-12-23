/**
 * features/weather/hooks/useWeatherSiteLive.ts
 * ---------------------------------------------------------------------------
 * The Weather Desk home's data layer on top of story 03's site read (weather-source story 08,
 * #759; WX-004, COR-053, XC-001/002, NFR-002). Participant world; no UI.
 *
 *   useWeatherSiteLive(zoneSlug?, { stream? }) -> { status, site, retry }
 *   status: 'loading' | 'ready' | 'not-found' | 'error'
 *
 * WHAT IT OWNS
 *  - ONE React Query read of `GET /api/weather/site` for the requested zone, keyed by the
 *    session's exercise id (a key only, never a URL: XC-001). The requested zone is the URL's
 *    `zoneSlug`, else the zone remembered for the session (`weatherZoneMemory`). A REMEMBERED zone
 *    that the server no longer knows is forgotten and the default is read instead; an unknown slug
 *    in the URL is `not-found` (the page shows the participant not-found).
 *  - LIVE: `ContentPublished` / `ContentRevised` / `ContentRetracted` for the WEATHER channel
 *    (`useChannelStream`, the one shared connection) and `ScenarioClockChanged` (the shared
 *    server clock's change notification) revalidate the read through the foundation's burst-safe
 *    window (`createRefetchScheduler`: at most one refetch per ~2 s, never cancels a running
 *    read, none while the tab is hidden). A refetch replaces `data` in place, so the page keeps
 *    its zone (it is the key) and its scroll (the DOM is patched, not remounted). A reconnect
 *    after a gap asks for a recheck (below) and revalidates.
 *
 * FAIL CLOSED, the Critical retraction rule. A retracted product must never show from a cached
 * site response after the reader returns. Frames only reach MOUNTED hooks, so a retraction heard
 * while the reader was on another page never reaches the cache, and a cached response still holds
 * the retracted warning. This hook therefore uses the same read confirmation as the content list
 * and item hooks (`readConfirmation.ts`): the queryFn calls `stampRead`, and the cache is NOT
 * exposed (status stays `loading`, or `error` when that read failed) until a read that STARTED
 * AFTER this mount has succeeded. Once confirmed the data stays through background refetches and
 * stream bursts (a mounted, confirmed page never drops back to loading). Cost: a return to the
 * page always passes through loading for one read.
 *
 * A STREAM GAP under a mounted page is the one exception (RECHECK in `readConfirmation.ts`): a
 * warning retracted while the hub was down sent no frame, so the confirmed cache may still hold
 * it, while the alert bar has already cleared it. The site stays while the resync read runs; if
 * that read FAILS, or has not answered within `RECHECK_DEADLINE_MS`, it is withheld (`error` with
 * retry, through background reads; `loading` during the reader's `retry`, which cancels a hung
 * read) until a read succeeds.
 *
 * Isolation: the exercise id is read from the host-resolved exercise context only; the fetch
 * carries at most the zone slug. A frame received under another exercise is dropped by the shared
 * stream (and its frame scheduler is exercise-bound).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getExerciseClock } from '@/core/clock'
import { onExerciseClockSwapped } from '@/core/clock/exerciseClock'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  createRefetchScheduler,
  stampRead,
  useChannelStream,
  useExerciseBoundFrames,
  useReadConfirmation,
  type RefetchScheduler,
  type UseChannelStreamOptions,
} from '@/features/channels/data'
import type { WeatherSiteDto } from '@/features/weather/contract'
import { forgetZone, rememberedZone, rememberZone } from './weatherZoneMemory'
import { fetchWeatherSite } from '../services/weatherSiteService'
import { weatherSiteKey } from './weatherQueryKeys'

export type WeatherSiteLiveStatus = 'loading' | 'ready' | 'not-found' | 'error'

export interface UseWeatherSiteLiveOptions {
  /** Stream controls (`enabled`, injectable `connection` / `scheduleFrame`): tests. */
  readonly stream?: Pick<UseChannelStreamOptions, 'enabled' | 'connection' | 'scheduleFrame'>
}

export interface UseWeatherSiteLiveResult {
  readonly status: WeatherSiteLiveStatus
  /** The confirmed site read; only set while `status` is `ready`. */
  readonly site: WeatherSiteDto | undefined
  readonly retry: () => void
}

export function useWeatherSiteLive(
  zoneSlug: string | undefined,
  options: UseWeatherSiteLiveOptions = {},
): UseWeatherSiteLiveResult {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()

  // A remembered zone is only a request: read once per mount (the slot is keyed by exercise and
  // route), and drop it when the server says it is unknown.
  const [remembered, setRemembered] = useState(() => rememberedZone(exerciseId))
  const requested = zoneSlug ?? remembered

  // The same key story 03's `useWeatherSite` uses, so both share one cache entry per zone (and
  // an exercise-scoped invalidation reaches it); this hook adds the confirmation below.
  const queryKey = useMemo(
    () => weatherSiteKey(exerciseId, requested ?? null),
    [exerciseId, requested],
  )
  const keyId = JSON.stringify(queryKey)

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      // The ticket the read confirmation credits when this read succeeds.
      stampRead(queryClient, queryKey, signal, true)
      return fetchWeatherSite(requested, signal)
    },
    // Re-opening the page always revalidates; the cache is not SHOWN until confirmed (below).
    refetchOnMount: 'always',
  })
  const confirmation = useReadConfirmation({ queryClient, queryKey, keyId, enabled: true })

  // ---- live: stream frames + the scenario clock -> one burst-safe revalidation window --------
  const scheduleFrame = useExerciseBoundFrames(exerciseId, options.stream?.scheduleFrame)
  // Created IN the effect: StrictMode's simulated unmount disposes it, and the re-run must make a
  // new one (a memoised scheduler stayed disposed, so nothing revalidated in development).
  const schedulerRef = useRef<RefetchScheduler | null>(null)
  useEffect(() => {
    const scheduler = createRefetchScheduler(queryClient, queryKey)
    schedulerRef.current = scheduler
    return () => {
      scheduler.dispose()
      schedulerRef.current = null
    }
  }, [queryClient, queryKey])
  const schedule = useCallback(() => schedulerRef.current?.schedule(), [])

  useChannelStream({
    channelId: 'weather',
    enabled: options.stream?.enabled,
    connection: options.stream?.connection,
    scheduleFrame,
    onPublished: schedule,
    onRevised: schedule,
    onRetracted: schedule,
    onResync: () => {
      // Retractions may have been missed: if the read below fails, or has not answered within
      // `RECHECK_DEADLINE_MS`, the site is withheld.
      confirmation.recheck()
      schedule() // joins a running read, then reads again
    },
  })

  // `ScenarioClockChanged` is applied to the shared server clock, which notifies its
  // subscribers once the new scenario state is in: a jump snaps the site (WX-002).
  useEffect(() => {
    let unsubscribeClock: (() => void) | undefined
    const attach = (): void => {
      unsubscribeClock?.()
      unsubscribeClock = getExerciseClock().subscribe?.(schedule)
    }
    attach()
    const unsubscribeSwap = onExerciseClockSwapped(attach)
    return () => {
      unsubscribeSwap()
      unsubscribeClock?.()
    }
  }, [schedule])

  // ---- outcome -------------------------------------------------------------------------------
  // A bare 404 is DATA (`{ status: 'not-found' }`), and is only believed once confirmed.
  const notFound = confirmation.confirmed && query.data?.status === 'not-found'
  const staleRemembered = notFound && zoneSlug === undefined && remembered !== undefined
  useEffect(() => {
    if (!staleRemembered) return
    forgetZone(exerciseId)
    setRemembered(undefined)
  }, [staleRemembered, exerciseId])

  const { retryRead } = confirmation
  const { refetch } = query
  const retry = useCallback(() => {
    void retryRead(() => refetch())
  }, [retryRead, refetch])

  const site = query.data?.status === 'found' ? query.data.data : undefined
  const settledZone = site?.zone.slug
  useEffect(() => {
    if (confirmation.confirmed && settledZone !== undefined) rememberZone(exerciseId, settledZone)
  }, [confirmation.confirmed, settledZone, exerciseId])

  if (staleRemembered) return { status: 'loading', site: undefined, retry }
  // The latest confirmed read said the zone is unknown (even a zone deleted mid-visit).
  if (notFound) return { status: 'not-found', site: undefined, retry }
  if (confirmation.confirmed && site !== undefined && !confirmation.recheckWithheld) {
    return { status: 'ready', site, retry }
  }
  if (confirmation.failed || confirmation.recheckFailed) {
    return { status: 'error', site: undefined, retry }
  }
  return { status: 'loading', site: undefined, retry }
}
