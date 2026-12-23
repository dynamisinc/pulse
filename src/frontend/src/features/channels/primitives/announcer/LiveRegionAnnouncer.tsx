/**
 * features/channels/primitives/announcer/LiveRegionAnnouncer.tsx
 * ---------------------------------------------------------------------------
 * The ONE polite live region a channel page mounts for content arrivals
 * (channels-foundation 14; NFR-001, FC-9 rule 9).
 *
 *  - `arrivals` is a running count the page increments as stories arrive (for example
 *    `newItems.length` since the page mounted). The component announces the DELTA as
 *    "N new stories", at most once per 5 s (`arrivalCoalescer.ts`), so a 120-per-minute
 *    burst becomes one sentence every 5 s instead of a stream of interruptions.
 *  - Always `aria-live="polite"`; there is deliberately no assertive mode. Emergency
 *    alerts are NOT announced here: the shell's alert bar owns that (assertive) region.
 *  - Text only and visually hidden, so nothing it says depends on colour.
 *  - `extra` is a sentence from elsewhere on the page (the press desk's approval arrivals),
 *    spoken through this region so the page keeps one. It is already rate limited by its source.
 *    When it and an arrival fall within one window, both are said, so neither clobbers the other.
 *  - A count that goes DOWN (the page reset its list) is a new baseline, never an
 *    announcement.
 *
 * Participant world: CSS Module, no COBRA, no MUI.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ANNOUNCE_WINDOW_MS,
  arrivalMessage,
  createArrivalCoalescer,
  type ArrivalCoalescer,
} from './arrivalCoalescer'
import styles from './LiveRegionAnnouncer.module.css'

export interface LiveRegionAnnouncerProps {
  /** Running count of arrivals since the page mounted; the delta is announced. */
  readonly arrivals: number
  /** The arriving item's noun. Default "story" / "stories". */
  readonly noun?: { readonly one: string; readonly other: string }
  /** Another source's sentence; spoken each time the string changes. */
  readonly extra?: string
}

const DEFAULT_NOUN = { one: 'story', other: 'stories' } as const

export function LiveRegionAnnouncer({
  arrivals, noun = DEFAULT_NOUN, extra = '',
}: LiveRegionAnnouncerProps) {
  const [message, setMessage] = useState('')
  const baseline = useRef(arrivals)
  const coalescer = useRef<ArrivalCoalescer | null>(null)
  const nounRef = useRef(noun)
  // What each source said within the last window.
  const recent = useRef({ extra: '', arrivals: '' })
  const expiry = useRef<Partial<Record<'extra' | 'arrivals', ReturnType<typeof setTimeout>>>>({})
  const speak = useCallback((source: 'extra' | 'arrivals', said: string) => {
    recent.current[source] = said
    clearTimeout(expiry.current[source])
    expiry.current[source] = setTimeout(() => {
      recent.current[source] = ''
    }, ANNOUNCE_WINDOW_MS)
    const { extra: other, arrivals: own } = recent.current
    const next = other !== '' && own !== '' ? `${other}. ${own}.` : said
    // Screen readers skip a repeat of identical text: a trailing no-break space makes a change.
    setMessage(previous => (previous === next ? `${next}\u00a0` : next))
  }, [])

  useEffect(() => {
    const timers = expiry.current
    const created = createArrivalCoalescer(count => {
      speak('arrivals', arrivalMessage(count, nounRef.current))
    })
    coalescer.current = created
    return () => {
      created.dispose()
      coalescer.current = null
      clearTimeout(timers.extra)
      clearTimeout(timers.arrivals)
    }
  }, [speak])

  // The sentence there at mount is not news.
  const heard = useRef(extra)
  useEffect(() => {
    if (extra === heard.current) return
    heard.current = extra
    const said = extra.trim()
    if (said !== '') speak('extra', said)
  }, [extra, speak])

  useEffect(() => {
    const delta = arrivals - baseline.current
    baseline.current = arrivals
    if (delta > 0) coalescer.current?.add(delta)
  }, [arrivals])

  return (
    <div
      className={styles.srOnly}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="live-region-announcer"
    >
      {message}
    </div>
  )
}
