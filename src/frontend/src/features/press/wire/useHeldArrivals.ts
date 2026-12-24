/**
 * features/press/wire/useHeldArrivals.ts
 * ---------------------------------------------------------------------------
 * "New release announced, no jump while reading" (press-room story 09; NFR-002).
 * `useContentList` inserts a published release at once; a reader who has scrolled must not have
 * the list move under them. So rows that arrive ABOVE the shown ones are held until the reader
 * asks (`merge`) or is back at the top. Older pages ("Older releases") show at once, retracted
 * rows leave at once, and a wholesale window roll (resync) shows everything.
 *
 * The same rule as news' `useHomeArrivals`, small and generic (press does not import news).
 * World: participant. No UI.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

/** Scroll offset still counted as "at the top". */
export const AT_TOP_PX = 80

export function splitHeld<T extends { readonly id: string }>(
  items: readonly T[],
  known: ReadonlySet<string> | null,
): { readonly shown: readonly T[]; readonly held: readonly T[] } {
  if (known === null) return { shown: items, held: [] }
  let lastKnown = -1
  items.forEach((item, index) => {
    if (known.has(item.id)) lastKnown = index
  })
  if (known.size > 0 && items.length > 0 && lastKnown === -1) return { shown: items, held: [] }
  const shown: T[] = []
  const held: T[] = []
  items.forEach((item, index) => {
    if (known.has(item.id) || (lastKnown >= 0 && index > lastKnown)) shown.push(item)
    else held.push(item)
  })
  return { shown, held }
}

function useAtTop(): boolean {
  const [atTop, setAtTop] = useState(() => window.scrollY <= AT_TOP_PX)
  useEffect(() => {
    const read = () => setAtTop(window.scrollY <= AT_TOP_PX)
    read()
    window.addEventListener('scroll', read, { passive: true })
    return () => window.removeEventListener('scroll', read)
  }, [])
  return atTop
}

/**
 * How many releases have arrived IN THIS LIST since it was first ready. `useContentList` counts
 * any other-outlet publish as a possible child, so an org's list would announce other orgs'
 * releases; this counts only ids never listed before that are newer than the oldest release ever
 * listed here. So older pages are not arrivals, even once every listed row has been retracted.
 */
export function useListArrivals(
  items: readonly { readonly id: string; readonly publishedScenarioTime: string }[],
  ready: boolean,
): number {
  const seen = useRef<Set<string> | null>(null)
  const oldest = useRef(Number.POSITIVE_INFINITY)
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!ready) return
    const baseline = seen.current === null
    const known = seen.current ?? new Set<string>()
    seen.current = known
    // A list that has never held a row has no oldest one: everything it gains is an arrival.
    const floor = oldest.current === Number.POSITIVE_INFINITY
      ? Number.NEGATIVE_INFINITY
      : oldest.current
    const fresh = baseline
      ? []
      : items.filter(i => !known.has(i.id) && Date.parse(i.publishedScenarioTime) > floor)
    for (const item of items) {
      known.add(item.id)
      oldest.current = Math.min(oldest.current, Date.parse(item.publishedScenarioTime))
    }
    if (fresh.length > 0) setCount(value => value + fresh.length)
  }, [items, ready])
  return count
}

export function useHeldArrivals<T extends { readonly id: string }>(
  items: readonly T[],
  ready: boolean,
): {
  readonly shown: readonly T[]
  readonly heldCount: number
  /** The newest held row: where focus goes after `merge`. */
  readonly firstHeldId: string | null
  readonly merge: () => void
} {
  const atTop = useAtTop()
  const [known, setKnown] = useState<ReadonlySet<string> | null>(null)
  if (known === null && ready) setKnown(new Set(items.map(i => i.id)))
  // Not ready again (rows withheld after a stream gap): drop the baseline, or the emptied `known`
  // would hold every returning row back from a scrolled reader.
  else if (known !== null && !ready) setKnown(null)

  const split = useMemo(() => splitHeld(items, known), [items, known])
  const shown = atTop ? items : split.shown
  const heldCount = atTop ? 0 : split.held.length

  // What is on screen is what is known.
  useLayoutEffect(() => {
    if (known === null) return
    if (shown.length === known.size && shown.every(i => known.has(i.id))) return
    setKnown(new Set(shown.map(i => i.id)))
  }, [known, shown])

  const merge = useCallback(() => {
    setKnown(new Set(items.map(i => i.id)))
  }, [items])

  const firstHeldId = atTop ? null : (split.held[0]?.id ?? null)
  return { shown, heldCount, firstHeldId, merge }
}
