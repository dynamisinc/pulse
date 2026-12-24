/**
 * features/portal/kiosk/board/boardScale.ts
 * ---------------------------------------------------------------------------
 * The kiosk board is composed once, at a 1920x1080 design size, and ZOOMED to
 * the screen it is on (story 19, #783). So 1280x720 and 3840x2160 show the same
 * composition with nothing clipped, and at 1920x1080 the zoom is 1: base text
 * 28 px, headlines 56 px (story 18's legibility rule).
 *
 * The height that counts is what is LEFT under whatever sits above the board
 * (the shell alert bar, the frame's dateline) and above the bottom-right corner
 * reserved for the shell's EXERCISE chip, so the board never slides under the
 * chip and never makes the screen scroll. World: participant. Pure + one hook.
 */

import { useCallback, useLayoutEffect, useState, type RefObject } from 'react'

export const BOARD_DESIGN_WIDTH = 1920
/** The board's own design height; the rest of the 1080 is the alert bar, dateline and chip. */
export const BOARD_DESIGN_HEIGHT = 820

/**
 * The strip along the bottom edge kept clear for the shell's EXERCISE chip. It
 * mirrors `kioskChipStyle` in `ShellLayout`: offset `max(12px, 1.25vw)`, then a
 * `max(14px, 1.1vw)` line with its padding (about 2.2 font sizes tall).
 */
export function chipReservePx(viewportWidth: number): number {
  return Math.max(12, viewportWidth * 0.0125) + 2.2 * Math.max(14, viewportWidth * 0.011)
}

/** The zoom for a board whose top edge is `top` px down a `width` x `height` viewport. */
export function computeBoardScale(width: number, height: number, top: number): number {
  const available = height - Math.max(0, top) - chipReservePx(width)
  const scale = Math.min(width / BOARD_DESIGN_WIDTH, available / BOARD_DESIGN_HEIGHT)
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/**
 * The live zoom for the element in `ref`. Re-measured after every render (the
 * alert set re-renders the board), on a window resize, and when the page or the
 * element's parent changes size (the alert bar growing).
 */
export function useBoardScale(ref: RefObject<HTMLElement | null>): number {
  const [scale, setScale] = useState(1)
  const measure = useCallback(() => {
    const node = ref.current
    if (node === null) return
    const top = node.getBoundingClientRect().top + window.scrollY
    setScale(computeBoardScale(window.innerWidth, window.innerHeight, top))
  }, [ref])

  // No dependency list on purpose: what sits above the board changes with renders this
  // hook cannot name (alerts, blocks dropping). `setScale` bails when the value is equal.
  useLayoutEffect(() => {
    measure()
  })
  useLayoutEffect(() => {
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(document.body)
    const parent = ref.current?.parentElement
    if (parent) observer?.observe(parent)
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [measure, ref])

  return scale
}
