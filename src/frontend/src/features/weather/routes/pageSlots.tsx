/**
 * features/weather/routes/pageSlots.tsx
 * ---------------------------------------------------------------------------
 * THE SEAM stories 08 and 09 plug into. Story 06 owns the frame (mount, skin, masthead, layout,
 * routes); the PAGES are theirs. Until they land each slot is a plain placeholder: a real `h1`
 * (so the channel's focus and title behaviour is already true), the page title, and nothing else.
 *
 *   WeatherSiteSlot     story 08 replaces the body: it receives `zoneSlug` (undefined = the
 *                       default zone) and renders into `WeatherSiteLayout`'s `main` + `rail`.
 *   WeatherProductSlot  story 09 replaces the body: it receives `outletSlug` and `contentSlug`.
 *
 * To plug in: change the component a slot renders (one import each), keeping the props. No other
 * file in this folder needs to change. Placeholders say nothing about "coming soon" or the
 * exercise: a participant never sees them in a finished build.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useChannelTitle } from '@/features/channels/routing'
import { WeatherSiteLayout } from '../layout/WeatherSiteLayout'
import styles from '../layout/layout.module.css'

export interface WeatherSiteSlotProps {
  /** `undefined` on `/weather` (the default zone). */
  readonly zoneSlug?: string
}

export interface WeatherProductSlotProps {
  readonly outletSlug: string
  readonly contentSlug: string
}

/** Story 08 replaces this. */
export function WeatherSiteSlot({ zoneSlug }: WeatherSiteSlotProps) {
  useChannelTitle('Weather')
  return (
    <WeatherSiteLayout
      main={(
        <div data-testid="weather-slot-site" data-zone={zoneSlug ?? ''}>
          <h1 className={styles.pageHeading}>Weather</h1>
        </div>
      )}
      rail={<div data-testid="weather-slot-rail" />}
    />
  )
}

/** Story 09 replaces this. */
export function WeatherProductSlot({ outletSlug, contentSlug }: WeatherProductSlotProps) {
  useChannelTitle('Weather')
  return (
    <div data-testid="weather-slot-product" data-outlet={outletSlug} data-content={contentSlug}>
      <h1 className={styles.pageHeading}>Weather</h1>
    </div>
  )
}
