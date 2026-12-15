/**
 * features/weather/layout/WeatherStates.tsx
 * ---------------------------------------------------------------------------
 * The channel's error state (a failed outlets read, or a render throw caught by
 * `WeatherRouteBoundary`): a participant-world retry on the EXERCISE brand, outside any outlet
 * skin. Fiction-safe copy (no "error code", no exercise wording). World: participant.
 */

import styles from './layout.module.css'

export function WeatherError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section className={styles.status} role="alert" data-testid="weather-error">
      <h1>We could not load this page</h1>
      <p>Something went wrong. Please try again.</p>
      <button type="button" className={styles.retry} onClick={onRetry}>
        Try again
      </button>
    </section>
  )
}
