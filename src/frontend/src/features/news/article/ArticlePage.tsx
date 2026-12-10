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
 * STATES. `isLoading` -> skin-styled skeleton; `isError` -> retry in the outlet's voice;
 * a `retracted` read -> the injected `tombstone` slot (08) or a minimal "no longer
 * available" with nothing else. Not-found is the container's (`ChannelNotFound`). Drafts and
 * scheduled items never reach this component (the participant DTO has no such state).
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

import type { ReactNode } from 'react'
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
  /** The retraction tombstone (story 08). Without it a minimal "no longer available" shows. */
  readonly tombstone?: TombstoneSlotComponent
  /** Foundation 15's `useContentViewTelemetry`, supplied by the container. */
  readonly useViewTelemetry?: ArticleViewTelemetryHook
  /** An embedded post in the body was opened (story 19's `content_embed_open`). */
  readonly onEmbedOpen?: (postId: string) => void
}

/** Calls the injected hook once per published item; renders nothing. */
function ViewTelemetry({
  item,
  useViewTelemetry,
}: {
  readonly item: ChannelContentDto
  readonly useViewTelemetry: ArticleViewTelemetryHook
}) {
  useViewTelemetry(item)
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
  tombstone: Tombstone,
  useViewTelemetry,
  onEmbedOpen,
}: ArticlePageProps) {
  const { tokens: skin } = useSkin()

  let main: ReactNode = null
  let published: ChannelContentDto | null = null
  if (isLoading) {
    main = <ArticleSkeleton />
  } else if (isError) {
    main = <ArticleError outletName={outlet.name} onRetry={onRetry} />
  } else if (item !== undefined && !isPublished(item)) {
    main = Tombstone !== undefined
      ? <Tombstone item={item} skin={skin} />
      : <ArticleUnavailable />
  } else if (item !== undefined) {
    published = item
    const hasRail = skin.layout.rail && Rail !== undefined
    main = (
      <ArticleGrid
        hasRail={hasRail}
        head={<HeadBlock item={item} skin={skin} share={share} />}
        hero={Hero !== undefined ? <Hero item={item} skin={skin} /> : null}
        body={<ArticleBody item={item} onEmbedOpen={onEmbedOpen} />}
        correction={Correction !== undefined ? <Correction item={item} skin={skin} /> : null}
        rail={Rail !== undefined ? <Rail item={item} skin={skin} /> : null}
      />
    )
  }

  return (
    <div className={styles.page} data-article-page>
      <a className={styles.skip} href={`#${ARTICLE_MAIN_ID}`}>Skip to content</a>
      <header>
        <OutletMasthead outlet={outlet} />
      </header>
      {published !== null && Breaking !== undefined && <Breaking item={published} skin={skin} />}
      <main id={ARTICLE_MAIN_ID} tabIndex={-1} className={styles.main}>
        {main}
      </main>
      {published !== null && Footer !== undefined && (
        <footer className={styles.footer} data-article-slot="footer">
          <Footer item={published} skin={skin} />
        </footer>
      )}
      {published !== null && useViewTelemetry !== undefined && (
        <ViewTelemetry item={published} useViewTelemetry={useViewTelemetry} />
      )}
    </div>
  )
}
