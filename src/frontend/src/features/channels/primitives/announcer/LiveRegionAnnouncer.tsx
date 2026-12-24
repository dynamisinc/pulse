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
 *    A page with several sentences uses the `ref` handle: `push` says each one, `retract` takes
 *    one back (from the queue and, if shown, from the region).
 *    What the region says is HELD for `HOLD_MS`. Sentences arriving meanwhile wait: other
 *    sentences in a short first-in first-out queue (`MAX_QUEUED`, oldest dropped), arrivals
 *    coalesced into one (the newest wins). Arrivals alone are 5 s apart, so the hold never
 *    delays them.
 *  - A count that goes DOWN (the page reset its list) is a new baseline, never an
 *    announcement.
 *
 * Participant world: CSS Module, no COBRA, no MUI.
 */

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from 'react'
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
  /** For a page whose one region has its own name. */
  readonly testId?: string
  readonly ref?: Ref<LiveRegionHandle>
}

export interface LiveRegionHandle {
  /** Say a sentence, after whatever is already waiting. */
  readonly push: (text: string) => void
  /** The sentence no longer holds: unqueue it, and take it out of the region. */
  readonly retract: (text: string) => void
}

const DEFAULT_NOUN = { one: 'story', other: 'stories' } as const

/** How long a sentence stays before another may replace it. */
export const HOLD_MS = 2_000
/** Sentences that may wait behind the held one. */
export const MAX_QUEUED = 5

type Source = 'extra' | 'arrivals'

export function LiveRegionAnnouncer({
  arrivals, noun = DEFAULT_NOUN, extra = '', testId = 'live-region-announcer', ref,
}: LiveRegionAnnouncerProps) {
  const [message, setMessage] = useState('')
  const baseline = useRef(arrivals)
  const coalescer = useRef<ArrivalCoalescer | null>(null)
  const nounRef = useRef(noun)
  useEffect(() => {
    nounRef.current = noun
  })

  const queued = useRef<string[]>([])
  const waitingArrivals = useRef<string | null>(null)
  const shownRef = useRef('')
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const show = useRef((next: string) => {
    shownRef.current = next
    // Screen readers skip a repeat of identical text: a trailing no-break space makes a change.
    setMessage(previous => (previous === next ? `${next}\u00a0` : next))
    hold.current = setTimeout(() => flush.current(), HOLD_MS)
  })
  const flush = useRef(() => {
    hold.current = undefined
    const parts = [queued.current.shift(), waitingArrivals.current]
      .filter((part): part is string => typeof part === 'string')
    waitingArrivals.current = null
    if (parts.length > 0) show.current(parts.length > 1 ? `${parts.join('. ')}.` : parts.join(''))
  })
  const speak = useCallback((source: Source, said: string) => {
    if (hold.current === undefined) show.current(said)
    else if (source === 'arrivals') waitingArrivals.current = said
    else queued.current = [...queued.current, said].slice(-MAX_QUEUED)
  }, [])

  useImperativeHandle(ref, () => ({
    push: (text: string) => {
      const said = text.trim()
      if (said !== '') speak('extra', said)
    },
    retract: (text: string) => {
      const said = text.trim()
      if (said === '') return
      queued.current = queued.current.filter(waiting => waiting !== said)
      if (!shownRef.current.includes(said)) return
      shownRef.current = ''
      setMessage('')
      // Nothing left to hold: the next sentence need not wait.
      clearTimeout(hold.current)
      flush.current()
    },
  }), [speak])

  useEffect(() => () => {
    clearTimeout(hold.current)
    hold.current = undefined
    queued.current = []
    waitingArrivals.current = null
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
      data-testid={testId}
    >
      {message}
    </div>
  )
}
