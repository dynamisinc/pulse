/**
 * features/portal/modules/pressLatest/usePressLatest.ts
 * ---------------------------------------------------------------------------
 * The portal's "latest press releases" data (exercise-portal story 11, #775;
 * PRT-003, PRT-006, PRS-003, COR-053, XC-001). Used by `PressLatestModule`.
 *
 * DATA. F15 `useContentList({ channelId: 'press', limit: 5 })`, newest first as
 * the server orders it. PUBLISHED ONLY, twice over: the participant read never
 * lists a scheduled (embargoed) release (R-P1, proven in press story 15), and
 * the frozen guards refuse any row or frame whose state is not `published`, so
 * a list that leaked one is rejected whole and the module hides (fail closed).
 * The same guards refuse an off-host permalink. `dek` and `outlet.name` (the
 * publishing organization) are the release summary's own (press story 01).
 *
 * NEVER REFLOWS UNDER A READER. While the pointer or keyboard focus is on the
 * list (`setHeld`), no release is inserted and no row is reordered. Held rows
 * are only ever drawn from the server's current five, so a row that leaves them
 * (pushed out by a newer one, an outlet switched off, a reset) is dropped, held
 * or not: fail closed, and dropping the bottom row moves nothing above it. A
 * retraction also leaves the held set, so a restore is a new arrival. After a
 * stream gap (resync) the hold is discarded and the module follows F15's
 * revalidated list, because a hold computed from a pre-gap list can keep a row
 * retracted during the gap (orchestrator decision 2026-12-22, pending PO
 * confirmation); the next pointer or focus holds again.
 *
 * `arrivals` is a running count of published releases actually shown, for the
 * frame's polite region (which speaks at most once per 5 s). One that is not
 * among the five on the first ready render after its frame is never counted;
 * one held back is counted when the hold ends. A publish for a row already
 * shown (a duplicate or late frame) is ignored until that row is retracted.
 * After a resync a retraction may have been missed, so shown rows the list no
 * longer has are forgotten too (never all at once: the pre-gap rows still
 * listed stay known).
 *
 * ORDER INVARIANT: two stream subscriptions, one each side of `useContentList`,
 * flushed in declaration order. The first runs before the list has the frame, so
 * it can tell an already-shown row from a new one (and applies retractions); the
 * second runs after, so a new row is in the list when it is judged.
 *
 * The exercise is the session's: it only keys the frame scheduler, and never
 * goes into a request (XC-001). World: participant. No UI.
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  useChannelStream,
  useContentList,
  useExerciseBoundFrames,
  type ChannelContentSummaryDto,
  type UseContentListOptions,
} from '@/features/channels'
import { useExerciseContext } from '@/core/exerciseContext'

export const PRESS_LATEST_LIMIT = 5

export type PressLatestStatus = 'loading' | 'ready' | 'empty' | 'error'

/** What is keeping the list still. */
export type PressHoldSource = 'pointer' | 'focus'

export interface UsePressLatestOptions {
  /** Stream controls (tests inject a connection). Must be stable references. */
  readonly stream?: UseContentListOptions['stream']
}

export interface PressLatest {
  readonly status: PressLatestStatus
  /** Published releases, newest first, at most {@link PRESS_LATEST_LIMIT}. */
  readonly releases: readonly ChannelContentSummaryDto[]
  readonly arrivals: number
  /** Hold the shown rows while the pointer or keyboard focus is on them. */
  readonly setHeld: (source: PressHoldSource, held: boolean) => void
}

interface Arrivals {
  readonly count: number
  /** Published and among the five, but not yet shown (or not yet judged). */
  readonly waiting: ReadonlySet<string>
}

const NO_ROWS: readonly ChannelContentSummaryDto[] = []
const NO_IDS: ReadonlySet<string> = new Set()
const NO_HOLDS = { pointer: false, focus: false }

function withId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return ids.has(id) ? ids : new Set(ids).add(id)
}

function without(ids: ReadonlySet<string>, drop: readonly string[]): ReadonlySet<string> {
  if (!drop.some(id => ids.has(id))) return ids
  const next = new Set(ids)
  for (const id of drop) next.delete(id)
  return next
}

const sameIds = (ids: readonly string[], rows: readonly ChannelContentSummaryDto[]): boolean =>
  ids.length === rows.length && ids.every((id, index) => id === rows[index]?.id)

export function usePressLatest(options: UsePressLatestOptions = {}): PressLatest {
  const { stream } = options
  // The ids of the rows to keep still, in the order shown.
  const [snapshot, setSnapshot] = useState<readonly string[] | null>(null)
  const [holds, setHolds] = useState(NO_HOLDS)
  const [arrivals, setArrivals] = useState<Arrivals>({ count: 0, waiting: NO_IDS })
  const { exerciseId } = useExerciseContext()
  // As `useContentList` does: a frame queued under one exercise is never flushed into another.
  const scheduleFrame = useExerciseBoundFrames(exerciseId, stream?.scheduleFrame)

  // Every row shown so far (until retracted), and publishes of rows that were not among them.
  const shownRef = useRef(new Set<string>())
  const freshRef = useRef(new Set<string>())
  // Sticky: the hook cannot tell when the read that follows a resync lands.
  const resyncedRef = useRef(false)

  // BEFORE `useContentList` (see the order invariant above).
  useChannelStream({
    channelId: 'press',
    ...stream,
    scheduleFrame,
    onRetracted: frame => {
      shownRef.current.delete(frame.id)
      freshRef.current.delete(frame.id)
      setSnapshot(ids => ids && ids.filter(id => id !== frame.id))
      setArrivals(a => ({ ...a, waiting: without(a.waiting, [frame.id]) }))
    },
    onPublished: item => {
      if (!shownRef.current.has(item.id)) freshRef.current.add(item.id)
    },
    onResync: () => {
      resyncedRef.current = true
      freshRef.current.clear()
      setSnapshot(null)
      setHolds(NO_HOLDS)
      setArrivals(a => ({ ...a, waiting: NO_IDS }))
    },
  })

  const list = useContentList({ channelId: 'press', limit: PRESS_LATEST_LIMIT }, { stream })
  const ready = list.status === 'ready'

  // AFTER `useContentList`.
  useChannelStream({
    channelId: 'press',
    ...stream,
    scheduleFrame,
    onPublished: item => {
      if (!freshRef.current.delete(item.id)) return
      setArrivals(a => ({ ...a, waiting: withId(a.waiting, item.id) }))
    },
  })

  const server = useMemo(() => list.items.slice(0, PRESS_LATEST_LIMIT), [list.items])

  const heldRows = useMemo(() => {
    if (!ready || snapshot === null) return NO_ROWS
    const latest = new Map(server.map(row => [row.id, row]))
    return snapshot.flatMap(id => latest.get(id) ?? [])
  }, [ready, snapshot, server])

  // Follow the server unless a reader is on the list (and there is something for them to be on).
  const follow = !(holds.pointer || holds.focus) || heldRows.length === 0
  let releases = NO_ROWS
  if (ready) releases = follow ? server : heldRows

  // Adjust during render: what is shown is what is held from here on.
  if (!ready) {
    if (snapshot !== null) setSnapshot(null)
    if (arrivals.waiting.size > 0) setArrivals(a => ({ ...a, waiting: NO_IDS }))
  } else {
    if (snapshot === null || !sameIds(snapshot, releases)) {
      setSnapshot(releases.map(row => row.id))
    }
    if (arrivals.waiting.size > 0) {
      const listed = server.filter(row => arrivals.waiting.has(row.id)).map(row => row.id)
      if (follow) {
        setArrivals(a => ({ count: a.count + listed.length, waiting: NO_IDS }))
      } else if (listed.length !== arrivals.waiting.size) {
        setArrivals(a => ({ ...a, waiting: new Set(listed) }))
      }
    }
  }

  useLayoutEffect(() => {
    if (ready && resyncedRef.current) {
      const listed = new Set(server.map(row => row.id))
      for (const id of shownRef.current) {
        if (!listed.has(id)) shownRef.current.delete(id)
      }
    }
    for (const row of releases) shownRef.current.add(row.id)
  }, [ready, server, releases])

  const setHeld = useCallback((source: PressHoldSource, held: boolean) => {
    setHolds(current => (current[source] === held ? current : { ...current, [source]: held }))
  }, [])

  let status: PressLatestStatus = 'ready'
  if (list.status === 'loading') status = 'loading'
  else if (list.status === 'error') status = 'error'
  else if (releases.length === 0) status = 'empty'

  return { status, releases, arrivals: arrivals.count, setHeld }
}
