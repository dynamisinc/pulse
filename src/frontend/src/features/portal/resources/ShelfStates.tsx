/**
 * features/portal/resources/ShelfStates.tsx
 * ---------------------------------------------------------------------------
 * The shelf's error state and its not-found. Not-found is the foundation's
 * participant `ChannelNotFound` (the same for disabled, empty, hidden and
 * unknown), with focus moved to its heading. The error state also says when the
 * browser is offline, because "Try again" cannot answer until it reconnects.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { onlineManager } from '@tanstack/react-query'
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

const subscribeOnline = (changed: () => void) => onlineManager.subscribe(changed)
const readOnline = () => onlineManager.isOnline()

export function ShelfError({ onRetry }: { readonly onRetry: () => void }) {
  const online = useSyncExternalStore(subscribeOnline, readOnline)
  return (
    <ShelfFrame>
      <ShelfHeading>Exercise materials</ShelfHeading>
      <p role="alert">
        These materials could not be loaded.
        {!online && ' You appear to be offline.'}
      </p>
      <button type="button" className={styles.button} onClick={onRetry}>
        Try again
      </button>
    </ShelfFrame>
  )
}
