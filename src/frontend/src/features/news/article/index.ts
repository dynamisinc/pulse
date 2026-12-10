/**
 * features/news/article: the article page, its grid, head block and states (news-network 04).
 * Story 02's container mounts `ArticlePage` inside the outlet's `OutletSkinScope`.
 */

export { ARTICLE_MAIN_ID, ArticlePage } from './ArticlePage'
export type { ArticlePageProps } from './ArticlePage'
export { ArticleGrid } from './ArticleGrid'
export type { ArticleGridProps } from './ArticleGrid'
export { SlotBoundary } from './SlotBoundary'
export { HeadBlock } from './HeadBlock'
export type { HeadBlockProps } from './HeadBlock'
export type {
  ArticleSlotComponent,
  ArticleSlotProps,
  ArticleViewTelemetryHook,
  TombstoneSlotComponent,
  TombstoneSlotProps,
} from './articleTypes'
export { ArticleError, ArticleSkeleton, ArticleUnavailable } from './states'
