/**
 * features/news/home/OutletHome.tsx
 * ---------------------------------------------------------------------------
 * The outlet home page (news story 15; NWS-003, NWS-012, NWS-015, COR-053, NFR-001/002; D3-P1,
 * D3-P2): a scaled-down real news site under the outlet's masthead. Lead story, one block per
 * outlet category, and a "Latest" list; an optional 340px rail beside (>= 1024px) or below
 * (mobile) the main column.
 *
 * PRESENTATIONAL. It fetches nothing. The story-02 container owns `useContentList({ channel:
 * 'news', outlet })` and the stream merge, and hands this component:
 *   - `items`    the published list (the container never includes draft / scheduled / retracted;
 *                this component filters defensively anyway). A retracted story is removed from
 *                `items` by the container and disappears from every block at once.
 *   - `featured` optional: the `featured=true` result in PRT-004 order (top-ranked first)
 *   - `pending`  stories that arrived live and are NOT yet merged into `items`
 *   - callbacks  `onMergePending`, `onLoadMore`
 * Mount it inside the outlet's `OutletSkinScope` (it reads `useSkin()`), within the
 * participant route subtree. It renders the masthead (outlet name = the page's one `h1`) and the
 * page's `<main>`.
 *
 * LEAD (skin `layout.homeLead`, via `resolveLeadMode`): `video-lead` -> video thumbnail (never
 * autoplay) when the lead has a video hero, else `text-lead`; `text-lead` -> headline + dek;
 * `list-lead` -> a headline list, no hero; `clutter` -> honored only for the tabloid skin key
 * and only when a `clutterSlot` is injected (story 14), else `text-lead`.
 *
 * LIVE (NFR-002). New stories never jump the list under the reader: they wait in `pending`, a
 * fixed (out-of-flow) "N new stories" button merges them on activation, and the polite
 * `LiveRegionAnnouncer` says so at most once per 5 s. At scroll top they merge in place. "Latest"
 * draws at most a page of rows at a time ("Load more" reveals the next page, then asks the
 * container for the next cursor), and rows are memoized, so a burst of publishes stays cheap.
 *
 * XC-002: nothing distinguishes a Background item and nothing telemetry-derived is shown.
 * COR-053: times are drawn only by `ScenarioDateline`.
 *
 * World: participant. CSS modules over skin variables; no COBRA, no default MUI look.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  LiveRegionAnnouncer,
  useSkin,
  type ChannelContentSummaryDto,
  type OutletDto,
} from '@/features/channels'
import { OutletMasthead } from '../masthead/OutletMasthead'
import { LeadStory } from './LeadStory'
import { CategoryBlock } from './CategoryBlock'
import { Rail } from './Rail'
import { StoryList } from './StoryList'
import {
  LATEST_PAGE_SIZE,
  LIST_LEAD_LIMIT,
  isBreaking,
  resolveLeadMode,
  selectHomeContent,
  type HomeItem,
} from './homeModel'
import styles from './OutletHome.module.css'

/** Scrolled this close to the top counts as "at scroll top". */
const SCROLL_TOP_PX = 8

export interface OutletHomeProps {
  /** The outlet (F03 registry): name, tagline, logo, categories, slug. */
  readonly outlet: Pick<OutletDto, 'slug' | 'name' | 'tagline' | 'logo' | 'categories'>
  /** The published stories (any order; sorted newest-first here). */
  readonly items: readonly ChannelContentSummaryDto[]
  /** The `featured=true` result, top-ranked first (PRT-004). Omitted: first featured in `items`. */
  readonly featured?: readonly ChannelContentSummaryDto[]
  /** Live arrivals not yet merged into `items`. */
  readonly pending?: readonly ChannelContentSummaryDto[]
  /** Merge `pending` into `items` (called on activation, and in place at scroll top). */
  readonly onMergePending?: () => void
  /** The list has a next cursor. */
  readonly hasMore?: boolean
  readonly loadingMore?: boolean
  /** Fetch the next page (called once the rows already in hand are all showing). */
  readonly onLoadMore?: () => void
  /** The shared BreakingBanner (story 07), injected; called for a lead with `payload.breaking`. */
  readonly renderBreaking?: (lead: HomeItem) => ReactNode
  /** The Scoop's clutter modules (story 14), injected; honored only for the tabloid skin key. */
  readonly clutterSlot?: ReactNode
}

export function OutletHome({
  outlet,
  items,
  featured,
  pending = [],
  onMergePending,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  renderBreaking,
  clutterSlot,
}: OutletHomeProps) {
  const { tokens, skinKey } = useSkin()
  const { homeLead, rail } = tokens.layout
  const datelineFormat = tokens.dateline.format
  const hasClutterSlot = clutterSlot !== undefined && clutterSlot !== null && clutterSlot !== false

  // The lead is chosen before the mode is known (video needs the lead), then re-selected for a
  // list lead, which consumes several stories.
  const base = useMemo(
    () => selectHomeContent(items, { categories: outlet.categories, featured, leadCount: 1 }),
    [items, outlet.categories, featured],
  )
  const mode = resolveLeadMode({ homeLead, skinKey, lead: base.lead, hasClutterSlot })
  const content = useMemo(
    () => (mode === 'list-lead'
      ? selectHomeContent(items, {
        categories: outlet.categories,
        featured,
        leadCount: LIST_LEAD_LIMIT,
      })
      : base),
    [mode, base, items, outlet.categories, featured],
  )
  const { lead } = content

  const [visible, setVisible] = useState(LATEST_PAGE_SIZE)
  const latestShown = content.latest.slice(0, visible)
  const moreLocal = content.latest.length > visible
  const canLoadMore = moreLocal || hasMore

  const loadMore = () => {
    if (moreLocal) setVisible(v => v + LATEST_PAGE_SIZE)
    else onLoadMore?.()
  }

  // --- live arrivals (no jump under the reader) -------------------------------------------
  const mainRef = useRef<HTMLElement>(null)
  const [atTop, setAtTop] = useState(() => window.scrollY <= SCROLL_TOP_PX)
  useEffect(() => {
    const onScroll = () => setAtTop(window.scrollY <= SCROLL_TOP_PX)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  const mergeRef = useRef(onMergePending)
  useEffect(() => {
    mergeRef.current = onMergePending
  })
  const pendingCount = pending.length
  useEffect(() => {
    // At scroll top nothing is under the reader, so merge in place.
    if (atTop && pendingCount > 0) mergeRef.current?.()
  }, [atTop, pendingCount])

  const activateMerge = useCallback(() => {
    onMergePending?.()
    mainRef.current?.focus()
  }, [onMergePending])

  const latestHeadingId = useId()
  const leadHeadingId = useId()
  const empty = content.all.length === 0
  const railItems = useMemo(
    () => content.all.filter(item => item.id !== lead?.id),
    [content.all, lead],
  )

  return (
    <>
      <OutletMasthead outlet={outlet} nameAs="h1" current={{ kind: 'home' }} />
      <main
        ref={mainRef}
        tabIndex={-1}
        className={styles.page}
        data-testid="outlet-home"
        data-lead-mode={mode}
        data-rail={rail ? 'true' : 'false'}
      >
        <div className={styles.layout}>
          <div className={styles.primary}>
            {empty && (
              <section className={styles.empty} data-testid="home-empty">
                <p className={styles.emptyLine}>
                  {outlet.tagline?.trim() ? outlet.tagline.trim() : `Welcome to ${outlet.name}.`}
                </p>
                <p className={styles.emptyNote}>
                  {`There are no stories on ${outlet.name} just yet. Check back soon.`}
                </p>
              </section>
            )}

            {lead !== null && mode === 'list-lead' && (
              <section aria-labelledby={leadHeadingId} data-testid="lead-list">
                <h2 id={leadHeadingId} className={styles.sectionHeading}>Top stories</h2>
                <StoryList
                  items={content.leadItems}
                  datelineFormat={datelineFormat}
                  variant="headline"
                  aria-labelledby={leadHeadingId}
                />
              </section>
            )}

            {lead !== null && mode !== 'list-lead' && (
              <div className={styles.leadBlock}>
                {mode === 'clutter' && <div data-testid="clutter-slot">{clutterSlot}</div>}
                <LeadStory
                  item={lead}
                  variant={mode === 'video-lead' ? 'video' : 'text'}
                  datelineFormat={datelineFormat}
                  breaking={isBreaking(lead) ? renderBreaking?.(lead) : null}
                />
              </div>
            )}

            {content.categories.map(group => (
              <CategoryBlock
                key={group.category}
                outletSlug={outlet.slug}
                category={group.category}
                items={group.items}
                datelineFormat={datelineFormat}
              />
            ))}

            {content.latest.length > 0 && (
              <section aria-labelledby={latestHeadingId} data-testid="latest-section">
                <h2 id={latestHeadingId} className={styles.sectionHeading}>Latest</h2>
                <StoryList
                  items={latestShown}
                  datelineFormat={datelineFormat}
                  aria-labelledby={latestHeadingId}
                />
                {canLoadMore && (
                  <button
                    type="button"
                    className={styles.loadMore}
                    onClick={loadMore}
                    disabled={loadingMore}
                    aria-busy={loadingMore}
                  >
                    {loadingMore ? 'Loading…' : 'Load more'}
                  </button>
                )}
              </section>
            )}
          </div>
          {rail && <Rail items={railItems} datelineFormat={datelineFormat} />}
        </div>
      </main>

      <LiveRegionAnnouncer arrivals={pendingCount} />
      {pendingCount > 0 && !atTop && (
        <button
          type="button"
          className={styles.newStories}
          onClick={activateMerge}
          data-testid="new-stories"
        >
          {`${pendingCount} new ${pendingCount === 1 ? 'story' : 'stories'}`}
        </button>
      )}
    </>
  )
}
