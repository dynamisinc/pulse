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
 *    What the region says is HELD for `HOLD_MS`: a sentence arriving meanwhile is queued (one
 *    per source, the newest wins) and spoken afterwards, so neither source clobbers or repeats
 *    the other. Arrivals alone are 5 s apart, so the hold never delays them.
 *    With `retractOnEmpty`, `extra` going back to '' takes it out of the region (and the queue).
 *  - A count that goes DOWN (the page reset its list) is a new baseline, never an
 *    announcement.
 *
 * Participant world: CSS Module, no COBRA, no MUI.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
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
  /** An emptied `extra` removes its sentence; by default '' is ignored. */
  readonly retractOnEmpty?: boolean
  /** For a page whose one region has its own name. */
  readonly testId?: string
}

const DEFAULT_NOUN = { one: 'story', other: 'stories' } as const

/** How long a sentence stays before another may replace it. */
export const HOLD_MS = 2_000

type Source = 'extra' | 'arrivals'

export function LiveRegionAnnouncer({
  arrivals, noun = DEFAULT_NOUN, extra = '', retractOnEmpty = false,
  testId = 'live-region-announcer',
}: LiveRegionAnnouncerProps) {
  const [message, setMessage] = useState('')
  const baseline = useRef(arrivals)
  const coalescer = useRef<ArrivalCoalescer | null>(null)
  const nounRef = useRef(noun)
  useEffect(() => {
    nounRef.current = noun
  })

  const queued = useRef<Partial<Record<Source, string>>>({})
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const show = useRef((next: string) => {
    // Screen readers skip a repeat of identical text: a trailing no-break space makes a change.
    setMessage(previous => (previous === next ? `${next}\u00a0` : next))
    hold.current = setTimeout(() => {
      hold.current = undefined
      const { extra: other, arrivals: own } = queued.current
      queued.current = {}
      const parts = [other, own].filter((part): part is string => part !== undefined)
      if (parts.length > 0) show.current(parts.length > 1 ? `${parts.join('. ')}.` : parts.join(''))
    }, HOLD_MS)
  })
  const speak = useCallback((source: Source, said: string) => {
    if (hold.current !== undefined) queued.current[source] = said
    else show.current(said)
  }, [])

  useEffect(() => () => {
    clearTimeout(hold.current)
    hold.current = undefined
    queued.current = {}
  }, [])

  useEffect(() => {
    const created = createArrivalCoalescer(count => {
      speak('arrivals', arrivalMessage(count, nounRef.current))
    })
    coalescer.current = created
    return () => {
      created.dispose()
      coalescer.current = null
    }
  }, [speak])

  // The sentence there at mount is not news.
  const heard = useRef(extra)
  useEffect(() => {
    if (extra === heard.current) return
    const before = heard.current.trim()
    heard.current = extra
    const said = extra.trim()
    if (said !== '') {
      speak('extra', said)
      return
    }
    if (!retractOnEmpty) return
    // Retracted: a reader browsing the page must not find a sentence that no longer holds.
    delete queued.current.extra
    if (before !== '') setMessage(shown => (shown.includes(before) ? '' : shown))
  }, [extra, retractOnEmpty, speak])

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
      data-testid={testId}
    >
      {message}
    </div>
  )
}
