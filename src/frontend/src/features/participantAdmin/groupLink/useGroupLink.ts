/**
 * features/participantAdmin/groupLink/useGroupLink.ts
 * ---------------------------------------------------------------------------
 * React Query over `groupLinkService` (feature: easy-login, story 15). The key carries the
 * active exercise id, so a switch never paints another exercise's link (COR-001). While the
 * link is open the count is re-read every 10 s, and a new guest refreshes the roster too, so
 * staff watch people arrive without reloading. World: STAFF.
 */

import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { rosterQueryKey } from '../hooks/useRoster'
import {
  createGroupLink,
  getGroupLink,
  replaceGroupLink,
  updateGroupLink,
  type GroupLinkError,
} from './groupLinkService'
import type { GroupLinkStatusDto, GroupLinkUpdate } from './types'

export const GROUP_LINK_POLL_MS = 10_000

export type GroupLinkChange =
  | { readonly kind: 'create' }
  | { readonly kind: 'replace' }
  | { readonly kind: 'update'; readonly update: GroupLinkUpdate }

function send(change: GroupLinkChange): Promise<GroupLinkStatusDto> {
  if (change.kind === 'create') return createGroupLink()
  if (change.kind === 'replace') return replaceGroupLink()
  return updateGroupLink(change.update)
}

export function groupLinkQueryKey(exerciseId: string) {
  return ['staff', 'group-link', exerciseId] as const
}

export function useGroupLink() {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const queryKey = groupLinkQueryKey(exerciseId)

  const query = useQuery<GroupLinkStatusDto, GroupLinkError>({
    queryKey,
    queryFn: getGroupLink,
    retry: (count, error) => count < 2 && (error.status === undefined || error.status >= 500),
    staleTime: 0,
    refetchInterval: current =>
      current.state.data?.link?.state === 'open' ? GROUP_LINK_POLL_MS : false,
  })

  const joined = query.data?.link?.joinedCount
  const seenRef = useRef(joined)
  useEffect(() => {
    const before = seenRef.current
    seenRef.current = joined
    if (before !== undefined && joined !== undefined && joined !== before) {
      void queryClient.invalidateQueries({ queryKey: rosterQueryKey(exerciseId) })
    }
  }, [joined, exerciseId, queryClient])

  const change = useMutation<GroupLinkStatusDto, GroupLinkError, GroupLinkChange>({
    mutationFn: send,
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: status => queryClient.setQueryData(queryKey, status),
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  })

  return { query, change }
}
