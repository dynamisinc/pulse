/**
 * features/press/shared/PressStates.tsx
 * ---------------------------------------------------------------------------
 * The wire's loading and retry states (press-room story 09). In-fiction words only: no raw
 * error, no status code. The loading state has NO `h1` on purpose: the channel's focus hook
 * then waits for the real page heading. World: participant.
 */

import { PressFrame } from './PressFrame'
import { WIRE_ROOM_FALLBACK } from './outlets'
import styles from './press.module.css'

export function PressLoading() {
  return (
    <PressFrame outlet={WIRE_ROOM_FALLBACK}>
      <p role="status" className={styles.state} data-testid="press-loading">
        Opening The Wire Room
      </p>
    </PressFrame>
  )
}

export function PressErrorBody({ onRetry, as: Title = 'h1' }: {
  readonly onRetry: () => void
  /** `h2` under a page that already has its `h1`. */
  readonly as?: 'h1' | 'h2'
}) {
  return (
    <section role="alert" className={styles.state} data-testid="press-error">
      <Title className={styles.stateTitle}>The wire did not load</Title>
      <p>Check the connection and try again.</p>
      <button type="button" className={styles.button} onClick={onRetry}>Try again</button>
    </section>
  )
}

export function PressError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <PressFrame outlet={WIRE_ROOM_FALLBACK}>
      <main><PressErrorBody onRetry={onRetry} /></main>
    </PressFrame>
  )
}
