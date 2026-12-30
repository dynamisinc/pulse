/**
 * features/weather/staff/hooks/useStartingZone.ts
 * ---------------------------------------------------------------------------
 * "Add item at…" (weather story 12): a weather editor starts a new draft on the zone the controller
 * clicked. STAFF world, no UI.
 *
 * The slug comes from the URL, so it is UNTRUSTED (XC-001): it is only compared with the editor's
 * own `useStaffZones()` list. Not there (unknown, deleted, another exercise's) or the list failed:
 * the request is dropped in silence and the editor keeps "Choose a zone". It is settled once, on
 * the first answer of the zone read (not a cached copy still being re-read), so a later refetch or
 * a retry never applies it.
 */

import { useEffect } from 'react'
import type { NewDraftStart } from '@/features/controller/content/kindEditors'
import type { WeatherZoneDto } from '../../contract'
import type { UseZonesResult } from '../../hooks/useZones'

export function useStartingZone(
  start: NewDraftStart | undefined,
  zones: UseZonesResult,
  readOnly: boolean,
  /** Puts `zone` in the editor's form and returns the draft patch; nothing if one is chosen. */
  apply: (zone: WeatherZoneDto) => Parameters<NewDraftStart['settle']>[0],
): void {
  // No dependency list: `apply` reads this render's form, and `settle` acts only once.
  useEffect(() => {
    if (start === undefined || readOnly || zones.status === 'loading' || zones.isFetching) return
    const zone = zones.zones?.find(candidate => candidate.slug === start.zone)
    start.settle(zone === undefined ? undefined : apply(zone))
  })
}
