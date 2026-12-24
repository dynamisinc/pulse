/**
 * features/portal/kiosk/frame/useKioskDataRefresh.ts
 * ---------------------------------------------------------------------------
 * Nobody reloads an unattended screen (story 18, #782), so every 5 minutes its ACTIVE queries are
 * read again: a portal config the operator changed, and a module whose first read failed, come
 * right by themselves. All active queries rather than a list of keys: under the kiosk they are
 * exactly the reads of what is on screen, and a list would miss the next module added. Reads in
 * flight are joined, not cancelled. A failed re-read keeps what the portal config, alerts and chrome
 * already show; the confirmed channel reads (top stories, press, weather) fail closed and drop that
 * block until the next successful read, as the board expects.
 *
 * World: participant (display). Reads only.
 */
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

export const KIOSK_DATA_REFRESH_MS = 5 * 60_000

export function useKioskDataRefresh(active: boolean): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!active) return undefined
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ type: 'active' }, { cancelRefetch: false })
    }, KIOSK_DATA_REFRESH_MS)
    return () => clearInterval(timer)
  }, [active, queryClient])
}
