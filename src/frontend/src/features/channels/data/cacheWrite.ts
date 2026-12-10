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
 *  3. THROTTLE THE FOLLOW-UP REFETCH (and skip it while the tab is hidden).
 *     `createRefetchScheduler` is a per-hook trailing-edge throttle: the first
 *     request in a window refetches immediately, later ones collapse into ONE
 *     trailing refetch when the window closes, so a burst of N frames costs at
 *     most one refetch cycle per `STREAM_REFETCH_WINDOW_MS`.
 *
 * THE RACE (a write while a fetch is in flight). The fetch resolves later with
 * a body read BEFORE the frame and overwrites the write. The fetch is NOT
 * cancelled; instead `refetchAfterSettle` (the same throttled entry as
 * `schedule`) asks for a refetch that joins it and then refetches once, within
 * one window (coalesced: any number of writes cost one cycle per window), so the
 * server's truth lands after the write. Meanwhile the hooks keep a
 * local "retracted" memory so a stale body can never show a retracted row.
 *
 * World: participant (data only). No React.
 */

import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query'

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
  /** Same window as `schedule` (a mid-fetch write is one more request); joins a running fetch. */
  readonly refetchAfterSettle: () => void
  /** Clears the timer and visibility listener, stops follow-ups (unmount / key change). */
  readonly dispose: () => void
}

const isTabHidden = (): boolean =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden'

/**
 * A scheduler bound to ONE query key (bound when it is created, never at flush time, so a frame
 * flushed after an exercise switch cannot reach the new exercise's key).
 *
 * HIDDEN TAB. While `document.visibilityState` is `hidden` no refetch is started: one is
 * remembered as OWED and runs (through the normal throttle) when the tab becomes visible. Cache
 * writes are not scheduler business and still apply at once. So the ceiling is one refetch cycle
 * (every loaded page) per `STREAM_REFETCH_WINDOW_MS` while visible, and none while hidden.
 *
 * ONE WINDOW FOR EVERY PATH. `schedule`, `refetchAfterSettle`, a rerun after a settle and the
 * visible-again catch-up all go through `schedule`, so at most ONE refetch cycle STARTS per window
 * (plus the immediate leading one), whatever the server latency: a frame landing mid-fetch can
 * never chain refetches back to back.
 *
 * FOLLOW-UPS. A follow-up joins a running fetch (never cancelling it), revalidates once, and
 * re-runs once more if another request arrived meanwhile or another fetch took over (e.g. a
 * user's "Load more", whose default `cancelRefetch: true` cancels a background refetch), so there
 * is always a refetch that STARTS after the last frame.
 */
export function createRefetchScheduler(
  queryClient: QueryClient,
  queryKey: QueryKey,
  windowMs: number = STREAM_REFETCH_WINDOW_MS,
): RefetchScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending = false
  let settling = false
  let rerun = false
  let owed = false
  let disposed = false
  const queryHash = hashKey(queryKey)

  const revalidate = (): Promise<void> =>
    queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })

  const followUp = (): void => {
    if (settling) {
      rerun = true
      return
    }
    settling = true
    // A user's "Load more" (a `fetchMore` fetch on our key) can cancel the refetch we are waiting
    // on without ours ever reporting success, so it is watched for directly.
    let interrupted = false
    const unwatch = queryClient.getQueryCache().subscribe(event => {
      if (
        event.type === 'updated'
        && event.action.type === 'fetch'
        && event.action.meta?.fetchMore !== undefined
        && event.query.queryHash === queryHash
      ) {
        interrupted = true
      }
    })
    void (async () => {
      try {
        // Joins the running fetch (cancelRefetch: false returns its promise) ...
        if (isFetchingKey(queryClient, queryKey)) {
          await queryClient.refetchQueries(
            { queryKey, exact: true, type: 'active' },
            { cancelRefetch: false },
          )
        }
        // ... then refetches, so the result postdates the write / frame.
        if (!disposed) await revalidate()
        // Something else took over (a user's "Load more" cancelled ours): refetch after it too.
        if (!disposed && (interrupted || isFetchingKey(queryClient, queryKey))) rerun = true
      } catch {
        // Best-effort: a failed revalidation leaves the (already correct) optimistic write.
      } finally {
        unwatch()
        settling = false
        if (rerun && !disposed) {
          rerun = false
          // Through the window like every other path: never back to back.
          schedule()
        }
      }
    })()
  }

  const onWindowEnd = (): void => {
    timer = null
    if (disposed || !pending) return
    pending = false
    schedule()
  }

  function schedule(): void {
    if (disposed) return
    if (isTabHidden()) {
      owed = true
      return
    }
    if (timer !== null) {
      pending = true
      return
    }
    followUp()
    timer = setTimeout(onWindowEnd, windowMs)
  }

  const onVisibilityChange = (): void => {
    if (disposed || !owed || isTabHidden()) return
    owed = false
    schedule()
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  return {
    schedule,
    // The same entry point: a write made mid-fetch is just another request in the window. The
    // refetch it asks for joins any running fetch (never cancelling it) when it starts.
    refetchAfterSettle: schedule,
    dispose() {
      disposed = true
      pending = false
      owed = false
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    },
  }
}

/** Reports a frame-handling failure in development only; a reader never sees it. */
export function reportMergeError(error: unknown): void {
  if (import.meta.env.DEV) console.error('[channels] could not apply a stream frame', error)
}
