/**
 * features/portal/kiosk/frame/useKioskKeepAlive.ts
 * ---------------------------------------------------------------------------
 * Keeps an unattended screen's sign-in alive and notices when it is over (story 18, #782).
 *
 * It reuses the session layer and adds no refresh of its own: a `GET /session` heartbeat
 * (`resolveSession`) goes through the shared axios client, whose 401 handling silently refreshes
 * and retries. The server clears nothing on a dropped connection, and neither do we:
 *   - no answer (offline, timeout, 5xx, 429): keep the content, try again with backoff;
 *   - refused (the client has cleared the token store): OVER at once. A 403 ends it only twice
 *     in a row, a full beat apart: a stopped service or a firewall can answer 403 while the
 *     sign-in is fine. Once over, the heartbeat stops for good, so there is never a request loop.
 * A beat is abandoned after 20 s (a dropped connection, not expiry), and a wake-up that arrives
 * while one is in flight runs another as soon as it settles.
 * `SessionExpiredError` is NOT over. `expiresAt` is the access token's expiry, nothing refreshes
 * until the server says 401, and a client clock a little ahead reads a still-accepted token as
 * expired. So: look again shortly; the 401 that follows refreshes silently. Only a few times in a
 * row, though: a clock out by more than the token's lifetime would read every answer as expired,
 * so after that it is the ordinary beat again (still not a failure, never over).
 *
 * It also restarts the SHARED realtime connection once SignalR's own reconnect has given up,
 * so alerts and retractions come back without anyone at the screen.
 * A cheap local look at the token store also notices a refusal that some OTHER request ran into.
 * Nothing is logged: an axios error carries the bearer token.
 *
 * World: participant (display). Reads only.
 */
import { useEffect, useState } from 'react'
import { HubConnectionState } from '@microsoft/signalr'
import { resolveSession, SessionExpiredError, getAccessToken } from '@/core/auth'
import { httpStatusOf } from '@/core/auth/reconnect'
import { USE_MOCK_DATA } from '@/core/config/mockData'
import { realtimeConnection } from '@/core/realtime/connection'

export const KIOSK_HEARTBEAT_MS = 60_000
export const KIOSK_HEARTBEAT_MAX_BACKOFF_MS = 5 * 60_000
export const KIOSK_TOKEN_CHECK_MS = 5_000
export const KIOSK_BEAT_TIMEOUT_MS = 20_000
export const KIOSK_FORBIDDEN_LIMIT = 2
export const KIOSK_EXPIRED_RECHECK_MS = 5_000
export const KIOSK_EXPIRED_MAX_QUICK_RECHECKS = 3

/** Starts the shared hub again if it has stopped. A failure is left to the next beat. */
function reviveRealtime(): void {
  // Mock builds have no hub.
  if (USE_MOCK_DATA || realtimeConnection.state !== HubConnectionState.Disconnected) return
  void realtimeConnection.start().catch(() => {})
}

/** Returns `true` once the sign-in is over. It never goes back to `false`. */
export function useKioskKeepAlive(): boolean {
  const [over, setOver] = useState(false)

  useEffect(() => {
    if (over) return undefined
    let disposed = false
    let inFlight = false
    let failures = 0
    let expiredInARow = 0
    let forbiddenInARow = 0
    let runAgain = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // Mock builds sign in with no token at all; only a token that DISAPPEARS means anything.
    const hadToken = getAccessToken() !== null
    const tokenGone = () => hadToken && getAccessToken() === null

    const schedule = (delay: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => { void beat() }, delay)
    }

    const beat = async () => {
      if (disposed) return
      if (inFlight) {
        runAgain = true
        return
      }
      if (tokenGone()) {
        setOver(true)
        return
      }
      inFlight = true
      try {
        await resolveSession({ timeoutMs: KIOSK_BEAT_TIMEOUT_MS })
        failures = 0
        expiredInARow = 0
        forbiddenInARow = 0
        if (disposed) return
        reviveRealtime()
        schedule(KIOSK_HEARTBEAT_MS)
      } catch (error) {
        if (disposed) return
        const forbidden = httpStatusOf(error) === 403
        forbiddenInARow = forbidden ? forbiddenInARow + 1 : 0
        if (tokenGone() || forbiddenInARow >= KIOSK_FORBIDDEN_LIMIT) {
          disposed = true
          clearTimeout(timer)
          setOver(true)
          return
        }
        if (forbidden) {
          schedule(KIOSK_HEARTBEAT_MS)
          return
        }
        if (error instanceof SessionExpiredError) {
          // The server answered, so the network is fine: not a failure.
          reviveRealtime()
          expiredInARow += 1
          schedule(expiredInARow <= KIOSK_EXPIRED_MAX_QUICK_RECHECKS
            ? KIOSK_EXPIRED_RECHECK_MS
            : KIOSK_HEARTBEAT_MS)
          return
        }
        failures += 1
        schedule(Math.min(
          KIOSK_HEARTBEAT_MS * 2 ** (failures - 1),
          KIOSK_HEARTBEAT_MAX_BACKOFF_MS,
        ))
      } finally {
        inFlight = false
        // Not while a 403 is being confirmed: the second look waits its full beat.
        const again = runAgain && forbiddenInARow === 0
        runAgain = false
        if (again) void beat()
      }
    }

    const tokenCheck = setInterval(() => {
      if (tokenGone()) setOver(true)
    }, KIOSK_TOKEN_CHECK_MS)
    // A woken screen or a returned network checks at once rather than waiting out a backoff.
    const wake = () => {
      if (document.visibilityState === 'visible' && forbiddenInARow === 0) void beat()
    }
    const online = () => {
      if (!tokenGone()) reviveRealtime()
      wake()
    }
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', wake)
    schedule(KIOSK_HEARTBEAT_MS)

    return () => {
      disposed = true
      clearTimeout(timer)
      clearInterval(tokenCheck)
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [over])

  return over
}
