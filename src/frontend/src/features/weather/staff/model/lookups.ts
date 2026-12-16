/**
 * features/weather/staff/model/lookups.ts
 * ---------------------------------------------------------------------------
 * Small pure lookups shared by the weather editors (weather-source story 11). STAFF world.
 */

import type { WeatherConditionCode } from '@/features/weather/contract'
import type { UseZonesResult } from '../../hooks/useZones'

/** "severe_thunderstorm" -> "Severe thunderstorm". */
export function humanize(value: string): string {
  const spaced = value.replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export const conditionLabel = (code: WeatherConditionCode): string => humanize(code)

/** The zone slugs the exercise has, or `undefined` until the read settles. */
export function zoneSlugsOf(zones: UseZonesResult): readonly string[] | undefined {
  return zones.zones?.map(zone => zone.slug)
}
