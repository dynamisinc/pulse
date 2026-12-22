/**
 * features/portal/modules/socialStream — story 10 (#774). Importing this barrel does
 * NOT register the modules; `register.ts` does.
 */

export { SocialStreamModule } from './SocialStreamModule'
export { TrendingModule } from './TrendingModule'
export { useSocialExcerpt } from './useSocialExcerpt'
export type { ExcerptStatus, SocialExcerpt } from './useSocialExcerpt'
