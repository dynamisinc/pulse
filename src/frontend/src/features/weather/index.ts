/**
 * features/weather/index.ts
 * ---------------------------------------------------------------------------
 * Weather's one `registerChannel()` call (weather-source story 06, WX-001). Imported ONCE, for its
 * side effect, by the participant composition root (`App.tsx`, next to
 * `./features/news`); the registry and the shell are never edited.
 *
 *  - `/weather` and every path below it are Weather's; it routes them itself (`routes/`).
 *  - `themeScope` is a pass-through: the Weather Desk's `OutletSkinScope` is mounted inside the
 *    channel once its outlet is known (see `WeatherChannel.tsx`).
 *  - the shell's channel nav, the enablement guard (F08) and `ChannelNotFound` come from the
 *    router.
 *
 * Importing this also registers the `weather-desk` skin tokens and the `ext.weather` schema (via
 * `WeatherChannel`'s `./skin` import), replacing F13's stub. Story 10 adds its widget re-export
 * here (orchestrator-owned line).
 *
 * `createElement` rather than JSX keeps this file a plain `index.ts`. World: participant.
 */

import { createElement } from 'react'
import { registerChannel } from '@/features/channels/routing'
import { WeatherChannel, WeatherThemeScope } from './WeatherChannel'

registerChannel({
  id: 'weather',
  pathPrefix: '/weather',
  element: createElement(WeatherChannel),
  themeScope: WeatherThemeScope,
}, import.meta.hot)

export { WeatherChannel, WeatherThemeScope } from './WeatherChannel'
export { WEATHER_ROUTES, matchWeatherRoute } from './routes/routeTable'
export type { WeatherRouteMatch } from './routes/routeTable'
export { weatherZonePath, WEATHER_SITE_PATH } from './routes/paths'
export { WeatherSiteLayout } from './layout/WeatherSiteLayout'
export { WeatherImageRegion } from './layout/WeatherImageRegion'
export { WeatherPageShell } from './layout/WeatherPageShell'
export type { WeatherPageState, WeatherPageShellProps } from './layout/WeatherPageShell'
export { useWeatherOutlet } from './layout/weatherOutletContext'
export { weatherDeskTokens, WEATHER_DESK_SKIN_KEY } from './skin'
