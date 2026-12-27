/**
 * features/controller/directMessages/useStaffDmAvailability.ts
 * ---------------------------------------------------------------------------
 * Whether the server offers staff direct messages (story 05, dark launch). The probe is the staff
 * list endpoint itself (one row): 404 = switched off; 401/403 = not for this session. Either way
 * the page and its launcher entry are absent. A transient failure after a good answer keeps the
 * page; a failure before any answer keeps it unlisted.
 */

import { useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import { listStaffConversations } from './dmStaffService'
import { retryServerFaultOnce, staffDmKeys } from './dmStaffQueries'

/** How often the probe re-asks, so switching the feature on or off shows without a reload. */
export const STAFF_DM_PROBE_MS = 60_000

export type StaffDmAvailability = 'resolving' | 'available' | 'unavailable' | 'error'

export function isStaffDmRefusal(error: unknown): boolean {
  if (!isAxiosError(error)) return false
  const status = error.response?.status
  return status === 401 || status === 403 || status === 404
}

export function useStaffDmAvailability(): {
  readonly status: StaffDmAvailability
  readonly retry: () => void
} {
  const { exerciseId } = useExerciseContext()
  const query = useQuery({
    queryKey: staffDmKeys.availability(exerciseId),
    queryFn: async () => {
      await listStaffConversations({ needsReply: false, personaId: '' }, undefined, 1)
      return true
    },
    staleTime: STAFF_DM_PROBE_MS / 2,
    refetchInterval: STAFF_DM_PROBE_MS,
    retry: retryServerFaultOnce,
  })
  const retry = () => void query.refetch()
  if (isStaffDmRefusal(query.error)) return { status: 'unavailable', retry }
  if (query.data === true) return { status: 'available', retry }
  return { status: query.isError ? 'error' : 'resolving', retry }
}
