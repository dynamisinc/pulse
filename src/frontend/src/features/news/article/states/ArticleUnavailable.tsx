/**
 * features/news/article/states/ArticleUnavailable.tsx
 * ---------------------------------------------------------------------------
 * The minimal in-fiction state for a `retracted` item when story 08's tombstone has not
 * been injected: "no longer available", and nothing else (no headline, date, reason or
 * retraction wording; XC-010). It is replaced by the injected tombstone slot when given.
 * World: participant; skin variables only.
 */

import styles from './states.module.css'

export function ArticleUnavailable() {
  return (
    <div className={styles.state} data-article-state="unavailable">
      <h1 className={styles.title}>This story is no longer available</h1>
    </div>
  )
}
