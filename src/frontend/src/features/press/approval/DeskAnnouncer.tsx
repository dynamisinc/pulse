/**
 * features/press/approval/DeskAnnouncer.tsx
 * ---------------------------------------------------------------------------
 * The desk strip's polite region for newly arrived approval requests (press-room story 10;
 * NFR-001, NFR-002): the channels coalescer (at most one sentence per 5 s), with its own test id
 * so it is never mistaken for a list's `LiveRegionAnnouncer`. The page mounts it only where no
 * other arrival announcer speaks, and a page with its own activity region takes the sentence
 * (`deskAnnounce`). Participant world.
 */

import { useEffect, useRef, useState } from 'react'
import {
  arrivalMessage,
  createArrivalCoalescer,
  type ArrivalCoalescer,
} from '@/features/channels/primitives/announcer/arrivalCoalescer'
import type { DeskSink } from './deskAnnounce'
import styles from './approval.module.css'

const NOUN = { one: 'release to approve', other: 'releases to approve' } as const

export interface DeskAnnouncerProps {
  readonly arrivals: number
  /** The page's own region: speak there and mount none. */
  readonly sink: DeskSink | null
}

export function DeskAnnouncer({ arrivals, sink }: DeskAnnouncerProps) {
  const sinkRef = useRef(sink)
  useEffect(() => {
    sinkRef.current = sink
  })
  const [message, setMessage] = useState('')
  const baseline = useRef(arrivals)
  const coalescer = useRef<ArrivalCoalescer | null>(null)

  // While a page speaks for the desk, keep nothing: it would come back stale with the region.
  if (sink !== null && message !== '') setMessage('')

  useEffect(() => {
    let alternate = false
    const created = createArrivalCoalescer(count => {
      // A repeat of identical text is skipped by screen readers: alternate a trailing space.
      alternate = !alternate
      const text = arrivalMessage(count, NOUN)
      if (sinkRef.current !== null) sinkRef.current.announce(text)
      else setMessage(`${text}${alternate ? '' : '\u00a0'}`)
    })
    coalescer.current = created
    return () => {
      created.dispose()
      coalescer.current = null
    }
  }, [])

  useEffect(() => {
    const delta = arrivals - baseline.current
    baseline.current = arrivals
    if (delta > 0) coalescer.current?.add(delta)
  }, [arrivals])

  if (sink !== null) return null
  return (
    <div
      className={styles.srOnly}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="desk-announcer"
    >
      {message}
    </div>
  )
}
