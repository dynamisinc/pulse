/**
 * features/news/containers/OutletHomeContainer.tsx
 * ---------------------------------------------------------------------------
 * `/news/:outletSlug`: feeds `OutletHome` (story 15) from the foundation hooks (news-network 02;
 * NWS-003, NWS-015, XC-001/002, NFR-002). The outlet comes from the exercise's enabled outlets
 * (`useOutletLookup`); the stories from `useContentList({ channelId: 'news', outletSlug })`,
 * which already merges retractions, revisions and live publishes.
 *
 * What renders, and where:
 *  - outlet unknown / `news` disabled / the list's own 404: `ChannelNotFound`, OUTSIDE the
 *    outlet scope (it keeps the exercise brand and reads the same for every case; the
 *    container sets no title then, so it is `ChannelNotFound`'s own);
 *  - outlets or stories loading: the exercise-brand `NewsLoading` (no outlet skin before the
 *    stories settle, like every not-found path); outlets failed: `NewsError` (retry);
 *  - outlet known: `OutletSkinScope` around ONLY this subtree; a stories failure renders under
 *    the outlet's masthead (`OutletError`), never an empty home that says "no stories yet".
 *
 * OutletHome hand-off (its header comment): `pending` is stable and `onMergePending` idempotent
 * (`useHomeArrivals`); `onLoadMore` returns the fetch's promise; `renderBreaking` is
 * `renderLeadBreaking` (story 07: the shared `BreakingBanner` over the lead). It draws nothing
 * until list rows carry `payload.breaking = { text }`, which the wire does not do yet (README,
 * "Breaking on the home"); nothing is faked here. `featured` is deliberately NOT passed:
 * OutletHome falls back to the first featured row in `items` (README, "Featured"). `clutterSlot`
 * is story 14's.
 *
 * The component is keyed by outlet slug by its caller, so one outlet's "known" set and focus
 * state never carry to another.
 *
 * World: participant. No COBRA, no MUI.
 */

import {
  ChannelNotFound,
  OutletSkinScope,
  useContentList,
  type UseContentItemOptions,
} from '@/features/channels'
import { renderLeadBreaking } from '../breaking'
import { OutletHome } from '../home'
import { NewsError, NewsLoading, OutletError } from './NewsStates'
import { NewsPageTitle } from './NewsPageTitle'
import { useFocusOnSettle } from './newsPageContext'
import { useHomeArrivals } from './useHomeArrivals'
import { useOutletLookup } from './useOutletLookup'

export interface OutletHomeContainerProps {
  readonly outletSlug: string
  /** Test seam: an injected stream connection (stable identity). */
  readonly stream?: UseContentItemOptions['stream']
}

export function OutletHomeContainer({ outletSlug, stream }: OutletHomeContainerProps) {
  const lookup = useOutletLookup(outletSlug)
  const list = useContentList({ channelId: 'news', outletSlug }, { stream })
  const arrivals = useHomeArrivals(list.items, list.status === 'ready', list.stream.clearNewItems)

  const notFound = lookup.kind === 'not-found' || list.status === 'not-found'
  const settled = notFound || lookup.kind === 'error' || (lookup.kind === 'ready' && list.status !== 'loading')
  useFocusOnSettle(settled)

  if (notFound) return <ChannelNotFound />
  // Neutral loading until the outlet AND its list settle (same look as every not-found path).
  // The lookup's error is checked BEFORE the list's loading state (as `ArticleContainer` does):
  // otherwise a failed outlet list with a slow stories read shows loading, then swaps focus away.
  if (lookup.kind === 'loading') return <NewsLoading />
  if (lookup.kind === 'error') return <NewsError onRetry={lookup.retry} />
  if (list.status === 'loading') return <NewsLoading />

  const { outlet } = lookup
  return (
    <OutletSkinScope outlet={outlet}>
      {list.status === 'error' && (
        <OutletError outlet={outlet} onRetry={() => void list.refetch()} />
      )}
      {list.status === 'ready' && (
        <>
          <NewsPageTitle title={outlet.name} />
          <OutletHome
            outlet={outlet}
            items={arrivals.shown}
            pending={arrivals.pending}
            onMergePending={arrivals.mergePending}
            hasMore={list.hasNextPage}
            loadingMore={list.isFetchingNextPage}
            onLoadMore={list.fetchNextPage}
            renderBreaking={renderLeadBreaking}
          />
        </>
      )}
    </OutletSkinScope>
  )
}
