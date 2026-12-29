/**
 * features/weather/layout/WeatherStates.tsx
 * ---------------------------------------------------------------------------
 * The channel's error state (a failed outlets read, or a render throw caught by
 * `WeatherRouteBoundary`): a participant-world retry on the EXERCISE brand, outside any outlet
 * skin. Fiction-safe copy (no "error code", no exercise wording). World: participant.
 */

import { useChannelTitle } from '@/features/channels/routing'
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

/** The channel is on but has no weather site yet. Says nothing about set-up (fiction-safe). */
export function WeatherEmpty() {
  useChannelTitle('Weather')
  return (
    <section className={styles.status} data-testid="weather-empty">
      <h1>Weather</h1>
      <p>There are no forecasts or alerts just now. Check back soon.</p>
    </section>
  )
}
