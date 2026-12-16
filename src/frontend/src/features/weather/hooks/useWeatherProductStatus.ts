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
 *   useWeatherProductStatus(zoneSlug | undefined, { stream? })
 *     -> { status: 'loading' | 'ready' | 'unavailable', site }
 *
 *   `ready`        a confirmed read of that zone's site (`site`)
 *   `unavailable`  no zone to ask, the zone is unknown (deleted), or the read failed: the page
 *                  then shows "status not confirmed" for a product it cannot place, never "in
 *                  effect"
 *   `loading`      the confirming read is in flight
 *
 * FAIL CLOSED, the Critical rule "a cancelled / superseded product shown as in effect". The same
 * read confirmation as the home (`useWeatherSiteLive`) and the item hook: the cache is NOT exposed
 * until a read that STARTED AFTER this mount has succeeded, so a cancel published while the reader
 * was away can not be hidden by a cached site response. Once confirmed the data stays through
 * background refetches.
 *
 * LIVE. A weather-channel frame (published, revised, retracted, resync) and a scenario-clock
 * change revalidate the read through the foundation's burst-safe window (`createRefetchScheduler`),
 * so a cancel or an upgrade published while the page is open flips the state banner with no reload.
 *
 * It shares the home's query key (`weatherSiteKey`), so a visit to the zone page and this page
 * warm each other's cache (never SHOWN unconfirmed). It deliberately does NOT remember the zone
 * (`weatherZoneMemory`): opening a permalink must not change which zone `/weather` opens next.
 *
 * World: participant. No UI.
 */

import { useEffect, useMemo } from 'react'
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
  type UseChannelStreamOptions,
} from '@/features/channels/data'
import type { WeatherSiteDto } from '../contract'
import { fetchWeatherSite } from '../services/weatherSiteService'
import { weatherSiteKey } from './weatherQueryKeys'

export type WeatherProductStatusState = 'loading' | 'ready' | 'unavailable'

export interface UseWeatherProductStatusOptions {
  /** Stream controls (`enabled`, injectable `connection` / `scheduleFrame`): tests. */
  readonly stream?: Pick<UseChannelStreamOptions, 'enabled' | 'connection' | 'scheduleFrame'>
}

export interface UseWeatherProductStatusResult {
  readonly status: WeatherProductStatusState
  /** The confirmed site read; only set while `status` is `ready`. */
  readonly site: WeatherSiteDto | undefined
}

/** `zoneSlug` undefined: nothing to ask (and the result is `unavailable`). */
export function useWeatherProductStatus(
  zoneSlug: string | undefined,
  options: UseWeatherProductStatusOptions = {},
): UseWeatherProductStatusResult {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const enabled = zoneSlug !== undefined

  const queryKey = useMemo(
    () => weatherSiteKey(exerciseId, zoneSlug ?? null),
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
  const scheduler = useMemo(
    () => createRefetchScheduler(queryClient, queryKey),
    [queryClient, queryKey],
  )
  useEffect(() => () => scheduler.dispose(), [scheduler])

  useChannelStream({
    channelId: 'weather',
    enabled: enabled && options.stream?.enabled !== false,
    connection: options.stream?.connection,
    scheduleFrame,
    onPublished: scheduler.schedule,
    onRevised: scheduler.schedule,
    onRetracted: scheduler.schedule,
    onResync: scheduler.schedule,
  })

  // A scenario-clock change (a jump) revalidates: a cancel that is "published" only after the
  // jump, or a window that moved, must show without a reload.
  useEffect(() => {
    if (!enabled) return undefined
    let unsubscribeClock: (() => void) | undefined
    const attach = (): void => {
      unsubscribeClock?.()
      unsubscribeClock = getExerciseClock().subscribe?.(scheduler.schedule)
    }
    attach()
    const unsubscribeSwap = onExerciseClockSwapped(attach)
    return () => {
      unsubscribeSwap()
      unsubscribeClock?.()
    }
  }, [enabled, scheduler])

  if (!enabled) return { status: 'unavailable', site: undefined }
  // A bare 404 (the zone is gone) is DATA, believed only once confirmed.
  if (confirmation.confirmed && query.data?.status === 'not-found') {
    return { status: 'unavailable', site: undefined }
  }
  if (confirmation.confirmed && query.data?.status === 'found') {
    return { status: 'ready', site: query.data.data }
  }
  if (confirmation.failed) return { status: 'unavailable', site: undefined }
  return { status: 'loading', site: undefined }
}
