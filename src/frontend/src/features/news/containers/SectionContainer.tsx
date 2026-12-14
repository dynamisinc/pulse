/**
 * features/news/containers/SectionContainer.tsx
 * ---------------------------------------------------------------------------
 * `/news/:outletSlug/section/:category`: feeds `SectionPage` (story 16) from the foundation hooks
 * (NWS-001, NWS-003, XC-001/002, NFR-002). It follows `OutletHomeContainer` step for step: the
 * outlet from the exercise's enabled outlets (`useOutletLookup`), the stories from
 * `useContentList({ channelId: 'news', outletSlug, category })`, live arrivals through
 * `useHomeArrivals`, the neutral `NewsLoading` until both settle, `NewsPageTitle` in found states
 * only, and `useFocusOnSettle` to the page `h1`.
 *
 * THE SECTION. `:category` (decoded by the router) is resolved against the outlet's CONFIGURED
 * categories by `resolveSectionCategory` (trimmed, exact match first, else case-insensitive; see
 * `section/sectionModel.ts`). The page, the nav's current entry and the list filter all use the
 * outlet's own spelling.
 *
 * What renders, and where:
 *  - outlet unknown / `news` disabled / the list's own 404 / a section the outlet does not
 *    configure: the bare `ChannelNotFound`, OUTSIDE any outlet scope, no title of ours: the same
 *    DOM, title and focus as every other not-found;
 *  - outlets or stories loading: the exercise-brand `NewsLoading`; outlets failed: `NewsError`;
 *  - outlet and section known: `OutletSkinScope` around this subtree; a stories failure renders
 *    `OutletError` under the masthead with this section still marked; a section with no stories
 *    is a found page with an empty state.
 *
 * BEFORE THE OUTLET RESOLVES the list is requested with the trimmed param (the server's and the
 * stream merge's category match is case-insensitive, so this is normally the same key the
 * resolved name gives and the read runs in parallel with the outlet list). When the URL's case
 * differs from the outlet's spelling the key changes once the outlet lands; the arrivals
 * baseline is only taken from the list of the RESOLVED key (`ready` below), so rows of the
 * second read are never counted as live arrivals.
 *
 * Keyed by its caller on exercise id, outlet slug and section, so one section's "known" set,
 * paging and focus state never carry to another (or to another exercise).
 *
 * World: participant. No COBRA, no MUI.
 */

import {
  ChannelNotFound,
  OutletSkinScope,
  useContentList,
  type UseContentItemOptions,
} from '@/features/channels'
import { SectionPage, resolveSectionCategory, sectionTitle } from '../section'
import { NewsError, NewsLoading, OutletError } from './NewsStates'
import { NewsPageTitle } from './NewsPageTitle'
import { useFocusOnSettle } from './newsPageContext'
import { useHomeArrivals } from './useHomeArrivals'
import { useOutletLookup } from './useOutletLookup'

export interface SectionContainerProps {
  readonly outletSlug: string
  /** The route's `:category` param, already decoded by the router. */
  readonly section: string
  /** Test seam: an injected stream connection (stable identity). */
  readonly stream?: UseContentItemOptions['stream']
}

export function SectionContainer({ outletSlug, section, stream }: SectionContainerProps) {
  const lookup = useOutletLookup(outletSlug)
  const category = lookup.kind === 'ready'
    ? resolveSectionCategory(lookup.outlet.categories, section)
    : null
  const list = useContentList(
    { channelId: 'news', outletSlug, category: category ?? section.trim() },
    { stream },
  )
  const ready = category !== null && list.status === 'ready'
  const arrivals = useHomeArrivals(list.items, ready, list.stream.clearNewItems)

  const notFound = lookup.kind === 'not-found'
    || (lookup.kind === 'ready' && category === null)
    || list.status === 'not-found'
  const settled = notFound || lookup.kind === 'error' || (lookup.kind === 'ready' && list.status !== 'loading')
  useFocusOnSettle(settled)

  if (notFound) return <ChannelNotFound />
  // Same order as OutletHomeContainer: the lookup's error before the list's loading state.
  if (lookup.kind === 'loading') return <NewsLoading />
  if (lookup.kind === 'error') return <NewsError onRetry={lookup.retry} />
  if (list.status === 'loading' || category === null) return <NewsLoading />

  const { outlet } = lookup
  return (
    <OutletSkinScope outlet={outlet}>
      {list.status === 'error' && (
        <OutletError
          outlet={outlet}
          current={{ kind: 'section', category }}
          onRetry={() => void list.refetch()}
        />
      )}
      {list.status === 'ready' && (
        <>
          <NewsPageTitle title={sectionTitle(category, outlet.name)} />
          <SectionPage
            outlet={outlet}
            category={category}
            items={arrivals.shown}
            pending={arrivals.pending}
            onMergePending={arrivals.mergePending}
            hasMore={list.hasNextPage}
            loadingMore={list.isFetchingNextPage}
            onLoadMore={list.fetchNextPage}
          />
        </>
      )}
    </OutletSkinScope>
  )
}
