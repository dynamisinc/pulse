/**
 * features/staffAccount/hooks/useStaffProfile.ts
 * ---------------------------------------------------------------------------
 * React Query hooks for the signed-in staff member's own profile (story 31, #886).
 *
 * ## One cache entry, keyed by the person
 * `['staff', 'me', actingHumanId]`. The PATCH answer is written straight into that entry
 * (`setQueryData`), so every reader (the account button in the header, the identity badge via
 * `useControllerIdentity().callSign`, the console chrome) shows the new name at once, without a
 * reload or a refetch. Signing out clears the whole query cache (`endSession`), and a different
 * person has a different key, so a stale name never carries over.
 *
 * ## Safe without a QueryClient
 * `useStaffDisplayName` is read by `useControllerIdentity`, which many components and suites use
 * with no `QueryClientProvider`. It therefore reads the client OPTIONALLY: with none it returns
 * `''` (the role-only label every surface showed before #886) instead of throwing.
 *
 * Fetched only for a real staff-world session (never for the participant-world dev mock or a
 * participant): the route refuses anything else. STAFF world; pure data hooks.
 */

import { useContext } from 'react'
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query'
import { isParticipantRole } from '@/core/auth/roles'
import { useOptionalSession } from '@/core/auth/session'
import type { Session } from '@/core/auth/sessionResolver'
import {
  getStaffProfile,
  updateStaffDisplayName,
  type StaffProfile,
  type StaffProfileError,
} from '../services/staffProfileService'

/** Prefix of every own-profile query. */
export const STAFF_PROFILE_QUERY_KEY = ['staff', 'me'] as const

/** The own-profile key for a session's person. */
export function staffProfileQueryKey(actingHumanId: string): readonly unknown[] {
  return [...STAFF_PROFILE_QUERY_KEY, actingHumanId]
}

/** Whether `session` is a real staff-world session (the only kind the route serves). */
export function isStaffSession(session: Session | undefined): session is Session {
  return session !== undefined
    && session.world === 'staff'
    && !isParticipantRole(session.role)
    && session.isReadOnly !== true
}

// Never used for a fetch (its query is always disabled): it only satisfies the hook rules when
// there is no provider, so `useStaffDisplayName` can call `useQuery` unconditionally.
const DETACHED_CLIENT = new QueryClient()

function profileQueryOptions(session: Session | undefined, enabled: boolean) {
  return {
    queryKey: staffProfileQueryKey(session?.actingHumanId ?? ''),
    queryFn: getStaffProfile,
    enabled: enabled && isStaffSession(session),
    staleTime: 5 * 60 * 1000,
  }
}

/** The signed-in staff member's own profile. Needs a `QueryClientProvider`. */
export function useStaffProfile(): UseQueryResult<StaffProfile, StaffProfileError> {
  const session = useOptionalSession()
  return useQuery<StaffProfile, StaffProfileError>(profileQueryOptions(session, true))
}

/**
 * The signed-in staff member's display name, or `''` while unknown (loading, failed, no staff
 * session, or no `QueryClientProvider`).
 */
export function useStaffDisplayName(): string {
  const session = useOptionalSession()
  const client = useContext(QueryClientContext)
  const query = useQuery<StaffProfile, StaffProfileError>(
    profileQueryOptions(session, client !== undefined),
    client ?? DETACHED_CLIENT,
  )
  return query.data?.displayName ?? ''
}

/** Changes the caller's own display name and writes the answer into the profile cache. */
export function useUpdateStaffDisplayName():
UseMutationResult<StaffProfile, StaffProfileError, string> {
  const queryClient = useQueryClient()
  const session = useOptionalSession()
  return useMutation<StaffProfile, StaffProfileError, string>({
    mutationFn: displayName => updateStaffDisplayName(displayName),
    onSuccess: profile => {
      if (session !== undefined) {
        queryClient.setQueryData(staffProfileQueryKey(session.actingHumanId), profile)
      }
    },
  })
}
