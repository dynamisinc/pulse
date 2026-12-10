/**
 * features/news/containers/useHomeArrivals.ts
 * ---------------------------------------------------------------------------
 * Splits the live list into what the reader is SHOWN and what is PENDING (news-network 02;
 * NFR-002; OutletHome's hand-off). `useContentList` merges a published story into `items` at
 * once, but a story must not jump the list under a reader who has scrolled; so the container
 * holds a set of KNOWN ids (everything on screen) and anything else that sorts ABOVE the last
 * known row is a live arrival: it waits in `pending` until `onMergePending`.
 *
 * What counts as an arrival. An unknown row BELOW the last known row is an older page that
 * "Load more" just fetched, which the reader asked for, so it is shown. An unknown row above
 * it is a story that arrived live. (A backdated arrival that sorts below the last known row is
 * shown at once: it cannot displace anything the reader is looking at.) Before the first
 * read settles nothing is pending, and the first settled list is all "known".
 *
 * OutletHome contract (its header): `pending` is STABLE (the same array while its ids do not
 * change, and one shared empty array otherwise); `onMergePending` is IDEMPOTENT and clears
 * `pending` synchronously (a ref is emptied at once, state follows).
 *
 * World: participant. No UI.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HomeItem } from '../home'

const NONE: readonly HomeItem[] = []

export interface HomeArrivals {
  readonly shown: readonly HomeItem[]
  readonly pending: readonly HomeItem[]
  readonly mergePending: () => void
}

function sameIds(a: readonly HomeItem[], b: readonly HomeItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item.id === b[index]?.id)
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
  const shown: HomeItem[] = []
  const pending: HomeItem[] = []
  items.forEach((item, index) => {
    if (known.has(item.id) || index > lastKnown) shown.push(item)
    else pending.push(item)
  })
  return { shown, pending: pending.length === 0 ? NONE : pending }
}

/** `ready`: the first read has settled (the baseline is taken then). `onMerged`: after a merge. */
export function useHomeArrivals(
  items: readonly HomeItem[],
  ready: boolean,
  onMerged?: () => void,
): HomeArrivals {
  const [known, setKnown] = useState<ReadonlySet<string> | null>(null)
  if (known === null && ready) setKnown(new Set(items.map(item => item.id)))

  const split = useMemo(() => splitArrivals(items, known), [items, known])

  // A stable identity while the pending ids are unchanged.
  const [pending, setPending] = useState<readonly HomeItem[]>(split.pending)
  const stable = sameIds(pending, split.pending) ? pending : split.pending
  if (stable !== pending) setPending(stable)

  const pendingRef = useRef<readonly HomeItem[]>(stable)
  useEffect(() => {
    pendingRef.current = stable
  }, [stable])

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
