/**
 * features/channels/data/useOutlets.ts
 * ---------------------------------------------------------------------------
 * `useOutlets(channelId)`: the exercise's enabled outlets for a channel
 * (channels-foundation story 15, #711; FC-4 `GET /api/outlets?channel=`).
 * Guarded (`isOutletDto`), keyed by exercise (the id keys the cache ONLY, it
 * is never sent), on the app's `queryClient` defaults. Participant world; no UI.
 *
 * STATUS, NOT EXCEPTIONS: `loading` | `ready` (`outlets` set) | `not-found` (the
 * channel is unknown or disabled: render `ChannelNotFound`) | `error` (only when
 * there is nothing to show; a failed background refetch keeps `ready`).
 */

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelId, OutletDto } from '../contract'
import { fetchOutlets, type ChannelReadStatus } from './contentApi'
import { outletsKey } from './queryKeys'

export interface UseOutletsResult {
  readonly status: ChannelReadStatus
  /** Set when `status` is `ready`. */
  readonly outlets: readonly OutletDto[] | undefined
  readonly isFetching: boolean
  readonly error: Error | null
  readonly refetch: () => Promise<unknown>
}

export function useOutlets(channelId: ChannelId): UseOutletsResult {
  const { exerciseId } = useExerciseContext()
  const query = useQuery({
    queryKey: outletsKey(exerciseId, channelId),
    queryFn: ({ signal }) => fetchOutlets(channelId, signal),
  })
  const { data, isError, isFetching, error, refetch } = query
  return useMemo(() => {
    let status: ChannelReadStatus = 'loading'
    if (data !== undefined) status = data.status === 'found' ? 'ready' : 'not-found'
    else if (isError) status = 'error'
    return {
      status,
      outlets: data?.status === 'found' ? data.outlets : undefined,
      isFetching,
      error,
      refetch,
    }
  }, [data, isError, isFetching, error, refetch])
}
