/**
 * features/press/shared/PressStates.tsx
 * ---------------------------------------------------------------------------
 * The wire's loading and retry states (press-room story 09). In-fiction words only: no raw
 * error, no status code. The loading state has NO `h1` on purpose: the channel's focus hook
 * then waits for the real page heading.
 *
 * ONE POLITE REGION (NFR-001): `PressState` is one component for loading and failure, so its
 * `PageAnnouncer` stays mounted across loading, failure and retry. A container returns it for
 * both. Loading is static text and announces nothing. World: participant.
 */

import { PageAnnouncer } from './PageAnnouncer'
import { PressFrame } from './PressFrame'
import { WIRE_ROOM_FALLBACK } from './outlets'
import styles from './press.module.css'

const FAILED_TITLE = 'The wire did not load'
const FAILED_TEXT = 'Check the connection and try again.'
/** What is said for a failed load. */
export const LOAD_FAILED_SAID = `${FAILED_TITLE}. ${FAILED_TEXT}`

/** A page that is loading, or (given `onRetry`) failed to. */
export function PressState({ onRetry }: { readonly onRetry?: () => void }) {
  return (
    <PressFrame outlet={WIRE_ROOM_FALLBACK}>
      <PageAnnouncer say={onRetry === undefined ? '' : LOAD_FAILED_SAID} />
      {onRetry === undefined
        ? (
          <p className={styles.state} data-testid="press-loading">
            Opening The Wire Room
          </p>
        )
        : <main><PressErrorBody onRetry={onRetry} /></main>}
    </PressFrame>
  )
}

/** The failure panel. Its page says it (`LOAD_FAILED_SAID`) in the page's own region. */
export function PressErrorBody({ onRetry, as: Title = 'h1' }: {
  readonly onRetry: () => void
  /** `h2` under a page that already has its `h1`. */
  readonly as?: 'h1' | 'h2'
}) {
  return (
    <section className={styles.state} data-testid="press-error">
      <Title className={styles.stateTitle}>{FAILED_TITLE}</Title>
      <p>{FAILED_TEXT}</p>
      <button type="button" className={styles.button} onClick={onRetry}>Try again</button>
    </section>
  )
}
