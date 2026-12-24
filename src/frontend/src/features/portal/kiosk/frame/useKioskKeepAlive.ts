/**
 * features/portal/kiosk/frame/useKioskKeepAlive.ts
 * ---------------------------------------------------------------------------
 * Keeps an unattended screen's sign-in alive and notices when it is over (story 18, #782).
 *
 * It reuses the session layer and adds no refresh of its own: a `GET /session` heartbeat
 * (`resolveSession`) goes through the shared axios client, whose 401 handling silently refreshes
 * and retries. The server clears nothing on a dropped connection, and neither do we:
 *   - no answer (offline, timeout, 5xx, 429): keep the content, try again with backoff;
 *   - refused (the client has cleared the token store), 403, or an expired session: OVER. The
 *     heartbeat stops for good, so there is never a request loop.
 * A cheap local look at the token store also notices a refusal that some OTHER request ran into.
 * Nothing is logged: an axios error carries the bearer token.
 *
 * World: participant (display). Reads only.
 */
import { useEffect, useState } from 'react'
import { resolveSession, SessionExpiredError, getAccessToken } from '@/core/auth'
import { httpStatusOf } from '@/core/auth/reconnect'

export const KIOSK_HEARTBEAT_MS = 60_000
export const KIOSK_HEARTBEAT_MAX_BACKOFF_MS = 5 * 60_000
export const KIOSK_TOKEN_CHECK_MS = 5_000

/** Returns `true` once the sign-in is over. It never goes back to `false`. */
export function useKioskKeepAlive(): boolean {
  const [over, setOver] = useState(false)

  useEffect(() => {
    if (over) return undefined
    let disposed = false
    let inFlight = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    // Mock builds sign in with no token at all; only a token that DISAPPEARS means anything.
    const hadToken = getAccessToken() !== null
    const tokenGone = () => hadToken && getAccessToken() === null

    const schedule = (delay: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => { void beat() }, delay)
    }

    const beat = async () => {
      if (disposed || inFlight) return
      if (tokenGone()) {
        setOver(true)
        return
      }
      inFlight = true
      try {
        await resolveSession()
        failures = 0
        if (!disposed) schedule(KIOSK_HEARTBEAT_MS)
      } catch (error) {
        if (disposed) return
        if (error instanceof SessionExpiredError || httpStatusOf(error) === 403 || tokenGone()) {
          setOver(true)
          return
        }
        failures += 1
        schedule(Math.min(
          KIOSK_HEARTBEAT_MS * 2 ** (failures - 1),
          KIOSK_HEARTBEAT_MAX_BACKOFF_MS,
        ))
      } finally {
        inFlight = false
      }
    }

    const tokenCheck = setInterval(() => {
      if (tokenGone()) setOver(true)
    }, KIOSK_TOKEN_CHECK_MS)
    // A woken screen or a returned network checks at once rather than waiting out a backoff.
    const wake = () => {
      if (document.visibilityState === 'visible') void beat()
    }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    schedule(KIOSK_HEARTBEAT_MS)

    return () => {
      disposed = true
      clearTimeout(timer)
      clearInterval(tokenCheck)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [over])

  return over
}
