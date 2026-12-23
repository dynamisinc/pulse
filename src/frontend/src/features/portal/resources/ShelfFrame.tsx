/**
 * features/portal/resources/ShelfFrame.tsx
 * ---------------------------------------------------------------------------
 * The shelf's own look (D2-007): system-ui, exercise-green framing, a text
 * "EXERCISE MATERIALS" badge. Deliberately NOT the news costume: no portal
 * skin, no masthead, no module styling. The page's `main`; the shell's banners
 * and alert bar stay outside it (PRT-021). `ShelfHeading` is the view's `h1`
 * and takes focus when its view opens. A view that opens starts at the top of
 * the page (the window scrolls, so a long list's offset would otherwise carry).
 *
 * World: participant, out of fiction. No COBRA, no MUI.
 */

import { useEffect, useRef, type ReactNode } from 'react'
import styles from './resources.module.css'

export const SHELF_BADGE = 'EXERCISE MATERIALS'

export function ShelfFrame({ children }: { readonly children: ReactNode }) {
  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [])
  return (
    <main className={styles.shelf} data-testid="resources-shelf">
      <div className={styles.column}>
        <p className={styles.badge}>{SHELF_BADGE}</p>
        {children}
      </div>
    </main>
  )
}

export function ShelfHeading({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [])
  return (
    <h1 ref={ref} tabIndex={-1} className={styles.title}>
      {children}
    </h1>
  )
}
