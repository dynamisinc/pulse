/**
 * features/news/article/ArticleGrid.tsx
 * ---------------------------------------------------------------------------
 * The article grid (news-network 04; NWS-010, D3-P1): a well of at most 1140px
 * (`--news-well`) holding a 680px body column (`--news-body`, about 66ch) and an optional
 * 340px rail (`--news-rail`).
 *
 *   < 768px      one column; the rail folds BELOW the body
 *   >= 1024      with a rail: body column + rail track side by side; without: body centred
 *
 * DOM ORDER IS FIXED HERE, never by a skin: head, hero, body, correction, rail. (The
 * masthead, breaking slot and discussion footer sit outside the article, in `ArticlePage`.)
 * CSS only moves the rail's track; it never reorders the source, so focus order follows the
 * DOM at every width.
 *
 * `rail` is the RESOLVED flag: `skin.layout.rail` AND a rail component supplied. A skin that
 * asks for a rail nobody fills would otherwise leave an empty column, so the body centres.
 *
 * The root is the page's `<article>`. World: participant; CSS variables only.
 */

import type { ReactNode } from 'react'
import styles from './ArticleGrid.module.css'

export interface ArticleGridProps {
  /** Slots 4-5 (kicker / headline / dek, byline row). */
  readonly head: ReactNode
  /** Slot 6, the hero (05); `null` when absent. */
  readonly hero: ReactNode
  /** Slot 7, the body (06). */
  readonly body: ReactNode
  /** Slot 8, the correction (08); `null` when absent. */
  readonly correction: ReactNode
  /** The rail content, or `null`. */
  readonly rail: ReactNode
  /** The rail's accessible name (outlet voice, supplied by the page). */
  readonly railLabel: string
  /** Whether the rail track exists (`skin.layout.rail` and `rail` supplied). */
  readonly hasRail: boolean
}

export function ArticleGrid({
  head,
  hero,
  body,
  correction,
  rail,
  railLabel,
  hasRail,
}: ArticleGridProps) {
  return (
    <article className={styles.grid} data-article-grid data-rail={hasRail ? 'true' : 'false'}>
      <div className={styles.head}>{head}</div>
      {hero !== null && <div className={styles.hero} data-article-slot="hero">{hero}</div>}
      <div className={styles.body} data-article-slot="body">{body}</div>
      {correction !== null && (
        <div className={styles.correction} data-article-slot="correction">{correction}</div>
      )}
      {hasRail && rail !== null && (
        <aside className={styles.rail} data-article-slot="rail" aria-label={railLabel}>
          {rail}
        </aside>
      )}
    </article>
  )
}
