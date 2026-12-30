/**
 * features/controller/alerts/useStaffAlerts.ts
 * ---------------------------------------------------------------------------
 * The active alerts as staff see them, polling like the other staff lists. STAFF world, no UI.
 * The exercise id is a cache key only (never sent, COR-001).
 */

import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { clearStaffAlert, fetchStaffAlerts, type StaffAlert } from './staffAlertsService'

export const STAFF_ALERTS_POLL_MS = 5000

const NO_ALERTS: readonly StaffAlert[] = []

export interface UseStaffAlertsResult {
  /** The last set read; kept across a failed read. */
  readonly alerts: readonly StaffAlert[]
  /** The latest read failed, so `alerts` may be out of date. */
  readonly failed: boolean
  readonly refresh: () => Promise<void>
  /** Resolves to false when the alert was already off the bar. */
  readonly clear: (id: string) => Promise<boolean>
}

export function useStaffAlerts(): UseStaffAlertsResult {
  const { exerciseId } = useExerciseContext()
  const client = useQueryClient()
  const { data, isError } = useQuery({
    queryKey: ['staff-alerts', exerciseId],
    queryFn: ({ signal }) => fetchStaffAlerts(signal),
    refetchInterval: STAFF_ALERTS_POLL_MS,
    staleTime: 0,
  })

  const refresh = useCallback(
    () => client.invalidateQueries({ queryKey: ['staff-alerts', exerciseId] }),
    [client, exerciseId],
  )
  const clear = useCallback(async (id: string) => {
    const cleared = await clearStaffAlert(id)
    await refresh()
    return cleared
  }, [refresh])

  return { alerts: data ?? NO_ALERTS, failed: isError, refresh, clear }
}
