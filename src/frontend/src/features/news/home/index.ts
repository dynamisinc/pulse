/**
 * features/news/home — the outlet home page (news story 15). `StoryList`, `StoryRow` and
 * `LeadStory` are exported for the section pages (story 16).
 *
 * HANDOFF (story 02 container): pass `HomeItem[]` (the wire summary + optional `payload`). The
 * summary has no `payload`, so a breaking lead needs rows that carry `payload.breaking`.
 */

export { OutletHome } from './OutletHome'
export type { OutletHomeProps } from './OutletHome'
export { LeadStory } from './LeadStory'
export type { LeadStoryProps } from './LeadStory'
export { StoryList } from './StoryList'
export type { StoryListProps } from './StoryList'
export { StoryRow } from './StoryRow'
export type { StoryRowProps } from './StoryRow'
export { CategoryBlock } from './CategoryBlock'
export type { CategoryBlockProps } from './CategoryBlock'
export { Rail } from './Rail'
export type { RailProps } from './Rail'
export { publishedNewestFirst, resolveLeadMode, selectHomeContent } from './homeModel'
export type { HomeItem } from './homeModel'
