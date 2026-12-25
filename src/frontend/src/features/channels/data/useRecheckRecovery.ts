/**
 * features/channels/data/useRecheckRecovery.ts
 * ---------------------------------------------------------------------------
 * AUTOMATIC RECOVERY while a failed recheck withholds content (RECHECK in `readConfirmation.ts`):
 * after a stream gap the resync read failed or hung, so the cache is hidden. A retry button is not
 * enough: a portal module hides itself in its error state, a kiosk board has nobody to press
 * anything, and a banner or widget has no button. Participant world; no UI.
 *
 * While `recheckFailed`, `replaceHungRead` is called on a growing wait (`RECHECK_RETRY_DELAYS_MS`,
 * the last one repeating) and at once when a hidden tab becomes visible. It joins a fresh read and
 * cancels only a hung one, and starts nothing in a hidden tab. The content stays withheld, and the
 * error state steady, until a read succeeds. The wait starts over once nothing is withheld; a
 * reader's own retry (`recheckFailed` false, still withheld) pauses it.
 */

import { useEffect, useState } from 'react'
import type { ReadConfirmation } from './readConfirmation'

/** The wait before each automatic retry; the last one repeats. */
export const RECHECK_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const

export function useRecheckRecovery({
  recheckFailed,
  recheckWithheld,
  replaceHungRead,
}: Pick<ReadConfirmation, 'recheckFailed' | 'recheckWithheld' | 'replaceHungRead'>): void {
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!recheckWithheld) setAttempt(0)
  }, [recheckWithheld])
  // On a timer, not on each failure, so a hung retry is retried too.
  useEffect(() => {
    if (!recheckFailed) return undefined
    const last = RECHECK_RETRY_DELAYS_MS.length - 1
    const timer = setTimeout(() => {
      setAttempt(previous => previous + 1)
      replaceHungRead()
    }, RECHECK_RETRY_DELAYS_MS[Math.min(attempt, last)])
    return () => clearTimeout(timer)
  }, [recheckFailed, attempt, replaceHungRead])
  // A returning tab does not wait out the backoff.
  useEffect(() => {
    if (!recheckFailed) return undefined
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') replaceHungRead()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [recheckFailed, replaceHungRead])
}
