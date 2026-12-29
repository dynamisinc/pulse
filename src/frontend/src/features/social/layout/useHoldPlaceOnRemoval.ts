/**
 * features/social/layout/useHoldPlaceOnRemoval.ts
 * ---------------------------------------------------------------------------
 * Keeps the post the reader is looking at where it is when posts above it are taken down
 * (CTL-025, D1-005). Browsers do this themselves (scroll anchoring) as long as nothing taller
 * claims the job: `NavRail.module.css` opts the rail out for that reason. This hook is for a
 * browser WITHOUT scroll anchoring, and does nothing in one that has it.
 *
 * `removedPosts` tells its listeners before React renders, so the listener still measures the old
 * page; the layout effect runs in the commit that dropped the rows, before paint.
 *
 * It moves the window, like `useScrollRestoration`, so it is inert under the memory navigation
 * provider for the same reason. World: participant. No COBRA, no MUI.
 */

import { useEffect, useLayoutEffect, useRef } from 'react'
import { useRemovedPostIds } from '../hooks/useRemovedPostIds'
import { removedPosts } from '../services/removedPosts'

interface Place {
  readonly card: Element
  readonly top: number
}

/** The first post on screen that stays, or `null` at the very top of the page. */
function currentPlace(): Place | null {
  if (window.scrollY <= 0) return null
  for (const card of document.querySelectorAll('[data-post-id]')) {
    const { top, bottom, height } = card.getBoundingClientRect()
    if (height === 0 || bottom <= 0) continue // on a hidden page, or above the screen
    if (!removedPosts.has(card.getAttribute('data-post-id') ?? '')) return { card, top }
  }
  return null
}

const browserHoldsPlace = () =>
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
  && CSS.supports('overflow-anchor', 'auto')

export function useHoldPlaceOnRemoval(enabled: boolean): void {
  const removed = useRemovedPostIds()
  const placeRef = useRef<Place | null>(null)

  useEffect(() => {
    if (!enabled || browserHoldsPlace()) return undefined
    return removedPosts.subscribe(() => { placeRef.current = currentPlace() })
  }, [enabled])

  useLayoutEffect(() => {
    const place = placeRef.current
    placeRef.current = null
    if (place === null || !place.card.isConnected) return
    const moved = place.card.getBoundingClientRect().top - place.top
    if (moved !== 0) document.documentElement.scrollTop += moved
  }, [removed])
}
