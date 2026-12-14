/**
 * features/news/breaking: the breaking-news slot (news-network 07). The article page mounts
 * `BreakingSlot`; the outlet home reuses `BreakingBanner` through `renderLeadBreaking`.
 */

export { BreakingSlot, BREAKING_ANNOUNCE_DELAY_MS } from './BreakingSlot'
export { BreakingBanner } from './BreakingBanner'
export type { BreakingBannerProps } from './BreakingBanner'
export { LeadBreakingBanner } from './LeadBreakingBanner'
export { renderLeadBreaking } from './renderLeadBreaking'
export { breakingTextOf } from './breakingModel'
