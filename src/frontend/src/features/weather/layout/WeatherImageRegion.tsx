/**
 * features/weather/layout/WeatherImageRegion.tsx
 * ---------------------------------------------------------------------------
 * The imagery region frame (weather-source story 06, AC "Watermark and chrome"; NFR-008, D4-012).
 * A positioned box around any weather imagery that ALWAYS reserves F14's bottom-right EXERCISE
 * `WatermarkSlot`: the chip shows when `isWatermarkRequired(chromeConfig)` (watermark on OR
 * chrome off: the two are never both off), and the slot occupies no layout when hidden, so
 * toggling shifts nothing. Weather imagery (radar, cone) is the highest-risk leak class.
 *
 * This frame never reads, sets or hides the shell's exercise chrome; that stays the shell's.
 * Story 07's `ProductImagery` already reserves its own slot inside `ContentMedia`; use THIS frame
 * for imagery that does not go through `ContentMedia` (a site-page graphic, a placeholder).
 * Do not nest it around `ProductImagery`: that would draw two chips.
 *
 * World: participant. No COBRA, no MUI.
 */

import type { ReactNode } from 'react'
import { WatermarkSlot } from '@/features/channels/primitives'
import styles from './layout.module.css'

export interface WeatherImageRegionProps {
  readonly children: ReactNode
}

export function WeatherImageRegion({ children }: WeatherImageRegionProps) {
  return (
    <div className={styles.imageRegion} data-testid="weather-image-region">
      {children}
      <WatermarkSlot />
    </div>
  )
}
