/**
 * features/news/containers/ArticleContainer.tsx
 * ---------------------------------------------------------------------------
 * `/news/:outletSlug/:contentSlug`: feeds `ArticlePage` (story 04) from `useContentItem` (news-
 * network 02; NWS-011, XC-001/002, XC-010, COR-053). It also hosts the permalink: a shared link
 * opened cold renders under the outlet's brand once the outlet list and the item have loaded.
 *
 * The ONE not-found. Unknown outlet, unknown article, a draft or scheduled item, another
 * exercise's item and a disabled `news` channel all render `ChannelNotFound` (the same
 * component, outside the outlet scope, so the exercise brand and identical markup). A retracted
 * item is not a not-found: it is the page's "no longer available" state (XC-010).
 *
 * CONTAINER OBLIGATIONS (`article/README.md`):
 *  - never a previous item under a different permalink: `useContentItem` is keyed by the
 *    permalink and has no `placeholderData`, so a new slug reads as `loading` (the neutral
 *    loading state), and the page is keyed by the permalink as well;
 *
 * LOADING (trade-off, XC-001/002). Until the item read settles the container shows the neutral
 * `NewsLoading`, never the outlet-skinned skeleton: otherwise an unknown article in a KNOWN
 * outlet would flash the outlet's skin first and an unknown outlet would not. The cost is that a
 * found article no longer swaps in over `ArticleSkeleton`'s reserved head height (the brand
 * loading state is shorter) and the page changes from the exercise brand to the outlet's skin
 * when it lands. `ArticlePage`'s own skeleton is therefore unused by this mount.
 *  - the telemetry hook is a stable module-level function and the real
 *    `useContentViewTelemetry` guards its own cleanup; the route boundary (`NewsChannel`) is the
 *    last line if a slot's or an injected hook's cleanup throws anyway.
 *
 * SLOTS. Wired: `hero` (story 05's `HeroSlot`, no play-progress telemetry: story 19). Left unset
 * because their stories are not built: `breaking` (07), `correction` and `tombstone` (08),
 * `share` and `footer` (09), `rail`. The page shows its own minimal "no longer available" for a
 * tombstone until 08.
 *
 * World: participant. No COBRA, no MUI.
 */

import {
  ChannelNotFound,
  OutletSkinScope,
  useContentItem,
  useContentViewTelemetry,
  type ChannelContentDto,
  type UseContentItemOptions,
} from '@/features/channels'
import { ArticlePage, type ArticleViewTelemetryHook } from '../article'
import { HeroSlot } from '../hero'
import { NewsError, NewsLoading } from './NewsStates'
import { NewsPageTitle } from './NewsPageTitle'
import { useFocusOnSettle } from './newsPageContext'
import { useOutletLookup } from './useOutletLookup'
import { useQuietRevisedTitle } from './useQuietRevisedTitle'
import {
  CorrectionSlot,
  RetractedTombstone,
  RevisionsSettledProvider,
  useSettledSinceMount,
} from '../revisions'

/** Foundation 15's view telemetry as the page's injected hook (module level: a stable identity). */
function useNewsArticleView(item: ChannelContentDto): void {
  useContentViewTelemetry(item)
}

export interface ArticleContainerProps {
  readonly outletSlug: string
  readonly contentSlug: string
  /** Test seam: an injected stream connection (stable identity). */
  readonly stream?: UseContentItemOptions['stream']
  /** Test seam: replaces the view-telemetry hook (stable identity). */
  readonly useViewTelemetry?: ArticleViewTelemetryHook
}

export function ArticleContainer({
  outletSlug,
  contentSlug,
  stream,
  useViewTelemetry = useNewsArticleView,
}: ArticleContainerProps) {
  const lookup = useOutletLookup(outletSlug)
  const read = useContentItem('news', outletSlug, contentSlug, { stream })

  const notFound = lookup.kind === 'not-found' || read.status === 'not-found'
  const settled = notFound || lookup.kind === 'error' || (lookup.kind === 'ready' && read.status !== 'loading')
  useFocusOnSettle(settled)
  const quietTitle = useQuietRevisedTitle(read.status)
  const settledSinceMount = useSettledSinceMount(read.isFetching)

  if (notFound) return <ChannelNotFound />
  // Neutral loading (outside any outlet scope) until BOTH the outlet and the item settle, so an
  // unknown article in a known outlet is indistinguishable from an unknown outlet while it
  // resolves (no outlet skin, no skeleton, before the not-found).
  if (lookup.kind === 'loading' || (lookup.kind === 'ready' && read.status === 'loading')) {
    return <NewsLoading />
  }
  if (lookup.kind === 'error') return <NewsError onRetry={lookup.retry} />

  const { outlet } = lookup
  const title = read.item !== undefined
    ? read.item.headline
    : read.tombstone !== undefined ? 'This story is no longer available' : outlet.name
  return (
    <OutletSkinScope outlet={outlet}>
      <NewsPageTitle title={title} silent={quietTitle} />
      <RevisionsSettledProvider settled={settledSinceMount}>
        <ArticlePage
          key={`${outletSlug}/${contentSlug}`}
          outlet={outlet}
          item={read.item ?? read.tombstone}
          isError={read.status === 'error'}
          onRetry={() => void read.refetch()}
          hero={HeroSlot}
          useViewTelemetry={useViewTelemetry}
          correction={CorrectionSlot}
          tombstone={RetractedTombstone}
        />
      </RevisionsSettledProvider>
    </OutletSkinScope>
  )
}
