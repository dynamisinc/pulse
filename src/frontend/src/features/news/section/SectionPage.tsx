/**
 * features/news/section/SectionPage.tsx
 * ---------------------------------------------------------------------------
 * One outlet section (category) page (news story 16; NWS-001, NWS-003, COR-053, NFR-001/002;
 * D3-P1, D3-P2): the outlet's masthead with this section marked current in its nav, the section
 * name as the page's one `h1`, and the category's published stories newest-first as the home's
 * shared `StoryRow`s, a page at a time, with "Load more".
 *
 * The SAME rendering system as the home (story 15), with a filter, not a new layout: the list is
 * the home's `StoryList`, the order is `publishedNewestFirst`, the bounded "Load more" is
 * `useLoadMoreReveal` and live arrivals are `useLiveMerge`, and the canvas, well, headings and
 * buttons are the home's own CSS module classes. One column at every width (no lead, no
 * category blocks, no rail: a section page is a list).
 *
 * PRESENTATIONAL. It fetches nothing. The container (`SectionContainer`) owns
 * `useContentList({ outletSlug, category })`, resolves the category against the outlet's
 * configured set and hands this component the outlet's OWN spelling of it, plus:
 *   - `items`    the published list (filtered again here, defensively, by state and category);
 *   - `pending`  live arrivals not yet merged (STABLE identity; `useHomeArrivals`);
 *   - callbacks  `onMergePending` (idempotent), `onLoadMore` (returns the fetch promise).
 * Mount it inside the outlet's `OutletSkinScope` (it reads `useSkin()`).
 *
 * LIVE (NFR-002): a story never jumps the list under the reader. At scroll top pending stories
 * merge in place; scrolled away they wait behind a fixed "N new stories" button that comes first
 * in DOM order; the polite `LiveRegionAnnouncer` speaks at most once per 5 s.
 *
 * EMPTY: a configured section with no stories yet is a found page with an in-fiction empty state
 * in the outlet's voice (an unknown section never reaches this component: it is the not-found).
 *
 * XC-002: nothing distinguishes a Background item; nothing telemetry-derived is shown.
 * COR-053: times are drawn only by `ScenarioDateline` (inside `StoryRow`).
 *
 * World: participant. CSS modules over skin variables; no COBRA, no MUI.
 */

import { useId, useMemo, useRef } from 'react'
import { LiveRegionAnnouncer, useSkin, type OutletDto } from '@/features/channels'
import { OutletMasthead } from '../masthead/OutletMasthead'
import { LATEST_PAGE_SIZE, StoryList, useLiveMerge, useLoadMoreReveal, type HomeItem } from '../home'
import homeStyles from '../home/OutletHome.module.css'
import { selectSectionStories } from './sectionModel'
import styles from './SectionPage.module.css'

const NO_PENDING: readonly HomeItem[] = []

export interface SectionPageProps {
  /** The outlet (F03 registry): name, tagline, logo, categories, slug. */
  readonly outlet: Pick<OutletDto, 'slug' | 'name' | 'tagline' | 'logo' | 'categories'>
  /** The section: the outlet's OWN spelling of one of `outlet.categories`. */
  readonly category: string
  /** The published stories of this section (any order; sorted newest-first here). */
  readonly items: readonly HomeItem[]
  /** Live arrivals not yet merged into `items`. */
  readonly pending?: readonly HomeItem[]
  /** Merge `pending` into `items` (on activation, and in place at scroll top). */
  readonly onMergePending?: () => void
  /** The list has a next cursor. */
  readonly hasMore?: boolean
  readonly loadingMore?: boolean
  /** Fetch the next page. Must RETURN A PROMISE (settling releases the button). */
  readonly onLoadMore?: () => void | Promise<unknown>
}

export function SectionPage({
  outlet,
  category,
  items,
  pending = NO_PENDING,
  onMergePending,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: SectionPageProps) {
  const { tokens } = useSkin()
  const datelineFormat = tokens.dateline.format
  const stories = useMemo(() => selectSectionStories(items, category), [items, category])

  const listRef = useRef<HTMLElement>(null)
  const paging = useLoadMoreReveal({
    rows: stories,
    items,
    resetKey: `${outlet.slug}/${category}`,
    pageSize: LATEST_PAGE_SIZE,
    hasMore,
    loadingMore,
    onLoadMore,
    listRef,
  })

  const mainRef = useRef<HTMLElement>(null)
  const listHeadingRef = useRef<HTMLHeadingElement>(null)
  const pendingCount = pending.length
  const live = useLiveMerge({
    pending,
    onMergePending,
    onBeforeMerge: paging.cancelIntent,
    focusTarget: () => listHeadingRef.current ?? mainRef.current,
  })

  const listHeadingId = useId()
  // With a cursor still to follow the section is not known to be empty: offer Load more instead.
  const empty = stories.length === 0 && !paging.canLoadMore

  return (
    <>
      <OutletMasthead outlet={outlet} current={{ kind: 'section', category }} />
      <LiveRegionAnnouncer arrivals={pendingCount} />
      {live.showButton && (
        <button
          type="button"
          className={homeStyles.newStories}
          onClick={live.activateMerge}
          data-testid="new-stories"
        >
          {`${pendingCount} new ${pendingCount === 1 ? 'story' : 'stories'}`}
        </button>
      )}
      <div className={homeStyles.canvas}>
        <div className={homeStyles.layout} data-testid="section-page" data-rail="false">
          <main ref={mainRef} tabIndex={-1} className={homeStyles.page} data-testid="section-main">
            <h1 className={styles.title}>{category}</h1>
            {empty
              ? (
                <section className={homeStyles.empty} data-testid="section-empty">
                  {/* Per-skin empty-state copy (the outlet's own voice) is a follow-up. */}
                  <p className={homeStyles.emptyNote}>
                    {`There are no ${category} stories on ${outlet.name} just yet. Check back soon.`}
                  </p>
                </section>
              )
              : (
                <section ref={listRef} aria-labelledby={listHeadingId} data-testid="section-list">
                  <h2
                    id={listHeadingId}
                    ref={listHeadingRef}
                    tabIndex={-1}
                    className={homeStyles.sectionHeading}
                  >
                    Latest
                  </h2>
                  <StoryList
                    items={paging.shown}
                    datelineFormat={datelineFormat}
                    aria-labelledby={listHeadingId}
                  />
                  {paging.canLoadMore && (
                    <button
                      type="button"
                      className={homeStyles.loadMore}
                      onClick={paging.loadMore}
                      disabled={loadingMore}
                      aria-busy={loadingMore}
                    >
                      {loadingMore ? 'Loading…' : 'Load more'}
                    </button>
                  )}
                </section>
              )}
          </main>
        </div>
      </div>
    </>
  )
}
