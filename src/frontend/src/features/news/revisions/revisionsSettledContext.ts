/**
 * features/news/revisions/revisionsSettledContext.ts
 * ---------------------------------------------------------------------------
 * The context and hooks behind `RevisionsSettledProvider` (see `RevisionsSettled.tsx`): the
 * container's "first read after mount has settled" signal for the correction slot (news 08,
 * W-001). Without a provider the value is `true` (the slot baselines at mount).
 * `useSettledSinceMount` derives it from the query's `isFetching`: the first render of a mounted
 * read is fetching (cached or not), so the first observed `false` is the settle, and it never
 * goes back to false for this mount.
 * World: participant. No UI.
 */

import { createContext, useContext, useEffect, useState } from 'react'

export const RevisionsSettledContext = createContext(true)

export const useRevisionsSettled = (): boolean => useContext(RevisionsSettledContext)

/** True from the first moment the read is observed NOT fetching, for the rest of this mount. */
export function useSettledSinceMount(isFetching: boolean): boolean {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (!isFetching) setSettled(true)
  }, [isFetching])
  return settled
}
