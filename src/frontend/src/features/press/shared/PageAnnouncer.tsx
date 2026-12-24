/**
 * features/press/shared/PageAnnouncer.tsx
 * ---------------------------------------------------------------------------
 * THE ONE POLITE REGION of a press STATE page (NFR-001): loading, error, not available, ended.
 * Such a page has no activity region of its own, so it mounts this one (`usePressRegion`, which
 * also takes the desk's arrivals).
 *
 * MOUNT IT ONCE at the state container, at a stable position, and change `say`: the same node
 * then carries loading, failure, retry and failure again. The visible state text is NOT a live
 * region (no `role="status"` / `"alert"`). `say=''` for static text that needs no announcement
 * (the loading states).
 *
 * World: participant. No COBRA, no MUI.
 */

import { usePressRegion } from './usePressRegion'

export interface PageAnnouncerProps {
  /** The state's sentence; '' says nothing. */
  readonly say?: string
}

export function PageAnnouncer({ say = '' }: PageAnnouncerProps) {
  return usePressRegion({ say, testId: 'press-page-announcer' }).region
}
