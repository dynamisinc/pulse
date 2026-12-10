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
 *    permalink and has no `placeholderData`, so a new slug reads as `loading` (the skeleton),
 *    and the page is keyed by the permalink as well;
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
import { useFocusOnSettle, useNewsPageTitle } from './newsPageContext'
import { useOutletLookup } from './useOutletLookup'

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
  useNewsPageTitle(read.status === 'found' && read.item !== undefined ? read.item.headline : null)
  useFocusOnSettle(settled)

  if (notFound) return <ChannelNotFound />
  if (lookup.kind === 'loading') return <NewsLoading />
  if (lookup.kind === 'error') return <NewsError onRetry={lookup.retry} />

  const { outlet } = lookup
  return (
    <OutletSkinScope outlet={outlet}>
      <ArticlePage
        key={`${outletSlug}/${contentSlug}`}
        outlet={outlet}
        item={read.item ?? read.tombstone}
        isLoading={read.status === 'loading'}
        isError={read.status === 'error'}
        onRetry={() => void read.refetch()}
        hero={HeroSlot}
        useViewTelemetry={useViewTelemetry}
      />
    </OutletSkinScope>
  )
}
