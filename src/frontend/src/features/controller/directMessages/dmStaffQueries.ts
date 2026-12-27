/**
 * features/controller/directMessages/dmStaffQueries.ts
 * ---------------------------------------------------------------------------
 * React Query polling for the staff DM page (story 05; no realtime). Both reads are infinite
 * queries: every refetch (poll) RE-WALKS the loaded pages starting from page 1, taking each
 * cursor from the page just read, so a stored `nextBefore` is never continued (Gate 1 SG-005).
 * "Load older" adds one page. Keys carry the exercise id (COR-001).
 */

import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useExerciseContext } from '@/core/exerciseContext'
import {
  THREAD_PAGE_SIZE,
  listStaffConversations,
  listStaffMessages,
} from './dmStaffService'
import type { StaffDmFilters } from './types'

export const STAFF_DM_POLL_MS = 10_000

export const staffDmKeys = {
  all: (exerciseId: string) => ['staffDms', exerciseId] as const,
  availability: (exerciseId: string) => ['staffDms', exerciseId, 'availability'] as const,
  list: (exerciseId: string, filters: StaffDmFilters) =>
    ['staffDms', exerciseId, 'list', filters.needsReply, filters.personaId] as const,
  thread: (exerciseId: string, conversationId: string) =>
    ['staffDms', exerciseId, 'thread', conversationId] as const,
}

/** 4xx answers will not change by asking again at once. */
export function retryServerFaultOnce(count: number, error: unknown): boolean {
  const status = isAxiosError(error) ? error.response?.status : undefined
  if (status !== undefined && status < 500) return false
  return count < 1
}

export function useStaffConversations(filters: StaffDmFilters) {
  const { exerciseId } = useExerciseContext()
  return useInfiniteQuery({
    queryKey: staffDmKeys.list(exerciseId, filters),
    queryFn: ({ pageParam }) => listStaffConversations(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.nextBefore ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: STAFF_DM_POLL_MS,
    staleTime: 0,
    retry: retryServerFaultOnce,
  })
}

export function useStaffThread(conversationId: string) {
  const { exerciseId } = useExerciseContext()
  return useInfiniteQuery({
    queryKey: staffDmKeys.thread(exerciseId, conversationId),
    queryFn: ({ pageParam }) => listStaffMessages(conversationId, pageParam),
    initialPageParam: undefined as number | undefined,
    // A full page may have older messages before its first (oldest) one.
    getNextPageParam: page => {
      const oldest = page[0]?.sequence
      return page.length === THREAD_PAGE_SIZE && oldest !== undefined && oldest > 1
        ? oldest
        : undefined
    },
    refetchInterval: STAFF_DM_POLL_MS,
    staleTime: 0,
    retry: retryServerFaultOnce,
  })
}
