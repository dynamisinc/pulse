/**
 * features/weather/hooks/useWeatherSite.ts
 * ---------------------------------------------------------------------------
 * `useWeatherSite(zone?)`: the resolved Weather Desk site for one zone
 * (weather-source story 03, #754; `GET /api/weather/site?zone=`). A PLAIN read
 * hook: story 08 layers stream and clock refetch on top via `refetch` and
 * `weatherSiteKey`. Result: `{ status, site, isFetching, error, refetch }`;
 * status is `loading` | `ready` | `not-found` (unknown zone) | `error`
 * (failed or wrong-shape body). Participant world; no UI.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import type { WeatherSiteDto } from '../contract'
import { fetchWeatherSite } from '../services/weatherSiteService'
import { weatherSiteKey } from './weatherQueryKeys'
import { useWeatherRead, type WeatherReadState } from './useWeatherRead'

export interface UseWeatherSiteResult extends Omit<WeatherReadState<WeatherSiteDto>, 'data'> {
  readonly site: WeatherSiteDto | undefined
}

/** @param zone A zone slug; omit for the exercise's default zone. */
export function useWeatherSite(zone?: string): UseWeatherSiteResult {
  const { exerciseId } = useExerciseContext()
  const { data, ...rest } = useWeatherRead(weatherSiteKey(exerciseId, zone ?? null), signal =>
    fetchWeatherSite(zone, signal),
  )
  return { ...rest, site: data }
}
