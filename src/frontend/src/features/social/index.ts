/**
 * features/social — public barrel (Pulse "Social" participant surface, D1).
 *
 * Grows incrementally as each Posts-feature story lands. Wave S1:
 * - story 02 (rendering & identity): the keystone `<PostCard>` plus the two
 *   cross-surface primitives `<VerifiedMark>` (fixed seal-blue seal, R-001) and
 *   `<Avatar>` (R-004 interim duotone-silhouette/monogram treatment).
 * - story 03 (provenance & telemetry): the `Post` model + `postService` seam.
 *
 * Consumers (feeds, threads, profiles, search, amplification, later stories)
 * import from `@/features/social`.
 *
 * World: participant (Pulse skin) — never COBRA, never themed MUI.
 *
 * Type-note: `PostCounts` (reply/repost/like/share) is the single shared shape
 * for the engagement row; it is exported here from the post model
 * (`types/post`, story 03, the model owner). `<PostCard>`'s participant-safe
 * `PostView` uses a structurally-identical local shape today; the feed story
 * (Wave S2) converges the two when it wires `postService` output into the card.
 */

// --- story 02: rendering & author identity (presentational) ---
export { PostCard } from './components/PostCard'
export type { PostCardProps, PostView, PostMediaView, PostLinkPreviewView } from './components/PostCard'
// demo-polish F0: the card is decomposed into parts under `components/post/`
// (`PostCard.tsx` is a re-export shim). Wave-2 stories import the part they own by
// path; this barrel was FROZEN after F0 (implementation.md §4.3). Channels-foundation
// 21 lifted the freeze for its ADDITIVE exports only (the block at the end).

export { VerifiedMark } from './components/VerifiedMark'
export type { VerifiedMarkProps } from './components/VerifiedMark'

export { Avatar } from './components/Avatar'
export type { AvatarProps, AvatarPersona } from './components/Avatar'

// --- story 03: post model + provenance + telemetry (model/service) ---
export type {
  Post,
  PostOrigin,
  PostMedia,
  PostInReplyTo,
  PostViewerState,
  PostLinkPreview,
  PostCounts,
  ParticipantPostView,
  // contract v2 write side + shared staff/participant pure data (F0)
  CreatePostMedia,
  EngagementBaseline,
  StaffPostView,
  CreatedPostView,
  ReplyTarget,
} from './types/post'

export {
  createPost,
  toParticipantView,
  originConsoleLabel,
  listPosts,
} from './services/postService'
export type { CreatePostInput } from './services/postService'

// --- Wave S2: the first participant surface (feed + composer + threads) ---
// feeds-discovery/01 — the All Posts feed (the default landing surface).
export { Feed } from './pages/Feed'
export type { FeedProps } from './pages/Feed'
export { useFeed } from './hooks/useFeed'
export type { UseFeedResult } from './hooks/useFeed'

// posts/01 — the inline composer.
export { Composer } from './components/Composer'
export type { ComposerProps } from './components/Composer'
export { useComposePost } from './hooks/useComposePost'

// threads-replies/01 — the flattened thread view.
export { ThreadView } from './components/ThreadView'
export type { ThreadViewProps } from './components/ThreadView'
export { useThread } from './hooks/useThread'

// The channel composition mounted as the shell's default participant channel.
export { SocialChannel } from './SocialChannel'

// --- profiles-social-graph/05: audience magnitude & the follower affordance ---
// `audience.ts` is the SINGLE SOURCE of the SOC-054 reach/velocity formula —
// imported by E8 (ADP-004 spread velocity) and E10 (EVL-012 reach/impressions)
// as well as this surface. Never fork the math into another feature.
export {
  AUDIENCE_REACH_MODEL,
  audienceReach,
  displayedFollowerCount,
  formatMagnitude,
  safeCount,
  spokenMagnitude,
} from './services/audience'
export type { AudienceReachInput, AudienceReachResult } from './services/audience'

// The follower list: real follow edges + "…and ~N others" — never fabricated rows.
export { FollowerList } from './components/FollowerList'
export type { FollowerListProps, FollowerEdge } from './components/FollowerList'

// --- profiles-social-graph/04: "Who to follow" — no authority chrome, ever ---
// The E7 CTL-021 controller lever that adjusts suggestions LIVE is Not Started
// and out of scope here (see WhoToFollow.tsx's module header): this is the
// planner-seeded read half only.
export { WhoToFollow } from './components/WhoToFollow'
export type { WhoToFollowProps } from './components/WhoToFollow'
export { useWhoToFollow } from './hooks/useWhoToFollow'
export type { UseWhoToFollowResult } from './hooks/useWhoToFollow'
export { resolveSuggestedFollowIds } from './services/whoToFollowService'

// --- channels-foundation 21: what other channels consume (additive; R-S1, FU-5, FU-6a) ---
// The portal (Social Stream / Trending / kiosk slide) and news (embedded post, share to
// Pulse) import these from here, never by deep path. Each is the SAME binding as its
// module's own export. Read-only `<PostCard>` is the `readOnly` prop on the card above.
export { useTrending } from './explore/useTrending'
export type { UseTrendingResult, TrendingTopic } from './explore/useTrending'
export { SocialBrandScope } from './theme/SocialBrandScope'
export type { SocialBrandScopeProps } from './theme/SocialBrandScope'
export { socialPaths, socialPostPath, socialProfilePath } from './layout/socialNavigation'
export { useRecentPublicPosts } from './hooks/useRecentPublicPosts'
export type {
  UseRecentPublicPostsOptions,
  UseRecentPublicPostsResult,
} from './hooks/useRecentPublicPosts'
export { usePostById } from './hooks/usePostById'
export type { UsePostByIdResult } from './hooks/usePostById'
export { useComposeWithLink } from './hooks/useComposeWithLink'
export type { UseComposeWithLinkResult } from './hooks/useComposeWithLink'
// news-network 06 (additive): the ONE ParticipantPostView + persona -> PostView mapping, so an
// embedded post (`usePostById` answer + its author) reaches `<PostCard>` without a fork.
export { toPostView } from './services/feedService'
// exercise-portal 10 (additive): the taken-down ids, so a slice a channel holds drops one at once.
export { useRemovedPostIds } from './hooks/useRemovedPostIds'
// exercise-portal 10 (additive): takedowns no push reported (a connection gap, no hub).
export { useUnlistedPostIds, UNLISTED_RECHECK_MS } from './hooks/useUnlistedPostIds'
export { useRemovedOnlyHashtags } from './hooks/useRemovedOnlyHashtags'
