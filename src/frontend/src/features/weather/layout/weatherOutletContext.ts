/**
 * features/weather/layout/weatherOutletContext.ts
 * ---------------------------------------------------------------------------
 * The resolved Weather Desk outlet, provided by `WeatherChannel`'s frame to whichever page slot
 * renders, and read by `WeatherPageShell` (and by a page that needs the outlet's slug or name).
 * The frame has already resolved it (by slug on a permalink route), so a page never refetches the
 * outlet list or compares slugs itself. Participant world; data only.
 */

import { createContext, useContext } from 'react'
import type { OutletDto } from '@/features/channels'

export const WeatherOutletContext = createContext<OutletDto | null>(null)

/** The outlet the frame resolved; `null` outside the weather frame. */
export function useWeatherOutlet(): OutletDto | null {
  return useContext(WeatherOutletContext)
}
