/**
 * features/press/shared/usePressRegion.tsx
 * ---------------------------------------------------------------------------
 * A press page's one polite region (NFR-001). It renders the shared `LiveRegionAnnouncer`,
 * registers as the desk sink (`deskAnnounce`) so the desk strip mounts no second region, and
 * gives the page:
 *
 *  - `announce(text)`: say it (the same words twice are said twice);
 *  - `retract(text)`: what it described is over, so take it out of the region, where a
 *    virtual-cursor reader would still find it. A later sentence is left alone.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useCallback, useState, type ReactNode } from 'react'
import { LiveRegionAnnouncer, type LiveRegionAnnouncerProps } from '@/features/channels'
import { useDeskArrivals } from '../approval/deskAnnounce'

export type PressRegionOptions = Partial<
  Pick<LiveRegionAnnouncerProps, 'arrivals' | 'noun' | 'testId'>
>

export interface PressRegion {
  readonly announce: (text: string) => void
  readonly retract: (text: string) => void
  readonly region: ReactNode
}

export function usePressRegion(options: PressRegionOptions = {}): PressRegion {
  const { arrivals = 0, noun, testId } = options
  const [said, setSaid] = useState('')
  // A repeat of identical text is skipped by screen readers: alternate a trailing space.
  const announce = useCallback((text: string) => {
    setSaid(previous => (previous === text ? `${text}\u00a0` : text))
  }, [])
  const retract = useCallback((text: string) => {
    setSaid(previous => (previous.trim() === text ? '' : previous))
  }, [])
  useDeskArrivals(announce)
  const region = (
    <LiveRegionAnnouncer
      arrivals={arrivals}
      noun={noun}
      testId={testId}
      extra={said}
      retractOnEmpty
    />
  )
  return { announce, retract, region }
}
