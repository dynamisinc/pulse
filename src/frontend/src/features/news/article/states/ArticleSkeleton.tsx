/**
 * features/news/article/states/ArticleSkeleton.tsx
 * ---------------------------------------------------------------------------
 * The loading state (news-network 04): a skin-styled skeleton whose head-block height is
 * reserved (`min-height` in `states.module.css`) so the article swaps in without layout
 * shift. The bars are decoration (`aria-hidden`); a polite status carries the one
 * announcement; a visually hidden `h1` keeps the one-`h1`-per-state rule. No spinner, no
 * platform chrome. World: participant.
 */

import styles from './states.module.css'

export function ArticleSkeleton() {
  return (
    <div className={`${styles.state} ${styles.skeleton}`} data-article-state="loading">
      <h1 className={styles.srOnly}>Loading story</h1>
      <div role="status" className={styles.srOnly}>Loading the story</div>
      <div aria-hidden="true">
        <span className={`${styles.bar} ${styles.barKicker}`} />
        <span className={`${styles.bar} ${styles.barHeadline}`} />
        <span className={`${styles.bar} ${styles.barHeadlineShort}`} />
        <span className={`${styles.bar} ${styles.barDek}`} />
        <span className={`${styles.bar} ${styles.barMeta}`} />
      </div>
    </div>
  )
}
