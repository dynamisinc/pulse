/**
 * features/participant-shell/components/AlertBar/useActiveAlerts.ts
 * ---------------------------------------------------------------------------
 * A READ-ONLY view of the active alert set, for readers beside the bar (the
 * portal's world state and Alerts link; exercise-portal stories 13/14).
 *
 * It observes the same query as `useAlerts()` and has NO effect: no hub
 * subscription and no refetch of its own. The alert bar, always mounted by
 * `ShellLayout`, owns the subscription and keeps the cached set current, so
 * one hub reconnect is one `GET /alerts`, however many readers there are.
 * Without a mounted bar the set is read once and never updated by push.
 *
 * World: participant. No UI.
 */

import { useQuery } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { Alert } from './alertTypes'
import { alertsQueryKey, fetchAlerts } from './alertsSource'
import { NO_ALERTS, selectSortedAlerts } from './useAlerts'

export function useActiveAlerts(): readonly Alert[] {
  const { exerciseId } = useExerciseContext()
  const { data } = useQuery({
    queryKey: alertsQueryKey(exerciseId),
    queryFn: ({ signal }) => fetchAlerts(signal),
    select: selectSortedAlerts,
    // A reader arriving after the bar takes the cached set rather than reading again.
    refetchOnMount: false,
  })
  return data ?? NO_ALERTS
}
