/**
 * features/channels/data/cacheWrite.ts
 * ---------------------------------------------------------------------------
 * How the content hooks put a pushed frame into the React Query cache without
 * hammering the server or fighting a running fetch (channels-foundation story
 * 15, #711; Gate 1 M-2 and the burst review's HIGH-1).
 *
 * THREE RULES
 *  1. APPLY AT ONCE. `applyToCache` writes the transform synchronously
 *     (`setQueryData`): a retraction or tombstone is a safety control and is
 *     never delayed, throttled or awaited.
 *  2. NEVER CANCEL A RUNNING FETCH FROM A FRAME. In React Query v5
 *     `invalidateQueries` refetches with `cancelRefetch: true`, which cancels a
 *     running fetch (a "Load more", a multi-page refetch) and starts over, so a
 *     frame burst would starve both forever. Every refetch here passes
 *     `cancelRefetch: false`.
 *  3. THROTTLE THE FOLLOW-UP REFETCH. `createRefetchScheduler` is a per-hook
 *     trailing-edge throttle: the first request in a window refetches
 *     immediately, later ones collapse into ONE trailing refetch when the
 *     window closes, so a burst of N frames costs at most one refetch cycle per
 *     `STREAM_REFETCH_WINDOW_MS`.
 *
 * THE RACE (a write while a fetch is in flight). The fetch resolves later with
 * a body read BEFORE the frame and overwrites the write. The fetch is NOT
 * cancelled; instead `refetchAfterSettle` joins it and refetches exactly once
 * when it settles (coalesced: any number of writes during one fetch cost one),
 * so the server's truth lands after the write. Meanwhile the hooks keep a
 * local "retracted" memory so a stale body can never show a retracted row.
 *
 * World: participant (data only). No React.
 */

import type { QueryClient, QueryKey } from '@tanstack/react-query'

/** The window of the stream-driven refetch throttle (about 2 s): at most one cycle per window. */
export const STREAM_REFETCH_WINDOW_MS = 2000

/**
 * Writes `transform(cached)` immediately. Returns whether the cache changed. Nothing cached
 * (the query was never read, or was evicted) means nothing to write.
 */
export function applyToCache<T>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  transform: (data: T) => T,
): boolean {
  const before = queryClient.getQueryData<T>(queryKey)
  if (before === undefined) return false
  const after = transform(before)
  if (after === before) return false
  queryClient.setQueryData<T>(queryKey, after)
  return true
}

/** Whether a fetch (including "Load more") is running for exactly this key. */
export function isFetchingKey(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return queryClient.isFetching({ queryKey, exact: true }) > 0
}

export interface RefetchScheduler {
  /** Throttled revalidation: leading call now, the rest of the window collapses to one trailing. */
  readonly schedule: () => void
  /** Revalidate once when the running fetch (if any) settles; coalesced. For mid-fetch writes. */
  readonly refetchAfterSettle: () => void
  /** Clears the timer and stops any follow-up (unmount / key change). */
  readonly dispose: () => void
}

/**
 * A scheduler bound to ONE query key (bound when it is created, never at flush time, so a frame
 * flushed after an exercise switch cannot reach the new exercise's key).
 */
export function createRefetchScheduler(
  queryClient: QueryClient,
  queryKey: QueryKey,
  windowMs: number = STREAM_REFETCH_WINDOW_MS,
): RefetchScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending = false
  let settling = false
  let disposed = false

  const revalidate = (): Promise<void> =>
    queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })

  const refetchAfterSettle = (): void => {
    if (disposed || settling) return
    settling = true
    void (async () => {
      try {
        // Joins the running fetch (cancelRefetch: false returns its promise) ...
        await queryClient.refetchQueries(
          { queryKey, exact: true, type: 'active' },
          { cancelRefetch: false },
        )
        // ... then refetches once more, so the result postdates the write.
        if (!disposed) await revalidate()
      } catch {
        // Best-effort: a failed revalidation leaves the (already correct) optimistic write.
      } finally {
        settling = false
      }
    })()
  }

  const run = (): void => {
    if (isFetchingKey(queryClient, queryKey)) refetchAfterSettle()
    else void revalidate().catch(() => undefined)
  }

  const onWindowEnd = (): void => {
    timer = null
    if (disposed || !pending) return
    pending = false
    schedule()
  }

  function schedule(): void {
    if (disposed) return
    if (timer !== null) {
      pending = true
      return
    }
    run()
    timer = setTimeout(onWindowEnd, windowMs)
  }

  return {
    schedule,
    refetchAfterSettle,
    dispose() {
      disposed = true
      pending = false
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}

/** Reports a frame-handling failure in development only; a reader never sees it. */
export function reportMergeError(error: unknown): void {
  if (import.meta.env.DEV) console.error('[channels] could not apply a stream frame', error)
}
