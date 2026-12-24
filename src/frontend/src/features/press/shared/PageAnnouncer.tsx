/**
 * features/press/shared/PageAnnouncer.tsx
 * ---------------------------------------------------------------------------
 * THE ONE POLITE REGION of a press STATE page (NFR-001): loading, error, not available, ended.
 * Such a page has no activity region of its own, so it mounts this one (`usePressRegion`, which
 * also takes the desk's arrivals).
 *
 * The region mounts empty and is then filled, so a state is heard when it appears or changes;
 * when `say` changes, the old sentence is taken back out. The visible state text is therefore
 * NOT a live region (no `role="status"` / `"alert"`). `say=''` for static text that needs no
 * announcement (the loading states).
 *
 * World: participant. No COBRA, no MUI.
 */

import { useEffect } from 'react'
import { usePressRegion } from './usePressRegion'

export interface PageAnnouncerProps {
  /** The state's sentence; '' says nothing. */
  readonly say?: string
}

export function PageAnnouncer({ say = '' }: PageAnnouncerProps) {
  const { announce, retract, region } = usePressRegion({ testId: 'press-page-announcer' })

  useEffect(() => {
    if (say === '') return
    announce(say)
    return () => retract(say)
  }, [say, announce, retract])

  return region
}
