/**
 * features/participant-shell/components/ConnectionNotice.tsx
 * ---------------------------------------------------------------------------
 * "Connection lost. Reconnecting…", shown while live updates are not arriving. Without it, a
 * participant whose network dropped sees a feed that looks normal and has simply gone quiet, and
 * takes that for part of the exercise.
 *
 * It reads as any consumer app's own notice, so it does not break the fiction. An icon and words,
 * never color alone; it covers no control (`pointer-events: none`) and takes no focus. The live
 * region is always mounted, so both the loss and the return are announced. No time of any kind.
 *
 * It sits above the pause page: someone cut off during a pause would otherwise wait on that page
 * after everyone else has resumed.
 *
 * World: participant. Plain React + a CSS module; no COBRA, no MUI.
 */

import { useEffect, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCheck, faWifi } from '@fortawesome/free-solid-svg-icons'
import { SHELL_Z } from '../mountContract'
import styles from './ConnectionNotice.module.css'
import { useConnectionLost } from './useConnectionLost'

/** How long "You're back online." stays. */
export const BACK_ONLINE_MS = 3_000

export function ConnectionNotice() {
  const lost = useConnectionLost()
  const [wasLost, setWasLost] = useState(false)
  if (lost && !wasLost) setWasLost(true)

  useEffect(() => {
    if (lost || !wasLost) return
    const timer = setTimeout(() => setWasLost(false), BACK_ONLINE_MS)
    return () => clearTimeout(timer)
  }, [lost, wasLost])

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pulse-connection-notice"
      className={styles.region}
      style={{ zIndex: SHELL_Z.overlay + 1 }}
    >
      {(lost || wasLost) && (
        <span className={styles.notice}>
          <FontAwesomeIcon icon={lost ? faWifi : faCheck} aria-hidden="true" />
          {lost ? 'Connection lost. Reconnecting…' : 'You’re back online.'}
        </span>
      )}
    </div>
  )
}
