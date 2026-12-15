/**
 * features/weather/hooks/useWeatherSummary.ts
 * ---------------------------------------------------------------------------
 * `useWeatherSummary(zone?)`: the portal widget's summary (weather-source story
 * 03, #754; `GET /api/weather/summary?zone=`). A plain read hook; story 10 adds
 * its refetch on top. Result: `{ status, summary, isFetching, error, refetch }`
 * with the same status vocabulary as `useWeatherSite`.
 *
 * CACHED HEADLINES (M-1): the default read can show a cached `top.headline` for up to 60 s (the
 * app `staleTime`). Any consumer that shows it (story 10's tile) must use the same
 * read-confirmation
 * recipe as the site (README, "Layering read confirmation"); `status: 'ready'` alone is not
 * safe. Participant world; no UI.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import type { WeatherSummaryDto } from '../contract'
import { fetchWeatherSummary } from '../services/weatherSiteService'
import { weatherSummaryKey } from './weatherQueryKeys'
import { useWeatherRead, type WeatherReadOptions, type WeatherReadState } from './useWeatherRead'

export interface UseWeatherSummaryResult extends Omit<WeatherReadState<WeatherSummaryDto>, 'data'> {
  readonly summary: WeatherSummaryDto | undefined
}

/**
 * @param zone A zone slug; omit (or pass '') for the exercise's default zone.
 * @param options Optional `onRead` / `refetchOnMount` for read confirmation (see README).
 */
export function useWeatherSummary(
  zone?: string,
  options?: WeatherReadOptions,
): UseWeatherSummaryResult {
  const { exerciseId } = useExerciseContext()
  const { data, ...rest } = useWeatherRead(
    weatherSummaryKey(exerciseId, zone || null),
    signal => fetchWeatherSummary(zone || undefined, signal),
    options,
  )
  return { ...rest, summary: data }
}
