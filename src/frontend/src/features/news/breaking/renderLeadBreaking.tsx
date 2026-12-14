/**
 * features/news/breaking/renderLeadBreaking.tsx
 * ---------------------------------------------------------------------------
 * `OutletHome`'s `renderBreaking` (story 07): a module-level function, so its identity is stable
 * across renders. Kept apart from the component so fast refresh sees component-only files.
 *
 * World: participant. No COBRA, no MUI.
 */

import type { HomeItem } from '../home/homeModel'
import { LeadBreakingBanner } from './LeadBreakingBanner'

export function renderLeadBreaking(lead: HomeItem) {
  return <LeadBreakingBanner lead={lead} />
}
