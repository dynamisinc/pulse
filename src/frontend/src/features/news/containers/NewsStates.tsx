/**
 * features/news/containers/NewsStates.tsx
 * ---------------------------------------------------------------------------
 * The mount's loading and error states (news-network 02): never a blank page, and a retry on
 * every error. Two families, by where they render:
 *
 *  - `NewsLoading` / `NewsError`: OUTSIDE any outlet scope (the outlet list is still loading or
 *    failed, so there is no outlet yet). They carry the exercise brand, like `ChannelNotFound`.
 *  - `OutletError`: INSIDE an outlet's scope (the outlet is known, its stories failed): the
 *    outlet's masthead (its name is the page's one `h1`) with a retry beneath.
 *
 * There is deliberately NO outlet-skinned loading state: every route stays in the neutral
 * `NewsLoading` until its read settles, so an unknown article in a known outlet looks exactly
 * like an unknown outlet before it resolves (XC-001/002).
 *
 * Words are in-fiction only: no exercise, network or platform wording.
 * Every state has exactly one `h1`. The loading states' `h1` is visually hidden, like the
 * article skeleton's, and the visible "Loading" line is a polite status.
 *
 * World: participant. CSS module over brand / skin variables; no COBRA, no MUI.
 */

import { OutletMasthead, type OutletMastheadProps, type SectionNavCurrent } from '../masthead'
import { NewsPageTitle } from './NewsPageTitle'
import styles from './containers.module.css'

/** The exercise-brand loading state (no outlet known yet). */
export function NewsLoading() {
  return (
    <main className={styles.page} data-testid="news-loading" aria-busy="true">
      <NewsPageTitle title="Loading" silent />
      <h1 className={styles.srOnly}>Loading</h1>
      <p role="status" className={styles.text}>Loading&hellip;</p>
    </main>
  )
}

export interface NewsErrorProps {
  readonly onRetry: () => void
}

/** The exercise-brand error state with a retry (no outlet known yet). */
export function NewsError({ onRetry }: NewsErrorProps) {
  return (
    <main className={styles.page} data-testid="news-error">
      <NewsPageTitle title="We couldn't load this page" />
      <h1 className={styles.title}>We couldn&rsquo;t load this page</h1>
      <p className={styles.text}>Something went wrong on our side. Please try again.</p>
      <button type="button" className={styles.retry} onClick={onRetry}>
        Try again
      </button>
    </main>
  )
}

const HOME: SectionNavCurrent = { kind: 'home' }

export interface OutletErrorProps {
  readonly outlet: OutletMastheadProps['outlet']
  readonly onRetry?: () => void
  /** The nav entry to mark current (a section page's error keeps its section marked). */
  readonly current?: SectionNavCurrent
}

/** An outlet-voiced error under the outlet's masthead (the outlet is known). Needs a scope. */
export function OutletError({ outlet, onRetry, current = HOME }: OutletErrorProps) {
  return (
    <>
      <NewsPageTitle title={outlet.name} />
      <OutletMasthead outlet={outlet} nameAs="h1" current={current} />
      <main className={styles.status} data-testid="outlet-error">
        <p>{`${outlet.name} is having trouble bringing up its stories. Please try again.`}</p>
        {onRetry !== undefined && (
          <button type="button" className={styles.statusRetry} onClick={onRetry}>
            Try again
          </button>
        )}
      </main>
    </>
  )
}
