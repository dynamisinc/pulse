/**
 * features/portal/modules/weather/register.ts
 * ---------------------------------------------------------------------------
 * Weather's one `registerPortalModule` call (story 12, #776; PC-5). Imported
 * for its side effect by the orchestrator-owned
 * `features/portal/modules/index.ts`. World: participant.
 */

import { registerPortalModule } from '../../layout'
import { WeatherModule } from './WeatherModule'

export const weatherRegistration = {
  id: 'weather',
  channelId: 'weather',
  region: 'rail',
  order: 40,
  Component: WeatherModule,
} as const

registerPortalModule(weatherRegistration)
