/**
 * features/news/containers/useHomeArrivals.ts
 * ---------------------------------------------------------------------------
 * Splits the live list into what the reader is SHOWN and what is PENDING (news-network 02;
 * NFR-002; OutletHome's hand-off). `useContentList` merges a published story into `items` at
 * once, but a story must not jump the list under a reader who has scrolled; so the hook keeps
 * a set of KNOWN ids and holds back anything else that arrives.
 *
 * KNOWN = exactly the rows currently shown (it is re-derived after every change, so it is
 * bounded by the list length and a retracted row leaves it). The baseline is taken when the
 * first read settles, EVEN IF THAT LIST IS EMPTY (an exercise starts with empty outlets, and the
 * first burst must be held back too).
 *
 * What counts as an arrival, for an unknown row:
 *   - with an ANCHOR (some known row is still in the list): a row BELOW the last known row is an
 *     older page that "Load more" fetched, which the reader asked for, so it is shown (and so
 *     becomes known); a row above it arrived live, so it is PENDING;
 *   - with NO anchor (empty list, or every shown row was retracted): PENDING.
 * (A backdated arrival that sorts below the last known row is shown at once: it cannot displace
 * anything the reader is looking at.)
 *
 * THREE "no anchor" cases, told apart by `known` and `items` (see `splitArrivals`):
 *   1. `known` is EMPTY (an empty first load, or every shown row was retracted and `items`
 *      went empty, which re-derives `known` to empty): unknown rows are PENDING (held);
 *   2. `known` is non-empty and `items` is EMPTY (the rows were retracted): nothing shown, and
 *      the next publish is case 1;
 *   3. `known` is non-empty, `items` is non-empty, and NONE of the known rows is in it (a
 *      resync or refetch replaced the pages wholesale: the window rolled): re-baseline, show
 *      all, nothing pending. Retracting every known row in the SAME update that brings new rows
 *      is indistinguishable from this and also shows them (accepted).
 *
 * NOT READY AGAIN. A list that settled can stop being ready (its rows withheld after a failed
 * read following a stream gap). The baseline is then DROPPED and taken afresh from the next ready
 * read: otherwise the emptied `known` would hold every returning row back as a "new story".
 *
 * AT THE TOP, with an empty list or not, `OutletHome` merges pending stories in place (nothing
 * is under the reader), so an empty home fills at once while the reader is at scroll top and
 * holds the burst behind "N new stories" once they have scrolled.
 *
 * OutletHome contract (its header): `pending` is STABLE (the same array while neither the ids
 * nor their versions change; a revised held story gets the current objects) and `onMergePending`
 * is IDEMPOTENT and clears `pending` at once. The merge callback must see the CURRENT pending
 * set whatever the effect order: `pendingRef` is written in a LAYOUT effect, and every layout
 * effect of a commit runs before any passive effect (OutletHome's merge-at-top effect is
 * passive), so no parent/child passive-effect order is relied on.
 *
 * World: participant. No UI.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HomeItem } from '../home'

const NONE: readonly HomeItem[] = []

export interface HomeArrivals {
  readonly shown: readonly HomeItem[]
  readonly pending: readonly HomeItem[]
  readonly mergePending: () => void
}

/** Same rows AND same versions: a revised held story must replace the stale object. */
function sameRows(a: readonly HomeItem[], b: readonly HomeItem[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index]
    return other !== undefined && item.id === other.id && item.headline === other.headline
      && item.updatedScenarioTime === other.updatedScenarioTime
  })
}

/** The pure split (exported for tests). */
export function splitArrivals(
  items: readonly HomeItem[],
  known: ReadonlySet<string> | null,
): { readonly shown: readonly HomeItem[]; readonly pending: readonly HomeItem[] } {
  if (known === null) return { shown: items, pending: NONE }
  let lastKnown = -1
  items.forEach((item, index) => {
    if (known.has(item.id)) lastKnown = index
  })
  // THE WINDOW ROLLED: the reader had rows, the list now has rows, and none is the same. A
  // resync or a throttled refetch replaced the pages wholesale. Re-baseline: show them all, hold
  // nothing (a jump here is accepted; an empty page is not). The old rows are NOT kept from a
  // ref: one missing from `items` may have been retracted and must never linger.
  if (known.size > 0 && items.length > 0 && lastKnown === -1) return { shown: items, pending: NONE }
  const shown: HomeItem[] = []
  const pending: HomeItem[] = []
  items.forEach((item, index) => {
    if (known.has(item.id) || (lastKnown >= 0 && index > lastKnown)) shown.push(item)
    else pending.push(item)
  })
  return {
    shown: shown.length === 0 ? NONE : shown,
    pending: pending.length === 0 ? NONE : pending,
  }
}

/** `ready`: the first read has settled (the baseline is taken then). `onMerged`: after a merge. */
export function useHomeArrivals(
  items: readonly HomeItem[],
  ready: boolean,
  onMerged?: () => void,
): HomeArrivals {
  const [known, setKnown] = useState<ReadonlySet<string> | null>(null)
  if (known === null && ready) setKnown(new Set(items.map(item => item.id)))
  else if (known !== null && !ready) setKnown(null)

  const split = useMemo(() => splitArrivals(items, known), [items, known])

  // A stable identity while the pending ids are unchanged.
  const [pending, setPending] = useState<readonly HomeItem[]>(split.pending)
  const stable = sameRows(pending, split.pending) ? pending : split.pending
  if (stable !== pending) setPending(stable)

  // Layout effect (not passive): OutletHome's merge-at-top effect is passive and runs after
  // every layout effect of this commit, so the callback below always sees the current set.
  const pendingRef = useRef<readonly HomeItem[]>(stable)
  useLayoutEffect(() => {
    pendingRef.current = stable
  }, [stable])

  // Every row actually shown becomes known; a row that left the list stops being known.
  useLayoutEffect(() => {
    if (known === null) return
    const shownIds = split.shown.map(item => item.id)
    if (shownIds.length === known.size && shownIds.every(id => known.has(id))) return
    setKnown(new Set(shownIds))
  }, [known, split.shown])

  const onMergedRef = useRef(onMerged)
  useEffect(() => {
    onMergedRef.current = onMerged
  })

  const mergePending = useCallback(() => {
    const waiting = pendingRef.current
    if (waiting.length === 0) return
    pendingRef.current = NONE
    setKnown(previous => {
      if (previous === null) return previous
      const next = new Set(previous)
      for (const item of waiting) next.add(item.id)
      return next
    })
    onMergedRef.current?.()
  }, [])

  return { shown: split.shown, pending: stable, mergePending }
}
