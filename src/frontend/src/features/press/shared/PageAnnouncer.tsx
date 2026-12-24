/**
 * features/press/shared/PageAnnouncer.tsx
 * ---------------------------------------------------------------------------
 * THE ONE POLITE REGION of a press STATE page (NFR-001): loading, error, not available, ended.
 * Such a page has no activity region of its own, so it mounts this one. It registers as the desk
 * sink (`deskAnnounce`), so the desk strip mounts no second region, and speaks both the page's
 * sentence (`say`) and the desk's arrivals.
 *
 * The region mounts empty and is then filled, so a state is heard when it appears or changes.
 * The visible state text is therefore NOT a live region (no `role="status"` / `"alert"`).
 * `say=''` for static text that needs no announcement (the loading states).
 *
 * World: participant. No COBRA, no MUI.
 */

import { useCallback, useEffect, useState } from 'react'
import { LiveRegionAnnouncer } from '@/features/channels'
import { useDeskArrivals } from '../approval/deskAnnounce'

export function PageAnnouncer({ say = '' }: { readonly say?: string }) {
  const [said, setSaid] = useState('')
  // A repeat of identical text is skipped by screen readers: alternate a trailing space.
  const announce = useCallback((text: string) => {
    setSaid(previous => (previous === text ? `${text}\u00a0` : text))
  }, [])
  useDeskArrivals(announce)

  useEffect(() => {
    if (say !== '') announce(say)
  }, [say, announce])

  return <LiveRegionAnnouncer arrivals={0} extra={said} testId="press-page-announcer" />
}
