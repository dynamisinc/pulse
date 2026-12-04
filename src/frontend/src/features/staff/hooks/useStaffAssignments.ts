/**
 * features/staff/hooks/useStaffAssignments.ts
 * ---------------------------------------------------------------------------
 * React Query 5 query wrapper around the staff assignments read seam
 * (feature: exercise-isolation, story 05 — staff cross-exercise switcher;
 * COR-005).
 *
 * A query (not a mutation): the assignment list is a straightforward,
 * cacheable read the switcher lists on mount. `STAFF_ASSIGNMENTS_QUERY_KEY` is
 * exported so any staff surface can target/invalidate exactly this data. (A switch
 * itself reloads the console - see `useSetActiveExercise` - so it no longer needs to.)
 *
 * World: STAFF. Pure data hook — no UI, no COBRA.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { getStaffAssignments, type StaffAssignmentError } from '../services/staffAssignmentsService'
import type { Enrollment } from '../types'

/** The query key this hook uses. */
export const STAFF_ASSIGNMENTS_QUERY_KEY = ['staff', 'assignments'] as const

/**
 * Lists the authenticated staff user's own exercise assignments. Exposes the
 * standard React Query `isPending` / `isSuccess` / `data` / `isError` /
 * `error` state the switcher renders against.
 */
export function useStaffAssignments(): UseQueryResult<Enrollment[], StaffAssignmentError> {
  return useQuery<Enrollment[], StaffAssignmentError>({
    queryKey: STAFF_ASSIGNMENTS_QUERY_KEY,
    queryFn: getStaffAssignments,
  })
}
