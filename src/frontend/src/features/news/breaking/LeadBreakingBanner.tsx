/**
 * features/news/breaking/LeadBreakingBanner.tsx
 * ---------------------------------------------------------------------------
 * The outlet home's use of the shared `BreakingBanner` (news-network 07 "Same banner on home";
 * story 15's `renderBreaking`). It reads the enclosing outlet scope's skin itself, so the home
 * container can hand `OutletHome` a plain render function that sits outside the scope.
 *
 * Renders nothing unless the lead row's `payload.breaking.text` is real text (list rows carry
 * `payload`; a live `ContentRevised` frame patches it). No announcement here, by design: the
 * article's `BreakingSlot` owns the polite announcement, and the home's one live region is the
 * "N new stories" arrivals count (README, "Breaking on the home").
 *
 * World: participant. No COBRA, no MUI.
 */

import { useSkin } from '@/features/channels'
import type { HomeItem } from '../home/homeModel'
import { BreakingBanner } from './BreakingBanner'
import { breakingTextOf } from './breakingModel'

export interface LeadBreakingBannerProps {
  readonly lead: HomeItem
}

export function LeadBreakingBanner({ lead }: LeadBreakingBannerProps) {
  const { tokens } = useSkin()
  const text = breakingTextOf(lead.payload)
  return text === null ? null : <BreakingBanner text={text} skin={tokens} />
}
