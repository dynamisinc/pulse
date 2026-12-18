/**
 * features/orgDirectory/hooks/useOrgPeople.ts
 * ---------------------------------------------------------------------------
 * React Query hooks for the org people directory (story 19, #574): the paged/searchable list and
 * the three actions. Every mutation settles by invalidating the whole `['org','people']` family, so
 * the table refetches after success AND after a 409/404 (the row on screen is then stale). STAFF
 * world; pure data hooks.
 */

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query'
import {
  deleteOrgPerson,
  inviteExistingOrgPerson,
  inviteOrgPerson,
  issuePasswordResetLink,
  listOrgPeople,
  updateOrgPerson,
  updateOrgPersonEmail,
  updateOrgPersonName,
  type OrgPeopleError,
} from '../services/orgPeopleService'
import type {
  OrgInviteExistingRequest,
  OrgInviteRequest,
  OrgInviteResult,
  OrgPeoplePage,
  OrgPeopleQuery,
  OrgPerson,
  OrgPersonPatch,
  PasswordResetResult,
} from '../types'
import { STAFF_PROFILE_QUERY_KEY } from '@/features/staffAccount/hooks/useStaffProfile'

/** Prefix of every directory query; invalidating it refetches the visible page. */
export const ORG_PEOPLE_QUERY_KEY = ['org', 'people'] as const

/** One page of the directory; the previous page stays on screen while the next loads. */
export function useOrgPeople(query: OrgPeopleQuery): UseQueryResult<OrgPeoplePage, OrgPeopleError> {
  return useQuery<OrgPeoplePage, OrgPeopleError>({
    queryKey: [...ORG_PEOPLE_QUERY_KEY, query.search, query.page, query.pageSize],
    queryFn: () => listOrgPeople(query),
    placeholderData: keepPreviousData,
  })
}

/** PATCH one person (grant/revoke org admin, disable/enable). */
export function useUpdateOrgPerson(): UseMutationResult<
  OrgPerson,
  OrgPeopleError,
  { personId: string; patch: OrgPersonPatch }
> {
  const queryClient = useQueryClient()
  return useMutation<OrgPerson, OrgPeopleError, { personId: string; patch: OrgPersonPatch }>({
    mutationFn: ({ personId, patch }) => updateOrgPerson(personId, patch),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ORG_PEOPLE_QUERY_KEY }),
  })
}

/**
 * Issues a reset link. Resolves to `{ resetUrl, emailed }`: the one-time URL while email is off,
 * or `null` plus whether it was emailed once a mailer is configured (#895). `gcTime: 0` so a link
 * is dropped from the mutation cache as soon as the dialog that shows it unmounts, instead of
 * lingering for the default five minutes (the link is a bearer credential, shown once).
 */
export function useIssuePasswordReset(): UseMutationResult<
  PasswordResetResult,
  OrgPeopleError,
  string
> {
  return useMutation<PasswordResetResult, OrgPeopleError, string>({
    mutationFn: (personId: string) => issuePasswordResetLink(personId),
    gcTime: 0,
  })
}

/**
 * Invites a person. Resolves to the one-time link result; the directory refetches on success
 * (a new person appears) and on failure (a 409 means the row on screen may be stale). `gcTime: 0`
 * drops the link from the mutation cache once the dialog unmounts.
 */
export function useInviteOrgPerson(): UseMutationResult<
  OrgInviteResult,
  OrgPeopleError,
  OrgInviteRequest
> {
  const queryClient = useQueryClient()
  return useMutation<OrgInviteResult, OrgPeopleError, OrgInviteRequest>({
    mutationFn: (request: OrgInviteRequest) => inviteOrgPerson(request),
    gcTime: 0,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ORG_PEOPLE_QUERY_KEY }),
  })
}

/**
 * Invites an EXISTING person by id and sets their email (#849). Same cache rules as
 * `useInviteOrgPerson`: refetch on settle, drop the link (`gcTime: 0`) once the dialog unmounts.
 */
export function useInviteExistingOrgPerson(): UseMutationResult<
  OrgInviteResult,
  OrgPeopleError,
  OrgInviteExistingRequest
> {
  const queryClient = useQueryClient()
  return useMutation<OrgInviteResult, OrgPeopleError, OrgInviteExistingRequest>({
    mutationFn: (request: OrgInviteExistingRequest) => inviteExistingOrgPerson(request),
    gcTime: 0,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ORG_PEOPLE_QUERY_KEY }),
  })
}

/** One field of the edit-details dialog (#884): the name or the email, one PATCH each. */
export interface EditPersonFieldRequest {
  readonly personId: string
  readonly field: 'displayName' | 'email'
  readonly value: string
}

/**
 * PATCH one detail field (name or email). The edit dialog calls it once per changed field, name
 * first. Refetches the directory on settle, including after a failure (a 409/404 means the row on
 * screen is stale).
 */
export function useEditOrgPersonField(): UseMutationResult<
  OrgPerson,
  OrgPeopleError,
  EditPersonFieldRequest
> {
  const queryClient = useQueryClient()
  return useMutation<OrgPerson, OrgPeopleError, EditPersonFieldRequest>({
    mutationFn: ({ personId, field, value }) =>
      field === 'displayName'
        ? updateOrgPersonName(personId, value)
        : updateOrgPersonEmail(personId, value),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ORG_PEOPLE_QUERY_KEY })
      // #886: an admin editing their OWN name here must see it in the header too.
      void queryClient.invalidateQueries({ queryKey: STAFF_PROFILE_QUERY_KEY })
    },
  })
}

/**
 * DELETE one person (#885). Refetches the directory on settle, including after a failure (a
 * 404/409 means the row on screen is stale).
 */
export function useDeleteOrgPerson(): UseMutationResult<void, OrgPeopleError, string> {
  const queryClient = useQueryClient()
  return useMutation<void, OrgPeopleError, string>({
    mutationFn: (personId: string) => deleteOrgPerson(personId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ORG_PEOPLE_QUERY_KEY }),
  })
}
