/**
 * features/weather/layout/WeatherImageRegion.tsx
 * ---------------------------------------------------------------------------
 * A plain weather image with its EXERCISE watermark slot reserved (weather-source story 06, AC
 * "Watermark and chrome"; NFR-008, D4-012). A positioned box around an `<img>` that ALWAYS
 * renders F14's bottom-right `WatermarkSlot`: the chip shows when
 * `isWatermarkRequired(chromeConfig)`
 * (watermark on OR chrome off: never both off), and the hidden slot occupies no layout, so toggling
 * shifts nothing.
 *
 * It takes `src` and `alt`, NOT arbitrary children, on purpose: story 07's `ProductImagery` /
 * F14's `ContentMedia` already carry their own watermark slot, and wrapping them here would draw
 * two chips. Product and forecast imagery (stories 08, 09) uses `ProductImagery`; use this only
 * for a bare image that does not go through `ContentMedia`. `alt` is required.
 *
 * This frame never reads, sets or hides the shell's exercise chrome.
 *
 * World: participant. No COBRA, no MUI.
 */

import { WatermarkSlot } from '@/features/channels/primitives'
import styles from './layout.module.css'

export interface WeatherImageRegionProps {
  readonly src: string
  /** Required: the image's text alternative. */
  readonly alt: string
  readonly width?: number
  readonly height?: number
}

export function WeatherImageRegion({ src, alt, width, height }: WeatherImageRegionProps) {
  return (
    <div className={styles.imageRegion} data-testid="weather-image-region">
      <img src={src} alt={alt} width={width} height={height} />
      <WatermarkSlot />
    </div>
  )
}
