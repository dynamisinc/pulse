/**
 * features/weather/staff/hooks/useStaffZones.ts
 * ---------------------------------------------------------------------------
 * `useStaffZones()`: the zones the weather EDITORS list, from the staff route (not channel-gated,
 * see `services/staffZones.ts`). Same result shape as the participant `useZones()` (which stays
 * unchanged for the participant site), with status `loading | ready | error`; there is no
 * `not-found` here because the staff route has no channel 404. The key lives under the weather
 * read root, keyed by the session's exercise id for the cache only (XC-001).
 *
 * `freshOnMount` re-reads a cached list when this observer mounts, however new the copy is, and
 * `isFetchedAfterMount` says when a read has answered since (the link's starting zone waits for
 * it). Without it the cache behaves as usual.
 *
 * World: staff data (no UI).
 */

import { useQuery } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { weatherReadKey } from '../../hooks/weatherQueryKeys'
import type { UseZonesResult } from '../../hooks/useZones'
import { fetchStaffZones } from '../services/staffZones'

export interface UseStaffZonesResult extends UseZonesResult {
  /** A read (answered or failed) has finished since this hook mounted. */
  readonly isFetchedAfterMount: boolean
}

export function useStaffZones(
  { freshOnMount = false }: { readonly freshOnMount?: boolean } = {},
): UseStaffZonesResult {
  const { exerciseId } = useExerciseContext()
  const { data, isError, isFetching, isFetchedAfterMount, error, refetch } = useQuery({
    queryKey: [...weatherReadKey(exerciseId), 'staff-zones'],
    queryFn: ({ signal }) => fetchStaffZones(signal, exerciseId),
    ...(freshOnMount ? { refetchOnMount: 'always' as const } : {}),
  })
  let status: UseZonesResult['status'] = 'loading'
  if (data !== undefined) status = 'ready'
  else if (isError) status = 'error'
  return { status, zones: data, isFetching, isFetchedAfterMount, error, refetch }
}
