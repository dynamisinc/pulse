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
 *
 * WHAT TRIGGERS A RE-FIT. The board itself does not re-render when an alert
 * arrives (only its count does), and its parent is the skin scope's
 * `display: contents` wrapper, which has no box to observe. So the hook watches:
 *  - the nearest ancestor WITH a box (story 18's frame body, which shrinks as the
 *    bar grows), the board's own box and `body`;
 *  - the root element's `style`, where the alert bar publishes its height, so a
 *    board that only moved (no size change anywhere) is measured again;
 *  - a window resize, and each render of the board.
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

/** The first ancestor that draws a box: `display: contents` wrappers have none. */
function boxedAncestor(node: HTMLElement): HTMLElement | null {
  let parent = node.parentElement
  while (parent && window.getComputedStyle(parent).display === 'contents') {
    parent = parent.parentElement
  }
  return parent
}

/** The live zoom for the element in `ref` (see WHAT TRIGGERS A RE-FIT). */
export function useBoardScale(ref: RefObject<HTMLElement | null>): number {
  const [scale, setScale] = useState(1)
  const measure = useCallback(() => {
    const node = ref.current
    if (node === null) return
    const top = node.getBoundingClientRect().top + window.scrollY
    setScale(computeBoardScale(window.innerWidth, window.innerHeight, top))
  }, [ref])

  // No dependency list on purpose: any render of the board may move it. `setScale` bails
  // when the value is equal.
  useLayoutEffect(() => {
    measure()
  })
  useLayoutEffect(() => {
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    const node = ref.current
    const boxed = node && boxedAncestor(node)
    for (const target of [document.body, node, boxed]) {
      if (target) observer?.observe(target)
    }
    const rootStyle = new MutationObserver(measure)
    rootStyle.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
      rootStyle.disconnect()
    }
  }, [measure, ref])

  return scale
}
