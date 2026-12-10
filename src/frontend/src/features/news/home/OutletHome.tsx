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
 * TYPES (handoff to the story-02 container): `items` / `featured` / `pending` are `HomeItem[]`,
 * the wire summary plus an optional `payload`. The summary alone has no `payload`, so BREAKING
 * on the lead only works if the container passes rows that include `payload.breaking`.
 *
 * HANDOFF (story 02): the home resets its "Load more" page count when `outlet.slug` changes; still
 * remount (`key={outlet.slug}`) if the container wants the scroll and focus state reset too.
 *
 * HANDOFF (story 02), continued: pass a STABLE `pending` array (memoized, not a fresh array per
 * render), and make `onMergePending` idempotent and clear `pending` synchronously; otherwise the
 * at-top merge effect re-fires. `onLoadMore` must return a promise or toggle `loadingMore`, or a
 * failed fetch leaves "Load more" dead until `items` / `hasMore` change.
 *
 * DE-DUPLICATION: see `homeModel.ts` (lead items never repeat; Latest is everything else; the rail
 * shows only what no category block shows).
 *
 * LAYOUT: `<main>` (lead, blocks, Latest) and the rail `<aside>` are SIBLINGS in a grid, so the
 * aside is a top-level landmark; the rail follows main in the DOM, which folds it below on mobile.
 *
 * LIVE (NFR-002). New stories never jump the list under the reader: they wait in `pending`, a
 * fixed (out-of-flow) "N new stories" button merges them on activation, and the polite
 * `LiveRegionAnnouncer` says so at most once per 5 s. The button comes BEFORE the stories in DOM
 * order (still position:fixed), so keyboard users reach it first; activating it scrolls to the top
 * and focuses the lead (or Latest) heading. At scroll top they merge in place. "Latest"
 * draws at most a page of rows at a time ("Load more" reveals the next page, then asks the
 * container for the next cursor), and rows are memoized, so a burst of publishes stays cheap.
 *
 * XC-002: nothing distinguishes a Background item and nothing telemetry-derived is shown.
 * COR-053: times are drawn only by `ScenarioDateline`.
 *
 * World: participant. CSS modules over skin variables; no COBRA, no default MUI look.
 */

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { LiveRegionAnnouncer, useSkin, type OutletDto } from '@/features/channels'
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

const NO_PENDING: readonly HomeItem[] = []

/** Scrolled this close to the top counts as "at scroll top". */
const SCROLL_TOP_PX = 8

export interface OutletHomeProps {
  /** The outlet (F03 registry): name, tagline, logo, categories, slug. */
  readonly outlet: Pick<OutletDto, 'slug' | 'name' | 'tagline' | 'logo' | 'categories'>
  /** The published stories (any order; sorted newest-first here). Add `payload` for breaking. */
  readonly items: readonly HomeItem[]
  /** The `featured=true` result, top-ranked first (PRT-004). Omitted: first featured in `items`. */
  readonly featured?: readonly HomeItem[]
  /** Live arrivals not yet merged into `items`. */
  readonly pending?: readonly HomeItem[]
  /** Merge `pending` into `items` (called on activation, and in place at scroll top). */
  readonly onMergePending?: () => void
  /** The list has a next cursor. */
  readonly hasMore?: boolean
  readonly loadingMore?: boolean
  /**
   * Fetch the next page (called once the rows already in hand are all showing). The container
   * must either RETURN A PROMISE (settling releases the button) or toggle `loadingMore`.
   */
  readonly onLoadMore?: () => void | Promise<unknown>
  /** The shared BreakingBanner (story 07), injected; called for a lead with `payload.breaking`. */
  readonly renderBreaking?: (lead: HomeItem) => ReactNode
  /** The Scoop's clutter modules (story 14), injected; honored only for the tabloid skin key. */
  readonly clutterSlot?: ReactNode
}

export function OutletHome({
  outlet,
  items,
  featured,
  pending = NO_PENDING,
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
  // A reused component (route change between outlets) starts the new outlet at one page.
  const [shownSlug, setShownSlug] = useState(outlet.slug)
  if (shownSlug !== outlet.slug) {
    setShownSlug(outlet.slug)
    setVisible(LATEST_PAGE_SIZE)
  }
  const latestShown = content.latest.slice(0, visible)
  const moreLocal = content.latest.length > visible
  const canLoadMore = moreLocal || hasMore

  const latestRef = useRef<HTMLElement>(null)
  // What the last Load more click is waiting for. `index` is the first row it should reveal;
  // `fetch` is true while a container fetch is still outstanding (`base` = Latest length then).
  // It is cleared by: the slug changing, a pending merge (a live reveal must not steal focus),
  // and a fetch that settles without growth.
  const intentRef = useRef<{ index: number, base: number, fetch: boolean } | null>(null)
  // One fetch per click until the items / cursor / loading flag change, or the promise settles.
  const fetchRequestedRef = useRef(false)
  const latestLen = content.latest.length
  const latestLenRef = useRef(latestLen)
  useEffect(() => {
    latestLenRef.current = latestLen
  })

  useEffect(() => {
    // A different outlet: drop any armed intent and release the fetch guard.
    intentRef.current = null
    fetchRequestedRef.current = false
  }, [outlet.slug])

  useEffect(() => {
    fetchRequestedRef.current = false
  }, [items, hasMore, loadingMore])

  // The fetch this click asked for delivered rows: open room for them (and arm the focus).
  useEffect(() => {
    const intent = intentRef.current
    if (intent !== null && intent.fetch && latestLen > intent.base) {
      intent.fetch = false
      setVisible(v => Math.max(v, intent.index + LATEST_PAGE_SIZE))
    }
  }, [latestLen])

  // A fetch that finished loading with no new rows leaves nothing to focus.
  const wasLoadingRef = useRef(loadingMore)
  useEffect(() => {
    const intent = intentRef.current
    if (wasLoadingRef.current && !loadingMore && intent !== null && intent.fetch
      && latestLenRef.current <= intent.base) {
      intentRef.current = null
    }
    wasLoadingRef.current = loadingMore
  }, [loadingMore])

  const loadMore = () => {
    if (fetchRequestedRef.current) return
    const index = latestShown.length
    if (moreLocal) {
      // Rows already in hand: reveal the next page now and focus its first row.
      intentRef.current = { index, base: latestLen, fetch: false }
      setVisible(v => v + LATEST_PAGE_SIZE)
      return
    }
    // Fetch-backed: `visible` only grows if rows actually arrive (see the effect above).
    const intent = { index, base: latestLen, fetch: true }
    intentRef.current = intent
    fetchRequestedRef.current = true
    const result = onLoadMore?.()
    if (result instanceof Promise) {
      const settle = () => {
        fetchRequestedRef.current = false
        // Rows may land a render after the promise settles: judge "no growth" a tick later.
        setTimeout(() => {
          if (intentRef.current === intent && intent.fetch && latestLenRef.current <= intent.base) {
            intentRef.current = null
          }
        }, 0)
      }
      result.then(settle, settle)
    }
  }

  const shownCount = latestShown.length
  useEffect(() => {
    const intent = intentRef.current
    if (intent === null || intent.fetch || shownCount <= intent.index) return
    intentRef.current = null
    // The Load more button may have unmounted while focused: land on the first new row instead.
    latestRef.current?.querySelectorAll<HTMLElement>('ul > li h3 a')[intent.index]
      ?.focus({ preventScroll: false })
  }, [shownCount])

  // --- live arrivals (no jump under the reader) -------------------------------------------
  const mainRef = useRef<HTMLElement>(null)
  const leadHeadingRef = useRef<HTMLHeadingElement>(null)
  const listHeadingRef = useRef<HTMLHeadingElement>(null)
  const latestHeadingRef = useRef<HTMLHeadingElement>(null)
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
    if (atTop && pending.length > 0) {
      intentRef.current = null // a live reveal must not satisfy a Load more focus intent
      mergeRef.current?.()
    }
    // Identity, not length: a merge plus a new arrival in one batch keeps the same length.
  }, [atTop, pending])

  const activateMerge = () => {
    intentRef.current = null
    onMergePending?.()
    // Take the reader to the stories they asked for: top of the page, then a named heading.
    window.scrollTo({ top: 0 })
    const target = leadHeadingRef.current ?? listHeadingRef.current ?? latestHeadingRef.current
      ?? mainRef.current
    target?.focus({ preventScroll: true })
  }

  const latestHeadingId = useId()
  const leadHeadingId = useId()
  const empty = content.all.length === 0
  const showRail = rail && content.rail.length > 0
  const breaking = lead !== null && isBreaking(lead) ? renderBreaking?.(lead) : null

  return (
    <>
      <OutletMasthead outlet={outlet} nameAs="h1" current={{ kind: 'home' }} />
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
      <div className={styles.canvas}>
        <div
          className={styles.layout}
          data-testid="outlet-home"
          data-lead-mode={mode}
          data-rail={showRail ? 'true' : 'false'}
        >
          <main ref={mainRef} tabIndex={-1} className={styles.page} data-testid="home-main">
            {empty && (
              <section className={styles.empty} data-testid="home-empty">
                {/* Per-skin empty-state copy (the outlet's own voice per skin) is a follow-up. */}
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
                {breaking}
                <h2
                  id={leadHeadingId}
                  ref={listHeadingRef}
                  tabIndex={-1}
                  className={styles.sectionHeading}
                >
                  Top stories
                </h2>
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
                  breaking={breaking}
                  headingRef={leadHeadingRef}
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
              <section
                ref={latestRef}
                aria-labelledby={latestHeadingId}
                data-testid="latest-section"
              >
                <h2
                  id={latestHeadingId}
                  ref={latestHeadingRef}
                  tabIndex={-1}
                  className={styles.sectionHeading}
                >
                  Latest
                </h2>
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
          </main>
          {showRail && <Rail items={content.rail} datelineFormat={datelineFormat} />}
        </div>
      </div>
    </>
  )
}
