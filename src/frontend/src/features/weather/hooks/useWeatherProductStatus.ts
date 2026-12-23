/**
 * features/weather/hooks/useWeatherProductStatus.ts
 * ---------------------------------------------------------------------------
 * Where a product STANDS, for the permalink page (weather-source story 09, #760; WX-001, COR-053,
 * XC-001/002). The permalink read (`useWeatherProduct`) carries the product's own payload but NOT
 * what replaced or cancelled it: the foundation item has `supersedesPermalink` (what THIS product
 * replaces) and nothing in the other direction. The only place the server publishes "this product
 * is superseded / cancelled" is the site read's product row (`supersededBy`, `state`), which
 * story 03 documents as authoritative (the client never re-derives supersession). So the page
 * reads the site for one of the product's zones and finds the product's row.
 *
 *   useWeatherProductStatus(candidates | undefined, { stream? })
 *     -> { status: 'loading' | 'ready' | 'unavailable', site, zoneSlug }
 *
 *   `candidates`   the product's zones, in order. The first is asked; a bare 404 (the zone is
 *                  gone) moves on to the next, so one deleted zone of a multi-zone product does
 *                  not lose the status.
 *   `ready`        a confirmed read of that zone's site (`site`, `zoneSlug`)
 *   `unavailable`  nothing to ask, every zone answered 404, or the read failed: the page then
 *                  shows "status not confirmed" for a product it cannot place, never "in effect"
 *   `loading`      the confirming read is in flight
 *   `zoneSlug`     the zone the page may link to for "current alerts": the one in play or read,
 *                  never a zone that answered 404 (undefined then)
 *
 * FAIL CLOSED, the Critical rule "a cancelled / superseded product shown as in effect". The same
 * read confirmation as the home (`useWeatherSiteLive`) and the item hook: the cache is NOT exposed
 * until a read that STARTED AFTER this mount has succeeded, so a cancel published while the reader
 * was away can not be hidden by a cached site response. Once confirmed the data stays through
 * background refetches, with one exception: after a STREAM GAP (RECHECK in `readConfirmation.ts`)
 * a cancel or retraction may have been missed, so the cached standing stays only while the resync
 * read runs. If that read FAILS it is withheld (`unavailable`, or `loading` while a newer read
 * runs) until a read begun after the reconnect succeeds: the page never keeps saying "in effect"
 * for a warning the alert bar has cleared.
 *
 * LIVE. A weather-channel frame (published, revised, retracted), a resync and a scenario-clock
 * change revalidate the read through the foundation's burst-safe window (`createRefetchScheduler`),
 * so a cancel or an upgrade published while the page is open flips the state banner with no reload.
 *
 * It shares the home's query key (`weatherSiteKey`), so a visit to the zone page and this page
 * warm each other's cache (never SHOWN unconfirmed). It deliberately does NOT remember the zone
 * (`weatherZoneMemory`): opening a permalink must not change which zone `/weather` opens next.
 *
 * World: participant. No UI.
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
import type { WeatherSiteDto } from '../contract'
import { fetchWeatherSite } from '../services/weatherSiteService'
import { weatherReadKey, weatherSiteKey } from './weatherQueryKeys'

export type WeatherProductStatusState = 'loading' | 'ready' | 'unavailable'

export interface UseWeatherProductStatusOptions {
  /** Stream controls (`enabled`, injectable `connection` / `scheduleFrame`): tests. */
  readonly stream?: Pick<UseChannelStreamOptions, 'enabled' | 'connection' | 'scheduleFrame'>
}

export interface UseWeatherProductStatusResult {
  readonly status: WeatherProductStatusState
  /** The confirmed site read; only set while `status` is `ready`. */
  readonly site: WeatherSiteDto | undefined
  /** A zone that did NOT answer 404, safe to link to; undefined when none. */
  readonly zoneSlug: string | undefined
}

/** `candidates` undefined or empty: nothing to ask (and the result is `unavailable`). */
export function useWeatherProductStatus(
  candidates: readonly string[] | undefined,
  options: UseWeatherProductStatusOptions = {},
): UseWeatherProductStatusResult {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()

  // Zones that answered a bare 404, for THIS candidate list (a new list starts clean).
  const candidatesId = (candidates ?? []).join('|')
  const [skip, setSkip] = useState<{ readonly id: string; readonly slugs: readonly string[] }>(
    { id: candidatesId, slugs: [] },
  )
  const skipped = skip.id === candidatesId ? skip.slugs : []
  if (skip.id !== candidatesId) setSkip({ id: candidatesId, slugs: [] })
  const zoneSlug = candidates?.find(slug => !skipped.includes(slug))
  const enabled = zoneSlug !== undefined

  // Disabled: an inert key of its own (never the home page's default-zone site key).
  const queryKey = useMemo(
    () => zoneSlug === undefined
      ? ([...weatherReadKey(exerciseId), 'product-status', 'idle'] as const)
      : weatherSiteKey(exerciseId, zoneSlug),
    [exerciseId, zoneSlug],
  )

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      stampRead(queryClient, queryKey, signal, true)
      return fetchWeatherSite(zoneSlug, signal)
    },
    enabled,
    refetchOnMount: 'always',
  })
  const confirmation = useReadConfirmation({ queryClient, queryKey, enabled })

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
    enabled: enabled && options.stream?.enabled !== false,
    connection: options.stream?.connection,
    scheduleFrame,
    onPublished: schedule,
    onRevised: schedule,
    onRetracted: schedule,
    onResync: () => {
      // A cancel may have been missed: if the read below fails, the standing is withheld.
      confirmation.recheck()
      schedule() // joins a running read, then reads again
    },
  })

  // A scenario-clock change (a jump) revalidates: a cancel that is "published" only after the
  // jump, or a window that moved, must show without a reload.
  useEffect(() => {
    if (!enabled) return undefined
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
  }, [enabled, schedule])

  if (!enabled) return { status: 'unavailable', site: undefined, zoneSlug: undefined }
  // A bare 404 (the zone is gone) is DATA, believed only once confirmed: try the next zone.
  if (confirmation.confirmed && query.data?.status === 'not-found') {
    setSkip({ id: candidatesId, slugs: [...skipped, zoneSlug] })
    return { status: 'loading', site: undefined, zoneSlug: undefined }
  }
  if (confirmation.confirmed && !confirmation.recheckWithheld && query.data?.status === 'found') {
    return { status: 'ready', site: query.data.data, zoneSlug }
  }
  if (confirmation.failed || confirmation.recheckFailed) {
    return { status: 'unavailable', site: undefined, zoneSlug }
  }
  return { status: 'loading', site: undefined, zoneSlug }
}
