/**
 * features/weather/components/site/conditionIcons.ts
 * ---------------------------------------------------------------------------
 * The condition-code to FontAwesome icon table (weather-source story 08, #759). One icon per code
 * of the closed vocabulary; exhaustive, so a new code fails type-check here. The icon is
 * decorative: `ConditionIcon` always renders the condition's words beside it.
 *
 * World: participant. No React, no MUI.
 */

import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faCloud,
  faCloudBolt,
  faCloudRain,
  faCloudShowersHeavy,
  faCloudSun,
  faIcicles,
  faSmog,
  faSnowflake,
  faSun,
  faTemperatureHigh,
  faTemperatureLow,
  faWind,
} from '@fortawesome/free-solid-svg-icons'
import type { WeatherConditionCode } from '@/features/weather/contract'

/** One icon per condition code (exhaustive: a new code fails type-check here). */
export const CONDITION_ICONS: Readonly<Record<WeatherConditionCode, IconDefinition>> = {
  clear: faSun,
  partly_cloudy: faCloudSun,
  cloudy: faCloud,
  rain: faCloudRain,
  showers: faCloudShowersHeavy,
  thunderstorms: faCloudBolt,
  snow: faSnowflake,
  sleet: faIcicles,
  fog: faSmog,
  wind: faWind,
  hot: faTemperatureHigh,
  cold: faTemperatureLow,
}
