/**
 * features/portal/modules/pressLatest/register.ts
 * ---------------------------------------------------------------------------
 * Press Room latest's one `registerPortalModule` call (story 11, #775; PC-5).
 * Imported for its side effect by the orchestrator-owned
 * `features/portal/modules/index.ts`. World: participant.
 */

import { registerPortalModule } from '../../layout'
import { PressLatestModule } from './PressLatestModule'

export const pressLatestRegistration = {
  id: 'pressLatest',
  channelId: 'press',
  region: 'lead',
  order: 20,
  Component: PressLatestModule,
} as const

registerPortalModule(pressLatestRegistration)
