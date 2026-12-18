/**
 * features/weather/components/site/forecastModel.ts
 * ---------------------------------------------------------------------------
 * Pure text for a forecast period (weather-source story 08, #759). World: participant. No UI.
 */

import type { ForecastPeriod } from '@/features/weather/contract'

/** "64°F" for a single temperature, "High 70°F / Low 52°F" for a hi/lo pair. */
export function periodTemperature(period: ForecastPeriod): string {
  if (period.tempF !== null) return `${period.tempF}°F`
  const parts: string[] = []
  if (period.hiF !== null) parts.push(`High ${period.hiF}°F`)
  if (period.loF !== null) parts.push(`Low ${period.loF}°F`)
  return parts.join(' / ')
}
