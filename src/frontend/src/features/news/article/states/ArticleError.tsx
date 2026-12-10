/**
 * features/news/article/states/ArticleError.tsx
 * ---------------------------------------------------------------------------
 * The error state (news-network 04): a retry, in the outlet's voice (its own name, no
 * platform wording, nothing about the exercise or the network). The headline is the page's
 * `h1` while this state shows. World: participant; skin variables only.
 */

import styles from './states.module.css'

export interface ArticleErrorProps {
  /** The outlet's display name, used in its own voice. */
  readonly outletName: string
  readonly onRetry?: () => void
}

export function ArticleError({ outletName, onRetry }: ArticleErrorProps) {
  return (
    <div className={styles.state} data-article-state="error">
      <h1 className={styles.title}>We couldn&rsquo;t load this story</h1>
      <p className={styles.text}>
        {outletName} is having trouble bringing it up right now. Please try again.
      </p>
      {onRetry !== undefined && (
        <button type="button" className={styles.retry} onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}
