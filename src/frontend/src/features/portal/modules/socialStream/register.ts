/**
 * features/portal/modules/socialStream/register.ts
 * ---------------------------------------------------------------------------
 * Registers the two `social`-channel portal modules (story 10, PC-1/PC-5). Imported
 * by the orchestrator-owned `modules/index.ts` (story 17), not by anything here.
 */

import { registerPortalModule } from '@/features/portal/layout'
import { SocialStreamModule } from './SocialStreamModule'
import { TrendingModule } from './TrendingModule'

export const socialStreamRegistration = {
  id: 'socialStream',
  channelId: 'social',
  region: 'rail',
  order: 30,
  Component: SocialStreamModule,
} as const

export const trendingRegistration = {
  id: 'trending',
  channelId: 'social',
  region: 'rail',
  order: 50,
  Component: TrendingModule,
} as const

registerPortalModule(socialStreamRegistration)
registerPortalModule(trendingRegistration)
