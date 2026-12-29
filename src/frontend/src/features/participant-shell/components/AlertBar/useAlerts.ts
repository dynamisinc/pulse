/**
 * features/participant-shell/components/AlertBar/useAlerts.ts
 * ---------------------------------------------------------------------------
 * The alert bar's LIVE active set (participant-shell story 02; channels-
 * foundation story 11, #707; PRT-010/011/012, FC-4/FC-5, weather FU-5).
 *
 * READ. `GET /alerts` once per exercise (React Query, keyed by `exerciseId`
 * for caching only — see `alertsSource.ts`). An out-of-shape body fails
 * closed: the query errors and, with nothing read before, this hook returns
 * `[]`, so the bar stays in its `none` state. Loading does too: the EAS-analog
 * surface never shows a fabricated alert.
 *
 * PUSH. Subscribes to `AlertsChanged` on the SHARED `realtimeConnection` (the
 * pattern of story 09's `useChannelStream`: no second hub, no second
 * connection) and starts it if nothing has yet. Each frame carries the FULL
 * active set, so it REPLACES the cached set — never merged — and a late or
 * reconnecting client converges on the server's truth. An identical frame
 * changes nothing (React Query's structural sharing keeps the same array), so
 * the bar re-renders nothing and announces nothing. A malformed frame is
 * dropped and the set is refetched. A frame that lands while the GET is in
 * flight wins: the GET is cancelled first, so an older response can never
 * overwrite a newer push. Every push also marks the `/alerts` history stale.
 *
 * RESYNC. When the hub comes back after a gap (or connects for the first
 * time after mount), pushes may have been missed: the set is refetched. A
 * DELIBERATE stop (`'stopped'`: the session's identity changed) restarts the
 * shared connection when a token is stored, as `useChannelStream` does.
 *
 * FALLBACK READ. While pushes cannot arrive (the hub is not connected), and after
 * a read that failed, the set is read about every {@link ALERTS_FALLBACK_READ_MS}
 * while a session is signed in. Without it one failed resync read left a cancelled
 * alert up until the next push, and the bar could disagree with a weather page,
 * which does re-read. When such a read changes the set, the `/alerts` history is
 * read again too, so the page under the bar follows it; also when the first read to
 * succeed after a failure finds that the history's own read failed. A failed read
 * keeps the last known set: hiding a warning because the network dropped would be the
 * worse mistake, and the shell's notice says when a live connection was lost.
 *
 * ORDER. The returned set is sorted severity-then-recency
 * (`sortAlertsBySeverityThenRecency`) whatever order the server or a push
 * used, so the ticker rotation and the emergency band's stack are stable.
 *
 * MOCK. With `USE_MOCK_DATA` on, the read is served by the canned adapter and
 * NO hub connection is opened (the social feed's rule), so the shell and its
 * tests need no backend.
 *
 * ONE SUBSCRIBER. The alert bar (always mounted by `ShellLayout`) calls this. Any
 * other reader of the active set uses `useActiveAlerts()`, which has no effect of
 * its own, so one reconnect stays one read.
 *
 * Signature unchanged from story 02: `useAlerts(): readonly Alert[]`.
 *
 * World: participant. No COBRA, no UI — a pure data hook.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useExerciseContext } from '@/core/exerciseContext'
import { getAccessToken } from '@/core/auth/tokenStore'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'
import type { Alert } from './alertTypes'
import {
  USE_MOCK_ALERTS,
  alertsHistoryQueryKey,
  alertsQueryKey,
  fetchAlerts,
  isAlertsBody,
} from './alertsSource'
import { sortAlertsBySeverityThenRecency } from './sortAlerts'

/** The FC-5 frame carrying the full active set (`CHANNEL_REALTIME_EVENTS`). */
export const ALERTS_CHANGED_EVENT = 'AlertsChanged'

/** About how often the set is read while pushes cannot arrive, or after a failed read. */
export const ALERTS_FALLBACK_READ_MS = 10_000

/** Shared empty result, so an empty bar never sees a fresh array per render. */
export const NO_ALERTS: readonly Alert[] = []

/** Module-level so React Query memoizes the sorted result per cached array. */
export function selectSortedAlerts(alerts: readonly Alert[]): readonly Alert[] {
  return alerts.length === 0 ? NO_ALERTS : sortAlertsBySeverityThenRecency(alerts)
}

/**
 * Resolves the current exercise's active alerts, live. See the module header.
 */
export function useAlerts(): readonly Alert[] {
  const { exerciseId } = useExerciseContext()
  const queryClient = useQueryClient()
  const queryKey = useMemo(() => alertsQueryKey(exerciseId), [exerciseId])

  /** Pushes cannot arrive: the hub is not connected. Never set in a mock build. */
  const [pushDown, setPushDown] = useState(false)
  // Differs per client: a hub restart cuts a whole room off in the same instant.
  const [fallbackMs] = useState(() => ALERTS_FALLBACK_READ_MS * (0.8 + Math.random() * 0.4))

  const { data, isError, isSuccess } = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchAlerts(signal),
    select: selectSortedAlerts,
    refetchInterval: query => {
      const needed = pushDown || query.state.status === 'error'
      return needed && getAccessToken() !== null ? fallbackMs : false
    },
  })

  // A push and a resync refresh the history themselves; a fallback read does it here. A failed
  // read means the history's own may have failed with it; if so, the recovery reads it again.
  const alerts = data ?? NO_ALERTS
  const previousRef = useRef(alerts)
  const failedRef = useRef(false)
  useEffect(() => {
    const changed = previousRef.current !== alerts
    previousRef.current = alerts
    const recovered = isSuccess && failedRef.current
    if (isError) failedRef.current = true
    else if (isSuccess) failedRef.current = false
    const history = { queryKey: alertsHistoryQueryKey(exerciseId), exact: true }
    // Same set: a good list is left alone, as one more failed read would replace it with an error.
    const historyFailed = queryClient.getQueryState(history.queryKey)?.status === 'error'
    if (!(changed && (pushDown || recovered)) && !(recovered && historyFailed)) return
    // Cancelled first, for the reason given at `cancel` below.
    void queryClient.cancelQueries(history).then(() => queryClient.invalidateQueries(history))
  }, [alerts, isError, isSuccess, pushDown, queryClient, exerciseId])

  useEffect(() => {
    if (USE_MOCK_ALERTS) return undefined

    const connection = realtimeConnection
    const historyKey = alertsHistoryQueryKey(exerciseId)
    let disposed = false
    // Mounting before the hub is Connected is a gap too: a frame sent between the GET and the
    // connection coming up is missed, so the first Connected refetches.
    let hadGap = connection.state !== HubConnectionState.Connected
    setPushDown(hadGap)
    // Frames are applied strictly in arrival order, each after the in-flight GET is cancelled.
    let applying: Promise<void> = Promise.resolve()

    // Queued behind any frame still being applied, so a read it starts can never be
    // overtaken by (and then overwrite) an earlier frame's set.
    // Invalidating a read that is in flight with no data yet only JOINS it, and its older
    // answer then clears the stale mark. So every read is cancelled before it is invalidated.
    const cancel = (key: readonly unknown[]) =>
      queryClient.cancelQueries({ queryKey: key, exact: true })

    const invalidateBoth = (): void => {
      void queryClient.invalidateQueries({ queryKey, exact: true })
      void queryClient.invalidateQueries({ queryKey: historyKey, exact: true })
    }

    const refetch = (): void => {
      applying = applying
        .then(async () => {
          if (disposed) return
          await Promise.all([cancel(queryKey), cancel(historyKey)])
          // Even if disposed meanwhile: a cancelled read must be read again.
          invalidateBoth()
        })
    }

    const offChanged = connection.subscribe(ALERTS_CHANGED_EVENT, payload => {
      if (disposed) return
      setPushDown(false) // it arrived
      if (!isAlertsBody(payload)) {
        // Fail closed on the frame, but the push still says "the set changed": read it again.
        refetch()
        return
      }
      applying = applying
        .then(async () => {
          if (disposed) return
          await Promise.all([cancel(queryKey), cancel(historyKey)])
          // Disposed while cancelling: this frame is not applied, so read again.
          if (disposed) {
            invalidateBoth()
            return
          }
          queryClient.setQueryData<readonly Alert[]>(queryKey, payload.alerts)
          void queryClient.invalidateQueries({ queryKey: historyKey, exact: true })
        })
        // A cancel never rejects in practice; if it did, converge by reading again.
        .catch(invalidateBoth)
    })

    const offState = connection.onStateChange((state, reason) => {
      if (disposed) return
      if (state !== HubConnectionState.Connected) {
        // A deliberate stop is the session reset's doing, not a missed-push window.
        if (reason === 'stopped' && getAccessToken() === null) return
        hadGap = true
        setPushDown(true)
        // A failure is retried by the connection itself.
        if (reason === 'stopped') connection.start().catch(() => {})
        return
      }
      setPushDown(false)
      if (!hadGap) return
      hadGap = false
      refetch()
    })

    // Hub unreachable: the reads carry the set; a later Connected refetches.
    connection.start().catch(() => {})

    return () => {
      disposed = true
      offChanged()
      offState()
    }
  }, [exerciseId, queryClient, queryKey])

  return alerts
}
