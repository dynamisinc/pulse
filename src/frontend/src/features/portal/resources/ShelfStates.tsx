/**
 * features/portal/resources/ShelfStates.tsx
 * ---------------------------------------------------------------------------
 * The shelf's error state and its not-found. Not-found is the foundation's
 * participant `ChannelNotFound` (the same for disabled, empty, hidden and
 * unknown), with focus moved to its heading.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useEffect, useRef } from 'react'
import { ChannelNotFound } from '@/features/channels/routing'
import { ShelfFrame, ShelfHeading } from './ShelfFrame'
import styles from './resources.module.css'

export function ShelfNotFound() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    window.scrollTo({ top: 0 })
    const heading = ref.current?.querySelector('h1')
    heading?.setAttribute('tabindex', '-1')
    heading?.focus({ preventScroll: true })
  }, [])
  return (
    <main ref={ref}>
      <ChannelNotFound />
    </main>
  )
}

export function ShelfError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <ShelfFrame>
      <ShelfHeading>Exercise materials</ShelfHeading>
      <p role="alert">These materials could not be loaded.</p>
      <button type="button" className={styles.button} onClick={onRetry}>
        Try again
      </button>
    </ShelfFrame>
  )
}
