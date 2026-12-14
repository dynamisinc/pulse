/**
 * features/news/breaking/LeadBreakingBanner.tsx
 * ---------------------------------------------------------------------------
 * The outlet home's use of the shared `BreakingBanner` (news-network 07 "Same banner on home";
 * story 15's `renderBreaking`). It reads the enclosing outlet scope's skin itself, so the home
 * container can hand `OutletHome` a plain render function that sits outside the scope.
 *
 * Renders nothing unless the lead row carries `payload.breaking.text`. NOTE (README, "Breaking
 * on the home"): list rows do not carry `payload` today, so on the live wire this stays empty
 * until the server adds it. No announcement here: a home that is open is not a live-change
 * surface for this story, and the article slot owns the polite announcement.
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
