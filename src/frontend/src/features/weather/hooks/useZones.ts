/**
 * features/weather/hooks/useZones.ts
 * ---------------------------------------------------------------------------
 * `useZones()`: the exercise's live (not deleted) weather zones, in display order
 * (weather-source story 02 route, mirrored by story 03, #754;
 * `GET /api/weather/zones`). Shared by the site's zone picker (08) and the
 * portal tile (10). Result: `{ status, zones, isFetching, error, refetch }`
 * with the `useWeatherSite` status vocabulary. Participant world; no UI.
 */

import { useExerciseContext } from '@/core/exerciseContext'
import type { WeatherZoneDto } from '../contract'
import { fetchWeatherZones } from '../services/weatherSiteService'
import { weatherZonesKey } from './weatherQueryKeys'
import { useWeatherRead, type WeatherReadState } from './useWeatherRead'

export interface UseZonesResult extends Omit<WeatherReadState<readonly WeatherZoneDto[]>, 'data'> {
  readonly zones: readonly WeatherZoneDto[] | undefined
}

export function useZones(): UseZonesResult {
  const { exerciseId } = useExerciseContext()
  const { data, ...rest } = useWeatherRead(weatherZonesKey(exerciseId), signal =>
    fetchWeatherZones(signal),
  )
  return { ...rest, zones: data }
}
