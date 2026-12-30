/**
 * features/weather/staff/hooks/useStartingZone.ts
 * ---------------------------------------------------------------------------
 * "Add item at…" (weather story 12): a weather editor starts a new draft on the zone the controller
 * clicked. STAFF world, no UI.
 *
 * The slug comes from the URL, so it is UNTRUSTED (XC-001): it is only compared with the editor's
 * own `useStaffZones()` list. Not there (unknown, deleted, another exercise's) or the read failed:
 * the request is dropped in silence and the editor starts with no zone. It is settled once, on the
 * first read that answers AFTER the editor mounted (call `useStaffZones` with `freshOnMount`): a
 * cached copy, however new, could still hold a zone deleted since. A later refetch or a retry
 * never applies it.
 */

import { useEffect } from 'react'
import type {
  ContentEditableFields,
  NewDraftStart,
} from '@/features/controller/content/kindEditors'
import type { WeatherZoneDto } from '../../contract'
import type { UseStaffZonesResult } from './useStaffZones'

export function useStartingZone(
  start: NewDraftStart | undefined,
  zones: UseStaffZonesResult,
  readOnly: boolean,
  /** Puts `zone` in the editor's form and returns the draft patch; nothing if one is chosen. */
  apply: (zone: WeatherZoneDto) => Partial<ContentEditableFields> | undefined,
): void {
  // No dependency list: `apply` reads this render's form, and `settle` acts only once.
  useEffect(() => {
    if (start === undefined || readOnly || !zones.isFetchedAfterMount || zones.isFetching) return
    // A failed re-read leaves only the cached list, which is not good enough.
    const zone = zones.error
      ? undefined
      : zones.zones?.find(candidate => candidate.slug === start.zone)
    // `settle` runs the thunk only if the request is unspent, so form and draft cannot diverge.
    start.settle(zone === undefined ? undefined : () => apply(zone))
  })
}
