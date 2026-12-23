/**
 * features/press/approval/useApprovals.ts
 * ---------------------------------------------------------------------------
 * The approval queries (press-room story 10). Approval requests send no stream frame, so the
 * inbox and an open review POLL (the fallback path, NFR-003). Every key is scoped by the
 * session's exercise (XC-001); the id is never sent.
 *
 *  - `useApprovalInbox()`      what is routed to me (empty for a non-approver, who is not polled).
 *  - `useApprovalReview(id)`   one release under review.
 *  - `useReleaseAudit(id)`     the author org's wire record of one release.
 *  - `useReturnedReleases()`   my orgs' releases that were returned (the author's rows).
 *
 * World: participant (data only). No UI.
 */

import { useQuery } from '@tanstack/react-query'
import { api } from '@/core/services/api'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ReleaseAuthorDto } from '../contract'
import { PressApiError, PressContractError, readReleaseAuthorDto, useReleaseOrgs } from '../data'
import { pressRootKey } from '../data/pressKeys'
import { withPressMock } from '../mocks'
import { fetchApprovalDetail, fetchApprovalInbox, fetchReleaseAudit } from './approvalApi'

export const APPROVAL_POLL_MS = 15_000
export const AUTHOR_POLL_MS = 10_000
/** The badge and desk strip poll slower than the approval pages themselves (load). */
export const DESK_POLL_MS = 45_000

export const approvalInboxKey = (exerciseId: string) =>
  [...pressRootKey(exerciseId), 'approvals'] as const
export const approvalReviewKey = (exerciseId: string, releaseId: string) =>
  [...pressRootKey(exerciseId), 'approval', releaseId] as const
export const releaseAuditKey = (exerciseId: string, releaseId: string) =>
  [...pressRootKey(exerciseId), 'audit', releaseId] as const
export const returnedReleasesKey = (exerciseId: string) =>
  [...pressRootKey(exerciseId), 'returned'] as const

/** A refusal that asking again will not cure. */
const isDenied = (error: unknown) =>
  error instanceof PressApiError && [401, 403, 404].includes(error.status ?? 0)

const retry = (count: number, error: unknown) => count < 2 && !isDenied(error)

/** Polling stops once the server has refused. */
const pollEvery = (ms: number) =>
  (query: { readonly state: { readonly error: unknown } }) =>
    isDenied(query.state.error) ? false : ms

export function useApprovalInbox(intervalMs = APPROVAL_POLL_MS) {
  const { exerciseId } = useExerciseContext()
  return useQuery({
    queryKey: approvalInboxKey(exerciseId),
    queryFn: ({ signal }) => fetchApprovalInbox(signal),
    // Not an approver: stop asking. The next mount or window focus checks again.
    refetchInterval: query => (
      query.state.data?.isApprover === false ? false : pollEvery(intervalMs)(query)
    ),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    retry,
  })
}

export function useApprovalReview(releaseId: string) {
  const { exerciseId } = useExerciseContext()
  return useQuery({
    queryKey: approvalReviewKey(exerciseId, releaseId),
    queryFn: ({ signal }) => fetchApprovalDetail(releaseId, signal),
    refetchInterval: pollEvery(APPROVAL_POLL_MS),
    refetchOnMount: 'always',
    retry,
  })
}

/** `poll`: re-read while a decision is awaited. */
export function useReleaseAudit(releaseId: string | null, poll = false) {
  const { exerciseId } = useExerciseContext()
  return useQuery({
    queryKey: releaseAuditKey(exerciseId, releaseId ?? ''),
    queryFn: ({ signal }) => fetchReleaseAudit(releaseId ?? '', signal),
    enabled: releaseId !== null,
    refetchInterval: poll ? pollEvery(AUTHOR_POLL_MS) : false,
    retry,
  })
}

async function fetchReturned(signal?: AbortSignal): Promise<readonly ReleaseAuthorDto[]> {
  const { data } = await api.get<unknown>(
    '/press/releases',
    withPressMock({ params: { state: 'returned' }, ...(signal ? { signal } : {}) }),
  )
  if (!Array.isArray(data)) throw new PressContractError('release list')
  return data.map(readReleaseAuthorDto)
}

export function useReturnedReleases(intervalMs = APPROVAL_POLL_MS): readonly ReleaseAuthorDto[] {
  const { exerciseId } = useExerciseContext()
  const membership = useReleaseOrgs()
  const member = membership.status === 'ready'
  const query = useQuery({
    queryKey: returnedReleasesKey(exerciseId),
    queryFn: ({ signal }) => fetchReturned(signal),
    enabled: member,
    refetchInterval: pollEvery(intervalMs),
    refetchOnMount: 'always',
    retry,
  })
  if (!member) return []
  const mine = new Set(membership.orgs.map(o => o.personaId))
  return (query.data ?? []).filter(r => r.state === 'returned' && mine.has(r.orgPersonaId))
}
