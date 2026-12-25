/**
 * features/portal/kiosk/frame/KioskExpired.tsx
 * ---------------------------------------------------------------------------
 * The end of the refresh window (story 18, #782): a neutral, in-fiction-safe notice and the one
 * control on the display, a full-page link to the standard sign-in (view-only code tab). The
 * display's address is remembered, so signing in comes back to it. It marks itself as a shell
 * layer so a (now hidden) overlay's focus trap leaves its focus alone.
 *
 * A break-fiction message is the one thing still shown over it, and keeps the focus: the heading
 * takes it only once the message has cleared.
 *
 * World: participant (display).
 */
import { useEffect, useRef } from 'react'
import { rememberReturnTo } from '@/core/auth'
import { LOGIN_PATH } from '@/features/app-shell/constants'
import { KIOSK_KEEP_ATTRIBUTE } from './useNonInteractive'
import styles from './kiosk.module.css'

export const KIOSK_RETURN_PATH = '/portal?display=1'

const BREAK_FICTION = '[data-testid="pulse-overlay-break-fiction"]'
const SHELL_ROOT = '[data-testid="pulse-shell-root"]'

export function KioskExpired() {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const heading = headingRef.current
    if (heading === null) return undefined
    const broadcast = () => document.querySelector(BREAK_FICTION)
    let covered = document.activeElement?.closest(BREAK_FICTION) != null
    if (!covered) heading.focus()

    // The trap restores focus to wherever it was before the message, which may be the page body
    // or a wrapper of the content that has gone.
    const observer = new MutationObserver(() => {
      if (broadcast()) {
        covered = true
      } else if (covered) {
        covered = false
        // Unless the trap already put it back on the notice's own link.
        if (!heading.parentElement?.contains(document.activeElement)) heading.focus()
      }
    })
    observer.observe(heading.closest(SHELL_ROOT) ?? document.body, {
      subtree: true,
      childList: true,
    })
    return () => observer.disconnect()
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
