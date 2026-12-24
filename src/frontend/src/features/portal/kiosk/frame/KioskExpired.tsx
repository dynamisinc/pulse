/**
 * features/portal/kiosk/frame/KioskExpired.tsx
 * ---------------------------------------------------------------------------
 * The end of the refresh window (story 18, #782): a neutral, in-fiction-safe notice and the one
 * control on the display, a full-page link to the standard sign-in (view-only code tab). The
 * display's address is remembered, so signing in comes back to it. It marks itself as a shell
 * layer so a (now hidden) overlay's focus trap leaves its focus alone.
 *
 * World: participant (display).
 */
import { useEffect, useRef } from 'react'
import { rememberReturnTo } from '@/core/auth'
import { LOGIN_PATH } from '@/features/app-shell/constants'
import { KIOSK_KEEP_ATTRIBUTE } from './useNonInteractive'
import styles from './kiosk.module.css'

export const KIOSK_RETURN_PATH = '/portal?display=1'

export function KioskExpired() {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  return (
    <div className={styles.over} data-shell-layer="kiosk-signed-out" data-testid="kiosk-expired">
      <h1 ref={headingRef} tabIndex={-1} className={styles.overTitle}>
        This screen needs to be signed in again
      </h1>
      <a
        className={styles.signIn}
        href={LOGIN_PATH}
        {...{ [KIOSK_KEEP_ATTRIBUTE]: true }}
        onClick={() => rememberReturnTo(KIOSK_RETURN_PATH)}
      >
        Sign in with the view-only code
      </a>
    </div>
  )
}
