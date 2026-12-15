/**
 * features/staff/hooks/useOrgScopeStatus.ts
 * ---------------------------------------------------------------------------
 * Whether the signed-in staff member is an org admin right now (#835), read live from
 * `GET /api/staff/org-scope`. Used only to offer "Back to organization" from inside an exercise:
 * an exercise-bound session carries its enrollment role, never `orgAdmin`. At org scope the answer
 * is already known (the session IS `orgAdmin`), so callers pass `enabled: false` there.
 *
 * World: STAFF. Pure data hook - no UI.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { getOrgScopeStatus, type StaffAssignmentError } from '../services/staffAssignmentsService'

/** The query key this hook uses. */
export const ORG_SCOPE_STATUS_QUERY_KEY = ['staff', 'org-scope'] as const

/** The live org-admin flag; `enabled` false skips the request. */
export function useOrgScopeStatus(enabled: boolean): UseQueryResult<boolean, StaffAssignmentError> {
  return useQuery<boolean, StaffAssignmentError>({
    queryKey: ORG_SCOPE_STATUS_QUERY_KEY,
    queryFn: getOrgScopeStatus,
    enabled,
    // A grant change is rare and the server re-checks on return; no need to refetch on focus.
    staleTime: 60_000,
  })
}
