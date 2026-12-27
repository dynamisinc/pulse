/**
 * features/participant-shell/components/useConnectionLost.ts
 * ---------------------------------------------------------------------------
 * Whether live updates have stopped arriving for long enough to tell the person.
 *
 * Lost means the shared live connection was up and then dropped, or the browser says the device is
 * offline (which a phone reports well before the connection times out). A connection that was never
 * up does not count: a network that blocks it still gets posts by polling. Nor does one stopped on
 * purpose (sign-out). Most drops heal within a second or two, so a loss is reported only after
 * {@link CONNECTION_LOST_AFTER_MS}.
 */

import { useEffect, useState } from 'react'
import { HubConnectionState, realtimeConnection } from '@/core/realtime/connection'

/** How long a loss lasts before the person is told. */
export const CONNECTION_LOST_AFTER_MS = 4_000

export function useConnectionLost(): boolean {
  const [lost, setLost] = useState(false)

  useEffect(() => {
    // `onStateChange` reports changes only: a page opened during a loss must start from it.
    let down = realtimeConnection.state === HubConnectionState.Reconnecting
    let offline = !navigator.onLine
    let timer: ReturnType<typeof setTimeout> | null = null

    const update = () => {
      if (down || offline) {
        timer ??= setTimeout(() => setLost(true), CONNECTION_LOST_AFTER_MS)
        return
      }
      if (timer !== null) clearTimeout(timer)
      timer = null
      setLost(false)
    }

    const unsubscribe = realtimeConnection.onStateChange((state, reason) => {
      down = state !== HubConnectionState.Connected && reason !== 'stopped'
      update()
    })
    const goOffline = () => {
      offline = true
      update()
    }
    const goOnline = () => {
      offline = false
      update()
    }
    window.addEventListener('offline', goOffline)
    window.addEventListener('online', goOnline)
    update()

    return () => {
      unsubscribe()
      window.removeEventListener('offline', goOffline)
      window.removeEventListener('online', goOnline)
      if (timer !== null) clearTimeout(timer)
    }
  }, [])

  return lost
}
