/**
 * features/weather/hooks/useWeatherSummary.ts
 * ---------------------------------------------------------------------------
 * `useWeatherSummary(zone?)`: the LIVE widget summary (`GET /api/weather/summary?zone=`;
 * weather-source stories 03 #754 and 10 #761; WX-021, D4-010, COR-053, XC-001). Participant
 * world; no UI.
 *
 *   useWeatherSummary(zone?, { stream?, onRead? })
 *     -> { status, summary, isFetching, error, refetch }
 *   status: 'loading' | 'ready' | 'not-found' | 'error'; `summary` is set only when `ready`.
 *
 * WHAT IS IN FORCE IS THE SERVER'S ANSWER, NEVER THE CLIENT'S. The summary route resolves products
 * with the same loader, resolver and scenario clock as the site route
 * (`WeatherCandidateLoader.ScenarioNowAsync`, `WeatherSiteResolver`). The summary carries no window
 * instants and this hook never computes expiry, so it can only be late, and it closes that gap by
 * reading again:
 *  - weather-channel `ContentPublished` / `ContentRevised` / `ContentRetracted`, and a hub resync;
 *  - `ScenarioClockChanged` (the shared server clock's change notification);
 *  - `AlertsChanged` (the alert bar's own signal: a warning that expires or is cleared changes the
 *    bar with no weather content frame);
 *  - every {@link WEATHER_SUMMARY_REVALIDATE_MS} (a watch or advisory can expire with no frame at
 *    all; the same 30 s the site home re-evaluates on).
 * All but a retraction go through the foundation's burst-safe window (`createRefetchScheduler`: at
 * most one read per ~2 s, none while the tab is hidden).
 *
 * FAIL CLOSED (a retracted or unconfirmable warning is never shown):
 *  - a cached summary is not exposed until a read that STARTED after this mount has succeeded
 *    (the story 08 read-confirmation recipe);
 *  - a weather retraction DROPS the cached summary (`resetQueries`), so the old headline is gone
 *    before the new answer arrives;
 *  - after a hub gap (RECHECK in `readConfirmation.ts`) a retraction may have been missed, so the
 *    cached summary stays only while the resync read runs: if it has not answered within
 *    `RECHECK_DEADLINE_MS` it is `error` with no `summary`, and `useRecheckRecovery` replaces the
 *    hung request (a poll or frame read would only join it);
 *  - a failed latest read (network, 5xx, a body that fails its guard), or a body whose `top` and
 *    `activeAlertCount` disagree, is `error` with no `summary`, even if an older body is cached.
 *    The next successful read recovers.
 *
 * Isolation: the exercise id comes from the host-resolved exercise context and keys the cache only;
 * the request carries at most the zone slug.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { getExerciseClock } from '@/core/clock'
import { onExerciseClockSwapped } from '@/core/clock/exerciseClock'
import { useExerciseContext } from '@/core/exerciseContext'
import { realtimeConnection } from '@/core/realtime/connection'
import type { ChannelRealtimeEvent } from '@/features/channels/contract'
import {
  createRefetchScheduler,
  stampRead,
  useChannelStream,
  useExerciseBoundFrames,
  useReadConfirmation,
  useRecheckRecovery,
  type ChannelReadStatus,
  type RefetchScheduler,
  type UseChannelStreamOptions,
} from '@/features/channels/data'
import type { WeatherSummaryDto } from '../contract'
import { fetchWeatherSummary } from '../services/weatherSiteService'
import { weatherSummaryKey } from './weatherQueryKeys'

/** The quiet revalidation period: matches the scenario-time re-evaluation tick of the site. */
export const WEATHER_SUMMARY_REVALIDATE_MS = 30_000

const ALERTS_CHANGED: ChannelRealtimeEvent = 'AlertsChanged'

export interface UseWeatherSummaryOptions {
  /** Stream controls (`enabled`, injectable `connection` / `scheduleFrame`): tests. */
  readonly stream?: Pick<UseChannelStreamOptions, 'enabled' | 'connection' | 'scheduleFrame'>
  /** Called first in every read. */
  readonly onRead?: (signal: AbortSignal, queryKey: QueryKey) => void
}

export interface UseWeatherSummaryResult {
  readonly status: ChannelReadStatus
  /** The confirmed summary; only set while `status` is `ready`. */
  readonly summary: WeatherSummaryDto | undefined
  readonly isFetching: boolean
  readonly error: Error | null
  readonly refetch: () => Promise<unknown>
}

/** The `error` of a well-formed body that contradicts itself. */
const INCONSISTENT_SUMMARY = new Error('weather summary: top and activeAlertCount disagree')

/** `top` and the alert count come from one server list, so one without the other is malformed. */
function isConsistent(summary: WeatherSummaryDto): boolean {
  return (summary.top === null) === (summary.activeAlertCount === 0)
}

/** @param zone A zone slug; omit (or pass '') for the exercise's default zone. */
export function useWeatherSummary(
  zone?: string,
  options: UseWeatherSummaryOptions = {},
): UseWeatherSummaryResult {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const queryKey = useMemo(() => weatherSummaryKey(exerciseId, zone || null), [exerciseId, zone])
  const { onRead } = options

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      // The ticket the read confirmation credits when this read succeeds.
      stampRead(queryClient, queryKey, signal, true)
      onRead?.(signal, queryKey)
      return fetchWeatherSummary(zone || undefined, signal)
    },
    refetchOnMount: 'always',
  })
  const confirmation = useReadConfirmation({ queryClient, queryKey, enabled: true })
  useRecheckRecovery(confirmation)

  // ---- live ----------------------------------------------------------------------------------
  // Held in a ref and built in an effect, so StrictMode's setup/cleanup/setup never leaves a
  // disposed scheduler behind.
  const schedulerRef = useRef<RefetchScheduler | null>(null)
  const schedule = useCallback(() => schedulerRef.current?.schedule(), [])

  const enabled = options.stream?.enabled ?? true
  const connection = options.stream?.connection ?? realtimeConnection
  const scheduleFrame = useExerciseBoundFrames(exerciseId, options.stream?.scheduleFrame)

  useEffect(() => {
    const scheduler = createRefetchScheduler(queryClient, queryKey)
    schedulerRef.current = scheduler
    const poll = setInterval(scheduler.schedule, WEATHER_SUMMARY_REVALIDATE_MS)

    let unsubscribeClock: (() => void) | undefined
    const attachClock = (): void => {
      unsubscribeClock?.()
      unsubscribeClock = getExerciseClock().subscribe?.(scheduler.schedule)
    }
    attachClock()
    const unsubscribeSwap = onExerciseClockSwapped(attachClock)

    return () => {
      clearInterval(poll)
      unsubscribeSwap()
      unsubscribeClock?.()
      scheduler.dispose()
      schedulerRef.current = null
    }
  }, [queryClient, queryKey])

  // The bar's own change signal. The frame is only a trigger: nothing is read from it.
  useEffect(() => {
    if (!enabled) return undefined
    return connection.subscribe(ALERTS_CHANGED, schedule)
  }, [enabled, connection, schedule])

  // Drop at once on the first retraction; the rest of the same flush is covered by that read
  // (their frames arrived before it was sent), so a batch of N costs one reset, not N.
  const droppedRef = useRef(false)
  const drop = useCallback(() => {
    if (droppedRef.current) return
    droppedRef.current = true
    queueMicrotask(() => {
      droppedRef.current = false
    })
    void queryClient.resetQueries({ queryKey, exact: true })
  }, [queryClient, queryKey])

  useChannelStream({
    channelId: 'weather',
    enabled,
    connection,
    scheduleFrame,
    onPublished: schedule,
    onRevised: schedule,
    onRetracted: drop,
    onResync: () => {
      // A retraction may have been missed: an unanswered read withholds the summary.
      confirmation.recheck()
      schedule() // joins a running read, then reads again
    },
  })

  // ---- outcome -------------------------------------------------------------------------------
  const { data, isError, isFetching, refetch: rawRefetch } = query
  const { retryRead, recheckFailed, recheckWithheld } = confirmation
  const refetch = useCallback(() => retryRead(() => rawRefetch()), [retryRead, rawRefetch])
  let { error } = query
  let status: ChannelReadStatus = 'loading'
  let summary: WeatherSummaryDto | undefined
  if (confirmation.failed || recheckFailed || (confirmation.confirmed && isError)) {
    status = 'error'
  } else if (confirmation.confirmed && !recheckWithheld && data !== undefined) {
    // A bare 404 is data (unknown zone, disabled channel).
    if (data.status === 'not-found') {
      status = 'not-found'
    } else if (isConsistent(data.data)) {
      status = 'ready'
      summary = data.data
    } else {
      status = 'error'
      error = INCONSISTENT_SUMMARY
    }
  }

  return { status, summary, isFetching, error, refetch }
}
