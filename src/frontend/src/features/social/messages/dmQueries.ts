/**
 * features/social/messages/dmQueries.ts
 * ---------------------------------------------------------------------------
 * React Query polling for DMs (story 04; push delivery is story 07). The open
 * thread polls about every 4 s and the list about every 10 s; React Query stops
 * both while the tab is hidden (`refetchIntervalInBackground` stays false).
 * Every key carries the exercise and persona id, so one identity's cache can
 * never be shown to another (XC-001).
 */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { listConversations, listMessages } from './dmService'
import type { DmConversation, DmMessage } from './types'

export const LIST_POLL_MS = 10_000
export const THREAD_POLL_MS = 4_000
/** While DMs are off (404) or refused (403) the list is only re-asked this often. */
export const UNAVAILABLE_POLL_MS = 60_000

/** The signed-in identity a DM cache entry belongs to. */
export interface DmScope {
  readonly exerciseId: string
  readonly personaId: string
}

export const dmKeys = {
  all: (scope: DmScope) => ['dms', scope.exerciseId, scope.personaId] as const,
  conversations: (scope: DmScope) => [...dmKeys.all(scope), 'conversations'] as const,
  messages: (scope: DmScope, conversationId: string) =>
    [...dmKeys.all(scope), 'messages', conversationId] as const,
}

/** 404 = DMs are switched off on the server; 403 = this session is not eligible. */
export function isDmRefusal(error: unknown): boolean {
  if (!isAxiosError(error)) return false
  const status = error.response?.status
  return status === 403 || status === 404
}

/**
 * The last failure, held until a read succeeds. React Query clears `error` while
 * it refetches a query that has no data, which would blink the error away (and
 * re-announce it) on every poll. Held against its query key, so one
 * conversation's failure is never shown for another.
 */
function useLatchedError(
  query: {
    readonly data: unknown
    readonly error: unknown
    readonly errorUpdateCount: number
  },
  queryKey: readonly unknown[],
): unknown {
  const key = JSON.stringify(queryKey)
  const [latched, setLatched] = useState<{ key: string, error: unknown }>()
  if (query.error !== null && (latched?.key !== key || latched.error !== query.error)) {
    setLatched({ key, error: query.error })
  }
  if (query.error !== null) return query.error
  if (query.data !== undefined || query.errorUpdateCount === 0 || latched?.key !== key) return null
  return latched.error
}

const retryOnce = (count: number, error: unknown) => !isDmRefusal(error) && count < 1

export function useConversationList(scope: DmScope | undefined) {
  const key = scope === undefined ? ['dms', 'none'] : dmKeys.conversations(scope)
  const query = useQuery<DmConversation[]>({
    queryKey: key,
    queryFn: listConversations,
    enabled: scope !== undefined,
    staleTime: 0,
    retry: retryOnce,
    refetchOnWindowFocus: true,
    refetchInterval: query =>
      isDmRefusal(query.state.error) ? UNAVAILABLE_POLL_MS : LIST_POLL_MS,
  })
  const error = useLatchedError(query, key)
  return { data: query.data, error }
}

/**
 * Keeps already-loaded messages that have scrolled out of the newest page, so a
 * burst never removes rows above the reader's position (NFR-002). If more arrived
 * than one page holds, the older rows are dropped rather than shown with a
 * silent hole in the conversation. Sequences can themselves have gaps
 * (soft-deleted messages), so rows are dropped only when the pages do not
 * overlap or meet.
 */
export function mergeNewestPage(previous: readonly DmMessage[], fresh: DmMessage[]): DmMessage[] {
  const oldest = fresh[0]
  const newestHeld = previous.at(-1)?.sequence
  if (oldest === undefined || newestHeld === undefined) return fresh
  if (oldest.sequence > newestHeld + 1) return fresh
  return [...previous.filter(m => m.sequence < oldest.sequence), ...fresh]
}

export function useThreadMessages(
  scope: DmScope | undefined,
  conversationId: string | undefined,
) {
  const client = useQueryClient()
  const enabled = scope !== undefined && conversationId !== undefined
  const key = enabled ? dmKeys.messages(scope, conversationId) : ['dms', 'none', 'messages']
  const query = useQuery<DmMessage[]>({
    queryKey: key,
    queryFn: async () => {
      const fresh = await listMessages(conversationId ?? '')
      return mergeNewestPage(client.getQueryData<DmMessage[]>(key) ?? [], fresh)
    },
    enabled,
    staleTime: 0,
    retry: retryOnce,
    refetchOnWindowFocus: true,
    refetchInterval: THREAD_POLL_MS,
  })
  const error = useLatchedError(query, key)
  return {
    data: query.data,
    failed: error !== null,
    /** `data` comes from a read made since this conversation was opened, not the cache. */
    fresh: query.isFetchedAfterMount && !query.isError,
  }
}
