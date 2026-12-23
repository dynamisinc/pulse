/**
 * features/weather/widget — the portal / kiosk weather widget (weather-source story 10, #761).
 * The E3 integration contract: see `docs/features/weather-source/implementation.md`,
 * "Widget integration contract". World: participant.
 */

export { WeatherWidgetTile } from './WeatherWidgetTile'
export type { WeatherWidgetTileProps, WeatherWidgetTileSize } from './WeatherWidgetTile'
export { WEATHER_WIDGET_TEST_IDS } from './testIds'
export {
  useWeatherSummary,
  WEATHER_SUMMARY_REVALIDATE_MS,
} from '../hooks/useWeatherSummary'
export type {
  UseWeatherSummaryOptions,
  UseWeatherSummaryResult,
} from '../hooks/useWeatherSummary'
