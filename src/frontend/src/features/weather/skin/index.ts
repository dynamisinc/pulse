/**
 * features/weather/skin — the Weather Desk skin registration (weather-source story 06).
 * Importing this module registers the `ext.weather` schema and the final `weather-desk` token
 * file with F13 (side effects only), replacing F13's stub. `WeatherChannel` imports it once;
 * re-registration of identical values is a no-op, so any number of importers is safe.
 */

import { registerSkinTokens } from '@/features/channels'
import './weatherExtension'
import { WEATHER_DESK_SKIN_KEY, weatherDeskTokens } from './weatherDeskTokens'

registerSkinTokens(WEATHER_DESK_SKIN_KEY, weatherDeskTokens)

export { WEATHER_DESK_SKIN_KEY, weatherDeskTokens } from './weatherDeskTokens'
export { WEATHER_SKIN_EXTENSION, WEATHER_SEVERITY_ICON_NAMES } from './weatherExtension'
