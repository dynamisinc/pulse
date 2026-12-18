/**
 * features/press/composer/sheet/UnsavedGuard.tsx
 * ---------------------------------------------------------------------------
 * The IN-APP "you have unsaved work" guard (press-room story 07, cold-review W-3, W-7). The
 * unmount flush cannot save while the draft is in `conflict`, and a failed or refused save has
 * nowhere to go on its own, so leaving the sheet for another page would silently drop text.
 * While `active` (a save error, a refusal, a conflict, or an image still held for want of alt
 * text) a navigation to ANOTHER path is held and this prompt asks: Stay, or Leave anyway.
 * (`beforeunload` covers closing the tab; this covers links and Back inside the app.)
 *
 * The draft's own address change on its first save is never blocked: only a REPLACE from
 * `/press/compose` to `/press/compose/{id}` carrying the `adoptedDraft` state. (Browser Back to
 * that history entry later is a POP and IS guarded.)
 * `useBlocker` needs a DATA router (the app has one; a plain `<MemoryRouter>` does not), so the
 * composer mounts this only when `UNSAFE_DataRouterContext` is present.
 *
 * World: participant. CSS Module, FontAwesome, no COBRA, no MUI.
 */

import { useEffect, useRef } from 'react'
import { useBlocker } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { isAdoptionOfOwnDraft } from '../../pages/composePath'
import styles from './sheet.module.css'

export interface UnsavedGuardProps {
  readonly active: boolean
  /** What would be lost, in a sentence (shown in the prompt). */
  readonly message: string
}

export function UnsavedGuard({ active, message }: UnsavedGuardProps) {
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) =>
    active
    && currentLocation.pathname !== nextLocation.pathname
    && !isAdoptionOfOwnDraft(historyAction, currentLocation.pathname, nextLocation))
  const stayRef = useRef<HTMLButtonElement>(null)
  const returnFocusTo = useRef<HTMLElement | null>(null)
  const blocked = blocker.state === 'blocked'

  useEffect(() => {
    if (!blocked) return
    // Remember where focus was so Stay can put it back (an unmounting button drops it to body).
    const was = document.activeElement
    returnFocusTo.current = was instanceof HTMLElement && was !== document.body ? was : null
    stayRef.current?.focus()
  }, [blocked])

  const stay = () => {
    const target = returnFocusTo.current
    returnFocusTo.current = null
    if (blocker.state === 'blocked') blocker.reset()
    // After the prompt has unmounted: the element that had focus, else the headline.
    window.requestAnimationFrame(() => {
      if (target !== null && target.isConnected) target.focus()
      else document.querySelector<HTMLElement>('[aria-label="Headline"]')?.focus()
    })
  }

  if (!blocked) return null
  return (
    <section
      className={styles.conflict}
      role="alertdialog"
      aria-labelledby="unsaved-title"
      aria-describedby="unsaved-text"
      data-testid="unsaved-guard"
    >
      <h2 id="unsaved-title" className={styles.conflictTitle}>
        <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
        Leave without saving?
      </h2>
      <p id="unsaved-text" className={styles.conflictLead}>{message}</p>
      <div className={styles.conflictActions}>
        <button ref={stayRef} type="button" className={styles.pill} onClick={stay}>
          Stay on the sheet
        </button>
        <button type="button" className={styles.pill} onClick={() => blocker.proceed()}>
          Leave anyway
        </button>
      </div>
    </section>
  )
}
