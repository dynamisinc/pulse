/**
 * features/weather/layout/WeatherSiteLayout.tsx
 * ---------------------------------------------------------------------------
 * The two-column site layout (weather-source story 06, AC "Layout is mobile-first"). ONE column
 * below 900 px, and from 900 px two columns, with the alerts `rail` in the NARROW FIRST column and
 * `main` (conditions / forecast) beside it. DOM order, visual order and keyboard order agree at
 * every width (WCAG 1.3.2 / 2.4.3): alerts lead on mobile (story 08 requires it) and, so the two
 * orders cannot diverge, on desktop too. The D4 mockup draws conditions left and alerts right
 * (and a full-width hazard strip above both); this deliberately differs to keep one reading order.
 * Story 08 fills both slots; the permalink page (09) is a single column and does not use this.
 *
 * Product text wraps (`min-width: 0`, `overflow-wrap: anywhere`), so nothing forces horizontal
 * scroll at 320 px. Pure CSS; no JS breakpoint.
 *
 * World: participant. No COBRA, no MUI.
 */

import type { ReactNode } from 'react'
import styles from './layout.module.css'

export interface WeatherSiteLayoutProps {
  /** Conditions + forecast. */
  readonly main: ReactNode
  /** The active-alerts rail. */
  readonly rail: ReactNode
}

export function WeatherSiteLayout({ main, rail }: WeatherSiteLayoutProps) {
  return (
    <div className={styles.siteGrid} data-testid="weather-site-layout">
      <div className={styles.railColumn}>{rail}</div>
      <div className={styles.mainColumn}>{main}</div>
    </div>
  )
}
