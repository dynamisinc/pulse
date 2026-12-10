/**
 * features/channels/data/cacheWrite.ts
 * ---------------------------------------------------------------------------
 * `writeCache`: the ONE way the content hooks write a pushed frame into the
 * React Query cache (channels-foundation story 15, #711; Gate 1 M-2).
 *
 * WHY. `setQueryData` while a fetch for the same key is in flight is lost: the
 * fetch resolves later and overwrites the write with a body read BEFORE the
 * frame (a retraction during "load more" or a resync comes back; revise then
 * retract makes a retracted article reappear). So:
 *   1. a fetch in flight is CANCELLED first (`cancelQueries`),
 *   2. the transform is written,
 *   3. when a fetch was cancelled (or `refetchAfter`), the query is invalidated
 *      so the server's truth lands after the write, never instead of it.
 * With no fetch in flight and a transform that changes nothing, it does nothing
 * (a frame for an item this list never held costs no cache write).
 *
 * World: participant (data only). No React.
 */

import type { QueryClient, QueryKey } from '@tanstack/react-query'

export interface WriteCacheOptions {
  /** Invalidate after the write even when no fetch was in flight (e.g. a retracted open item). */
  readonly refetchAfter?: boolean
}

export async function writeCache<T>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  transform: (data: T) => T,
  options: WriteCacheOptions = {},
): Promise<void> {
  const wasFetching = queryClient.isFetching({ queryKey, exact: true }) > 0
  if (wasFetching) await queryClient.cancelQueries({ queryKey, exact: true })
  const before = queryClient.getQueryData<T>(queryKey)
  if (before !== undefined) {
    const after = transform(before)
    if (after !== before) queryClient.setQueryData<T>(queryKey, after)
    else if (!wasFetching && options.refetchAfter !== true) return
  } else if (!wasFetching && options.refetchAfter !== true) {
    return
  }
  if (wasFetching || options.refetchAfter === true) {
    await queryClient.invalidateQueries({ queryKey, exact: true })
  }
}
