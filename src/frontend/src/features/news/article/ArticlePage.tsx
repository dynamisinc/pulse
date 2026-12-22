/**
 * features/news/article/ArticlePage.tsx
 * ---------------------------------------------------------------------------
 * The article page and its ASSEMBLY ORDER (news-network 04; NWS-010, NWS-011, NWS-002,
 * NWS-030, COR-053, NFR-001; D3-P1, D3-P2). The nine slots are owned by different stories;
 * THIS component alone decides where each one sits, so a skin (data only: no token addresses
 * order) cannot reorder the page.
 *
 *   <a skip>                              skip to content, first tab stop, targets <main>
 *   <header>   1 masthead (03)            `OutletMasthead` (a labelled region + `nav`)
 *   [breaking] 2 breaking slot (07)       injected, outside the banner
 *   <main>
 *     <article>
 *       3 kicker / headline / dek         `HeadBlock` (04)
 *       4 byline . dateline . share       `HeadBlock` (04; share is 09's, injected)
 *       5 hero (05)                       injected
 *       6 body (06)                       `ArticleBody`
 *       7 correction (08)                 injected
 *       [rail]                            injected, beside the body at >= 1024px
 *   <footer>   8 discussion footer (09)   injected, the page's contentinfo
 *
 * (D3-P1 lists nine slots; the head block's kicker/hed/dek and byline row are two of them.)
 *
 * SLOTS NOT ON MAIN. 05, 07, 08 and 09 are not importable yet, so each is an optional
 * component prop typed to the documented slot props (`ArticleSlotProps`); absent renders
 * nothing. The container (story 02) or the slot stories supply them. Nothing here knows how
 * they draw.
 *
 * STATES. An `item` in hand always wins (a failed background refetch never replaces an
 * article). With no item: `isLoading` -> skin-styled skeleton; `isError` -> retry in the
 * outlet's voice; neither -> the minimal unavailable state. Every state has exactly one `h1`
 * and a non-empty `main`. A `retracted` read -> the injected `tombstone` slot (08) or a
 * minimal "no longer available" with nothing else. Not-found is the container's
 * (`ChannelNotFound`). Drafts and scheduled items never reach this component (the participant
 * DTO has no such state). A retracted read: the PAGE renders the `h1`; the injected `tombstone`
 * (08) renders beneath it.
 *
 * TELEMETRY (NWS-030). `useViewTelemetry` is an injected hook (foundation 15's
 * `useContentViewTelemetry`, wired by story 02), mounted once per published item by an
 * invisible child. The page renders no view count, dwell, trending or reader indicator.
 *
 * TIME (COR-053). Times appear only through `ScenarioDateline` (in `HeadBlock`).
 *
 * PRESENTATIONAL. No fetching. It must render inside the outlet's `OutletSkinScope` (it reads
 * `useSkin()`, which fails closed outside one), and it owns the page's single `main`: mount it
 * where the shell does not already provide one.
 *
 * World: participant. Skin variables only: no COBRA, no MUI.
 */

import { useRef, useState, type MouseEvent, type ReactNode } from 'react'
import {
  useSkin,
  type ChannelContentDto,
  type ChannelContentReadDto,
} from '@/features/channels'
import { ArticleBody } from '../body'
import { OutletMasthead, type OutletMastheadProps } from '../masthead'
import type {
  ArticleSlotComponent,
  ArticleViewTelemetryHook,
  TombstoneSlotComponent,
} from './articleTypes'
import { ArticleGrid } from './ArticleGrid'
import { HeadBlock } from './HeadBlock'
import { SlotBoundary } from './SlotBoundary'
import { ArticleError, ArticleSkeleton, ArticleUnavailable } from './states'
import styles from './ArticlePage.module.css'

/** The id the skip link targets. One article page per document. */
export const ARTICLE_MAIN_ID = 'article-main'

export interface ArticlePageProps {
  /** The outlet (masthead display fields only). */
  readonly outlet: OutletMastheadProps['outlet']
  /** The permalink read: a published article or a retraction tombstone. Absent while loading. */
  readonly item?: ChannelContentReadDto
  readonly isLoading?: boolean
  readonly isError?: boolean
  /** Retry for the error state. */
  readonly onRetry?: () => void
  /** Slot 2, the breaking banner (story 07). */
  readonly breaking?: ArticleSlotComponent
  /** Slot 5, the hero media (story 05). */
  readonly hero?: ArticleSlotComponent
  /** Slot 4's share control (story 09's `ShareBar`), hosted by the head block. */
  readonly share?: ArticleSlotComponent
  /** Slot 8, the correction note (story 08). */
  readonly correction?: ArticleSlotComponent
  /** Slot 9, the discussion footer (story 09). Rendered inside the page's `footer`. */
  readonly footer?: ArticleSlotComponent
  /** The rail content, used only when the skin has `layout.rail`. */
  readonly rail?: ArticleSlotComponent
  /** The rail's accessible name. Defaults to "More from {outlet name}". */
  readonly railLabel?: string
  /** The retraction tombstone (story 08). Without it a minimal "no longer available" shows. */
  readonly tombstone?: TombstoneSlotComponent
  /** Foundation 15's `useContentViewTelemetry`, supplied by the container. */
  readonly useViewTelemetry?: ArticleViewTelemetryHook
  /** An embedded post in the body was opened (story 19's `content_embed_open`). */
  readonly onEmbedOpen?: (postId: string) => void
}

/**
 * Calls the injected hook for one published item; renders nothing. The page KEYS it on the
 * item id, so moving from item A to item B remounts it (A's cleanup, e.g. a dwell flush, runs
 * and B's view fires), and the hook identity is pinned for the life of that keyed instance so
 * a changed prop identity can never change the hook list.
 */
function ViewTelemetry({
  item,
  useViewTelemetry,
}: {
  readonly item: ChannelContentDto
  readonly useViewTelemetry: ArticleViewTelemetryHook
}) {
  const [pinnedHook] = useState(() => useViewTelemetry)
  pinnedHook(item)
  return null
}

function isPublished(item: ChannelContentReadDto): item is ChannelContentDto {
  return item.state === 'published'
}

export function ArticlePage({
  outlet,
  item,
  isLoading = false,
  isError = false,
  onRetry,
  breaking: Breaking,
  hero: Hero,
  share,
  correction: Correction,
  footer: Footer,
  rail: Rail,
  railLabel,
  tombstone: Tombstone,
  useViewTelemetry,
  onEmbedOpen,
}: ArticlePageProps) {
  const { tokens: skin } = useSkin()

  const mainRef = useRef<HTMLElement>(null)
  const handleSkip = (event: MouseEvent<HTMLAnchorElement>) => {
    // A real hash navigation would push `#article-main` onto history; move focus instead
    // (the Social channel's pattern).
    event.preventDefault()
    mainRef.current?.focus()
  }

  // An item already in hand always wins: a failed or running BACKGROUND refetch must not
  // replace an article mid-read. Loading / error show only when there is no item.
  let main: ReactNode
  let published: ChannelContentDto | null = null
  if (item !== undefined && !isPublished(item)) {
    // The PAGE always owns the retracted state's `h1` and a non-empty body; the injected
    // tombstone (08) renders beneath it as extra content, and a throwing one leaves just this.
    main = (
      <ArticleUnavailable>
        {Tombstone !== undefined && (
          <SlotBoundary slot="tombstone" key={item.id} fallback={null}>
            <Tombstone item={item} skin={skin} />
          </SlotBoundary>
        )}
      </ArticleUnavailable>
    )
  } else if (item !== undefined) {
    published = item
    const hasRail = skin.layout.rail && Rail !== undefined
    main = (
      <ArticleGrid
        hasRail={hasRail}
        railLabel={railLabel ?? `More from ${outlet.name}`}
        head={<HeadBlock item={item} skin={skin} share={share} />}
        hero={Hero !== undefined
          ? <SlotBoundary slot="hero" key={item.id}><Hero item={item} skin={skin} /></SlotBoundary>
          : null}
        body={<ArticleBody item={item} onEmbedOpen={onEmbedOpen} />}
        correction={Correction !== undefined
          ? <SlotBoundary slot="correction" key={item.id}><Correction item={item} skin={skin} /></SlotBoundary>
          : null}
        rail={Rail !== undefined
          ? <SlotBoundary slot="rail" key={item.id}><Rail item={item} skin={skin} /></SlotBoundary>
          : null}
      />
    )
  } else if (isLoading) {
    main = <ArticleSkeleton />
  } else if (isError) {
    main = <ArticleError outletName={outlet.name} onRetry={onRetry} />
  } else {
    // No item and neither loading nor error: never an empty `main`, always one `h1`.
    main = <ArticleUnavailable />
  }

  return (
    <div className={styles.page} data-article-page>
      <a className={styles.skip} href={`#${ARTICLE_MAIN_ID}`} onClick={handleSkip}>
        Skip to content
      </a>
      <header>
        <OutletMasthead outlet={outlet} />
      </header>
      {published !== null && Breaking !== undefined && (
        <SlotBoundary slot="breaking" key={`breaking:${published.id}`}><Breaking item={published} skin={skin} /></SlotBoundary>
      )}
      <main id={ARTICLE_MAIN_ID} ref={mainRef} tabIndex={-1} className={styles.main}>
        {main}
      </main>
      {published !== null && Footer !== undefined && (
        <footer
          className={styles.footer}
          data-article-slot="footer"
          data-rail={skin.layout.rail && Rail !== undefined ? 'true' : 'false'}
        >
          <div className={styles.footerInner}>
            <SlotBoundary slot="footer" key={published.id}><Footer item={published} skin={skin} /></SlotBoundary>
          </div>
        </footer>
      )}
      {published !== null && useViewTelemetry !== undefined && (
        // Keyed per item (remount on a swap; slot-prefixed so it never collides with the breaking
        // boundary, its sibling) and inside a boundary: a throwing analytics hook
        // must never take the article down.
        <SlotBoundary slot="telemetry" key={`telemetry:${published.id}`}>
          <ViewTelemetry item={published} useViewTelemetry={useViewTelemetry} />
        </SlotBoundary>
      )}
    </div>
  )
}
