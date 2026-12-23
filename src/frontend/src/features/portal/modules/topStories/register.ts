/**
 * features/portal/modules/topStories/register.ts
 * ---------------------------------------------------------------------------
 * Top Stories' one `registerPortalModule` call (story 09, #773; PC-5). Imported
 * for its side effect by the orchestrator-owned `features/portal/modules/index.ts`.
 * World: participant.
 */

import { registerPortalModule } from '../../layout'
import { TopStoriesModule } from './TopStoriesModule'

export const topStoriesRegistration = {
  id: 'topStories',
  channelId: 'news',
  region: 'lead',
  order: 10,
  Component: TopStoriesModule,
} as const

registerPortalModule(topStoriesRegistration)
