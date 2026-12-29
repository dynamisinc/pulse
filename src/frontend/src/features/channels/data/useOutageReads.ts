/**
 * features/channels/data/useOutageReads.ts
 * ---------------------------------------------------------------------------
 * Re-reads an open list or article about every half minute while the live connection is down and
 * the server may still be reachable, so a story retracted meanwhile leaves without waiting for the
 * reconnect (NWS-013). Participant world; no UI. Shared by `useContentList` and `useContentItem`.
 *
 * - A failed read changes nothing on screen: what a confirmed page shows is withheld only after a
 *   gap has ENDED (`readConfirmation.ts`), and with no network at all that is the reader's page.
 * - It is for a page that is SHOWING something (`enabled`). In the error state there is nothing to
 *   withdraw, and a read would swap the retry button for the loading state every time: that read is
 *   the reader's, or the resync's.
 * - It joins a read that is running and never interrupts "Load more". A hidden tab reads nothing.
 * - When the connection is back, a read of this hook's own that is still waiting is dropped: it
 *   began before the reconnect, so it proves nothing, and the resync read would wait behind it.
 *   The hooks call this one before `useChannelStream` for that, but nothing breaks the other way
 *   round: a resync that joined the dropped read reads again.
 */

import { useEffect } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'
import type { RealtimeConnection } from '@/core/realtime/connection'
import { isFetchingKey } from './cacheWrite'

export const OUTAGE_READ_MS = 30_000
/** Added at random to each wait, so a whole room does not read in the same instant. */
export const OUTAGE_READ_SPREAD_MS = 5_000

export interface UseOutageReadsOptions {
  /** Must be a stable reference, as for the query itself. */
  readonly queryKey: QueryKey
  /** Something from this query is on screen, and the live stream is wanted. */
  readonly enabled: boolean
  readonly connection?: RealtimeConnection
}

export function useOutageReads({
  queryKey,
  enabled,
  connection = realtimeConnection,
}: UseOutageReadsOptions): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!enabled) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let reading = false

    const arm = (): void => {
      timer ??= setTimeout(read, OUTAGE_READ_MS + Math.random() * OUTAGE_READ_SPREAD_MS)
    }
    function read(): void {
      timer = undefined
      if (document.visibilityState !== 'hidden' && !isFetchingKey(queryClient, queryKey)) {
        reading = true
        void queryClient
          .refetchQueries({ queryKey, exact: true, type: 'active' }, { cancelRefetch: false })
          .finally(() => { reading = false })
      }
      arm()
    }

    const offState = connection.onStateChange(state => {
      if (state !== HubConnectionState.Connected) {
        arm()
        return
      }
      clearTimeout(timer)
      timer = undefined
      if (reading) void queryClient.cancelQueries({ queryKey, exact: true })
    })
    if (connection.state !== HubConnectionState.Connected) arm()
    return () => {
      offState()
      clearTimeout(timer)
    }
  }, [queryClient, queryKey, enabled, connection])
}
