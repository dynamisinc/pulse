/**
 * features/controller/directMessages/useStaffDmAvailability.ts
 * ---------------------------------------------------------------------------
 * Whether the server offers staff direct messages (story 05, dark launch). The probe is the staff
 * list endpoint itself (one row, `dmStaffProbe`).
 *  - Before it has answered: 401/403/404 = not offered; any other failure = not listed either.
 *  - After it has answered: the page is kept through a 401, a network error or a 5xx, so a
 *    transient token refresh failure loses no draft (a real sign-out is the session layer's).
 *    A 403/404 is a definite answer (`data` false): the page goes and stays gone until the server
 *    answers with the list again.
 */

import { useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { retryServerFaultOnce, staffDmKeys } from './dmStaffKeys'
import { probeStaffDms } from './dmStaffProbe'
import { useLatchedError } from './useLatchedError'

/** How often the probe re-asks, so switching the feature on or off shows without a reload. */
export const STAFF_DM_PROBE_MS = 60_000

export type StaffDmAvailability = 'resolving' | 'available' | 'unavailable' | 'error'

function statusOf(error: unknown): number | undefined {
  return isAxiosError(error) ? error.response?.status : undefined
}

export function useStaffDmAvailability(): {
  readonly status: StaffDmAvailability
  readonly retry: () => void
} {
  const { exerciseId } = useExerciseContext()
  const queryKey = staffDmKeys.availability(exerciseId)
  const query = useQuery({
    queryKey,
    queryFn: probeStaffDms,
    staleTime: STAFF_DM_PROBE_MS / 2,
    refetchInterval: STAFF_DM_PROBE_MS,
    retry: retryServerFaultOnce,
  })
  const status = statusOf(useLatchedError(query, queryKey))
  const retry = () => void query.refetch()
  if (query.data !== undefined) {
    return { status: query.data ? 'available' : 'unavailable', retry }
  }
  if (status === 401) return { status: 'unavailable', retry }
  return { status: query.errorUpdateCount > 0 ? 'error' : 'resolving', retry }
}
