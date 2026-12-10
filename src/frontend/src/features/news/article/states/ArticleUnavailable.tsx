/**
 * features/news/article/states/ArticleUnavailable.tsx
 * ---------------------------------------------------------------------------
 * The retracted / unavailable state (news-network 04). The PAGE owns this state's one `h1`
 * ("This story is no longer available") and a non-empty body, whether or not story 08's
 * tombstone is injected: an injected tombstone renders beneath the `h1` as `children` and may
 * not render an `h1` of its own. Nothing else is shown (no headline, date, reason or
 * retraction wording; XC-010). Also used when there is no item and neither loading nor error.
 * World: participant; skin variables only.
 */

import type { ReactNode } from 'react'
import styles from './states.module.css'

export interface ArticleUnavailableProps {
  /** Additional content beneath the page's own `h1` (the injected tombstone, story 08). */
  readonly children?: ReactNode
}

export function ArticleUnavailable({ children }: ArticleUnavailableProps) {
  return (
    <div className={styles.state} data-article-state="unavailable">
      <h1 className={styles.title}>This story is no longer available</h1>
      {children}
    </div>
  )
}
