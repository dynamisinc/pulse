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
 * stream gap (resync) the hold is discarded and the list is shown as-is (F15
 * revalidates); the next pointer or focus holds again.
 *
 * `arrivals` is a running count of published releases actually shown, for the
 * frame's polite region (which speaks at most once per 5 s). One that is not
 * among the five on the first ready render after its frame is never counted;
 * one held back is counted when the hold ends.
 *
 * The exercise is the session's: it only keys the frame scheduler, and never
 * goes into a request (XC-001). World: participant. No UI.
 */

import { useCallback, useMemo, useState } from 'react'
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

  const list = useContentList({ channelId: 'press', limit: PRESS_LATEST_LIMIT }, { stream })
  const ready = list.status === 'ready'

  // Subscribed AFTER `useContentList`, so a published row is already in the list when this
  // hook first judges whether it is shown.
  useChannelStream({
    channelId: 'press',
    ...stream,
    scheduleFrame,
    onRetracted: frame => {
      setSnapshot(ids => ids && ids.filter(id => id !== frame.id))
      setArrivals(a => ({ ...a, waiting: without(a.waiting, [frame.id]) }))
    },
    onPublished: item => setArrivals(a => ({ ...a, waiting: withId(a.waiting, item.id) })),
    onResync: () => {
      setSnapshot(null)
      setHolds(NO_HOLDS)
      setArrivals(a => ({ ...a, waiting: NO_IDS }))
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

  const setHeld = useCallback((source: PressHoldSource, held: boolean) => {
    setHolds(current => (current[source] === held ? current : { ...current, [source]: held }))
  }, [])

  let status: PressLatestStatus = 'ready'
  if (list.status === 'loading') status = 'loading'
  else if (list.status === 'error') status = 'error'
  else if (releases.length === 0) status = 'empty'

  return { status, releases, arrivals: arrivals.count, setHeld }
}
