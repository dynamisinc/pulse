/**
 * features/news/home/useLiveMerge.ts
 * ---------------------------------------------------------------------------
 * Live arrivals without a jump under the reader (NFR-002), shared by the outlet home (story 15)
 * and the section pages (story 16). Extracted from `OutletHome` unchanged.
 *
 *  - `atTop` follows the window scroll (within `SCROLL_TOP_PX` of the top).
 *  - At the top, `pending` merges in place (nothing is under the reader). The effect keys on the
 *    `pending` IDENTITY, not its length: a merge plus a new arrival in one batch keeps the length.
 *  - Away from the top the page shows a fixed "N new stories" button (`showButton`);
 *    `activateMerge` merges, scrolls to the top and focuses the first heading `focusTarget()`
 *    returns.
 *  - `onBeforeMerge` runs before every merge (the Load more hook's `cancelIntent`: a live reveal
 *    must not satisfy a Load more focus intent).
 *
 * The container's contract (`useHomeArrivals`): `pending` is STABLE and `onMergePending` is
 * idempotent and clears `pending` synchronously; otherwise the at-top effect re-fires.
 *
 * World: participant. No UI.
 */

import { useEffect, useRef, useState } from 'react'

/** Scrolled this close to the top counts as "at scroll top". */
export const SCROLL_TOP_PX = 8

export interface LiveMergeArgs {
  readonly pending: readonly unknown[]
  readonly onMergePending?: () => void
  readonly onBeforeMerge?: () => void
  /** Where focus goes after an activated merge (first non-null wins in the caller). */
  readonly focusTarget: () => HTMLElement | null | undefined
}

export interface LiveMerge {
  readonly atTop: boolean
  /** True while there are pending stories and the reader is scrolled away from the top. */
  readonly showButton: boolean
  readonly activateMerge: () => void
}

export function useLiveMerge({
  pending,
  onMergePending,
  onBeforeMerge,
  focusTarget,
}: LiveMergeArgs): LiveMerge {
  const [atTop, setAtTop] = useState(() => window.scrollY <= SCROLL_TOP_PX)
  useEffect(() => {
    const onScroll = () => setAtTop(window.scrollY <= SCROLL_TOP_PX)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  const mergeRef = useRef(onMergePending)
  const beforeRef = useRef(onBeforeMerge)
  useEffect(() => {
    mergeRef.current = onMergePending
    beforeRef.current = onBeforeMerge
  })
  useEffect(() => {
    // At scroll top nothing is under the reader, so merge in place.
    if (atTop && pending.length > 0) {
      beforeRef.current?.()
      mergeRef.current?.()
    }
    // Identity, not length: a merge plus a new arrival in one batch keeps the same length.
  }, [atTop, pending])

  const activateMerge = () => {
    onBeforeMerge?.()
    onMergePending?.()
    // Take the reader to the stories they asked for: top of the page, then a named heading.
    window.scrollTo({ top: 0 })
    focusTarget()?.focus({ preventScroll: true })
  }

  return { atTop, showButton: pending.length > 0 && !atTop, activateMerge }
}
