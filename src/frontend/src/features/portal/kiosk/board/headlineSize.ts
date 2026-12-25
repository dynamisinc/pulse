/**
 * features/portal/kiosk/board/headlineSize.ts
 * ---------------------------------------------------------------------------
 * The weather headline is verbatim (D4-010) and may be 200 characters
 * (`headlineMaxLength`), so on a wall that cannot scroll it steps DOWN in size by
 * length, never clamped and never below the 28 px base (story 19, CR-002). At the
 * smallest step the CSS also widens the column and drops the alert-count line.
 *
 * The tile owns its read and reports no headline, so the hook reads the text it
 * drew (a `MutationObserver`, not a second read of the summary). World: participant.
 */

import { useLayoutEffect, useState, type RefObject } from 'react'

export type HeadlineSize = 56 | 44 | 36

/** The design-pixel size for a headline of `length` characters. */
export function headlineSize(length: number): HeadlineSize {
  if (length <= 70) return 56
  return length <= 130 ? 44 : 36
}

/** The size for the weather headline currently drawn inside `ref`. */
export function useHeadlineSize(ref: RefObject<HTMLElement | null>): HeadlineSize {
  const [size, setSize] = useState<HeadlineSize>(56)
  useLayoutEffect(() => {
    const node = ref.current
    if (node === null) return undefined
    const measure = () => {
      const headline = node.querySelector('[data-testid="weather-widget-headline"]')
      setSize(headlineSize(headline?.textContent?.length ?? 0))
    }
    measure()
    const observer = new MutationObserver(measure)
    observer.observe(node, { childList: true, characterData: true, subtree: true })
    return () => observer.disconnect()
  }, [ref])
  return size
}
