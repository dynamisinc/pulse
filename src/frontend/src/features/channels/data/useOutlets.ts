/**
 * features/channels/data/useOutlets.ts
 * ---------------------------------------------------------------------------
 * `useOutlets(channelId)`: the exercise's enabled outlets for a channel
 * (channels-foundation story 15, #711; FC-4 `GET /api/outlets?channel=`).
 * Guarded (`isOutletDto`), keyed by exercise (the id keys the cache ONLY, it
 * is never sent), on the app's `queryClient` defaults. Participant world; no UI.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import type { ChannelId, OutletDto } from '../contract'
import { fetchOutlets } from './contentApi'
import { outletsKey } from './queryKeys'

export function useOutlets(channelId: ChannelId): UseQueryResult<readonly OutletDto[]> {
  const { exerciseId } = useExerciseContext()
  return useQuery({
    queryKey: outletsKey(exerciseId, channelId),
    queryFn: () => fetchOutlets(channelId),
  })
}
