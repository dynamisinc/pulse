/**
 * features/press/shared/usePressRegion.tsx
 * ---------------------------------------------------------------------------
 * A press page's one polite region (NFR-001). It renders the shared `LiveRegionAnnouncer`,
 * registers as the desk sink (`deskAnnounce`) so the desk strip mounts no second region, and
 * gives the page:
 *
 *  - `announce(text)`: queue it to be said (each call is said, in order);
 *  - `say`: the sentence of the page's current STATE ('' for none). It is said when it appears
 *    or changes, and taken back out when it no longer holds, so a virtual-cursor reader does
 *    not find a stale failure.
 *
 * Keep `region` mounted in one place across the page's states: a region that is inserted and
 * filled at once may be missed by a screen reader.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import {
  LiveRegionAnnouncer,
  type LiveRegionAnnouncerProps,
  type LiveRegionHandle,
} from '@/features/channels'
import { useDeskArrivals } from '../approval/deskAnnounce'

export type PressRegionOptions = Partial<
  Pick<LiveRegionAnnouncerProps, 'arrivals' | 'noun' | 'testId'>
> & { readonly say?: string }

export interface PressRegion {
  readonly announce: (text: string) => void
  readonly region: ReactNode
}

export function usePressRegion(options: PressRegionOptions = {}): PressRegion {
  const { arrivals = 0, noun, testId, say = '' } = options
  const handle = useRef<LiveRegionHandle>(null)
  const announce = useCallback((text: string) => handle.current?.push(text), [])
  // A desk sentence is a count: the same words again are another arrival, so never deduped.
  const announceArrival = useCallback(
    (text: string) => handle.current?.push(text, { dedupe: false }), [],
  )
  useDeskArrivals(announceArrival)

  useEffect(() => {
    if (say === '') return
    const region = handle.current
    region?.push(say)
    return () => region?.retract(say)
  }, [say])

  // Keyed defensively: no page needs it today. It is for a future page that puts an element
  // before the region in one of its branches, which must not remount it.
  const region = (
    <LiveRegionAnnouncer
      key="press-region"
      ref={handle}
      arrivals={arrivals}
      noun={noun}
      testId={testId}
    />
  )
  return { announce, region }
}
