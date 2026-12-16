/**
 * features/weather/components/site/useNewAlertArrivals.ts
 * ---------------------------------------------------------------------------
 * The running count of alerts that ARRIVED in the current group since the page first showed
 * (weather-source story 08, #759; NFR-001). It feeds the page's one `LiveRegionAnnouncer`, which
 * announces the delta politely, coalesced to one sentence per window.
 *
 *  - The first render is the BASELINE: everything already there is never announced.
 *  - An alert is counted ONCE, by id, the first time it is in the current group. A refetch that
 *    returns it again, a pending alert becoming active, or an alert leaving and returning is not a
 *    new arrival, so the same alert is never announced twice.
 *  - Emergency alerts keep their assertive announcement in the shell's alert bar; this count says
 *    only that a new alert is on the page (no headline), so the two never repeat each other.
 *
 * Pure state, no timers (the announcer owns the coalescing). World: participant.
 */

import { useState } from 'react'

export function useNewAlertArrivals(currentIds: readonly string[]): number {
  const [seen, setSeen] = useState(() => ({ ids: new Set(currentIds), count: 0 }))
  const fresh = currentIds.filter(id => !seen.ids.has(id))
  if (fresh.length > 0) {
    // The supported "adjust state while rendering" pattern: idempotent, settles in one pass.
    setSeen({ ids: new Set([...seen.ids, ...fresh]), count: seen.count + fresh.length })
  }
  return seen.count
}
