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
 * list (`setHeld`), the shown rows are HELD: no insert, no reorder. A held row
 * that a new release pushed out of the server's five stays until the hold ends.
 * A RETRACTION always applies at once, held or not, and a revision updates a
 * held row in place. After a stream gap a held row the server no longer lists
 * is dropped, since its retraction may have been missed.
 *
 * ORDER INVARIANT: this hook's `useChannelStream` must stay declared BEFORE
 * `useContentList`. Each queues its own frame flush in subscription order; the
 * other way round, a retracted row renders once more as a "pushed-out" one.
 *
 * `arrivals` is a running count of published releases that reached the five,
 * for the frame's polite region (which speaks at most once per 5 s).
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
  /** Hold the shown rows while the pointer or focus is on them. */
  readonly setHeld: (source: PressHoldSource, held: boolean) => void
}

interface Snapshot {
  readonly rows: readonly ChannelContentSummaryDto[]
  /** A resync happened while held: keep only rows the server still lists. */
  readonly gap: boolean
}

interface Arrivals {
  readonly count: number
  /** Published, not yet seen among the five. */
  readonly waiting: ReadonlySet<string>
}

const NO_ROWS: readonly ChannelContentSummaryDto[] = []
const NO_IDS: ReadonlySet<string> = new Set()

function withId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return ids.has(id) ? ids : new Set(ids).add(id)
}

function without(ids: ReadonlySet<string>, drop: readonly string[]): ReadonlySet<string> {
  if (!drop.some(id => ids.has(id))) return ids
  const next = new Set(ids)
  for (const id of drop) next.delete(id)
  return next
}

const sameRows = (
  a: readonly ChannelContentSummaryDto[],
  b: readonly ChannelContentSummaryDto[],
): boolean => a.length === b.length && a.every((row, index) => row === b[index])

export function usePressLatest(options: UsePressLatestOptions = {}): PressLatest {
  const { stream } = options
  const [retracted, setRetracted] = useState<ReadonlySet<string>>(NO_IDS)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [holds, setHolds] = useState({ pointer: false, focus: false })
  const [arrivals, setArrivals] = useState<Arrivals>({ count: 0, waiting: NO_IDS })
  const { exerciseId } = useExerciseContext()
  // As `useContentList` does: a frame queued under one exercise is never flushed into another.
  const scheduleFrame = useExerciseBoundFrames(exerciseId, stream?.scheduleFrame)

  // Subscribed BEFORE `useContentList` (see the order invariant above).
  useChannelStream({
    channelId: 'press',
    ...stream,
    scheduleFrame,
    onRetracted: frame => {
      setRetracted(ids => withId(ids, frame.id))
      setArrivals(a => ({ ...a, waiting: without(a.waiting, [frame.id]) }))
    },
    onPublished: item => {
      setRetracted(ids => without(ids, [item.id]))
      setArrivals(a => ({ ...a, waiting: withId(a.waiting, item.id) }))
    },
    // The list-visible fields `useContentList` writes on a revision, applied to held rows too
    // because a pushed-out one may no longer be in the list.
    onRevised: frame => setSnapshot(current => current && {
      ...current,
      rows: current.rows.map(row => row.id === frame.id
        ? {
          ...row,
          headline: frame.headline,
          dek: frame.dek,
          updatedScenarioTime: frame.updatedScenarioTime,
        }
        : row),
    }),
    onResync: () => {
      setRetracted(NO_IDS)
      setSnapshot(current => current && { ...current, gap: true })
    },
  })

  const list = useContentList({ channelId: 'press', limit: PRESS_LATEST_LIMIT }, { stream })
  const ready = list.status === 'ready'

  const server = useMemo(
    () => list.items.filter(row => !retracted.has(row.id)).slice(0, PRESS_LATEST_LIMIT),
    [list.items, retracted],
  )

  const heldRows = useMemo(() => {
    if (!ready || snapshot === null) return NO_ROWS
    const latest = new Map(list.items.map(row => [row.id, row]))
    return snapshot.rows.flatMap(row => {
      if (retracted.has(row.id)) return []
      const current = latest.get(row.id)
      if (current) return [current]
      return snapshot.gap ? [] : [row]
    })
  }, [ready, snapshot, list.items, retracted])

  // Follow the server unless a reader is on the list (and there is something for them to be on).
  const follow = !(holds.pointer || holds.focus) || heldRows.length === 0
  let releases = NO_ROWS
  if (ready) releases = follow ? server : heldRows

  // Adjust during render: what is followed is what would be held from here on.
  if (!ready) {
    if (snapshot !== null) setSnapshot(null)
    if (arrivals.waiting.size > 0) setArrivals(a => ({ ...a, waiting: NO_IDS }))
  } else {
    if (follow && (snapshot === null || snapshot.gap || !sameRows(snapshot.rows, server))) {
      setSnapshot({ rows: server, gap: false })
    }
    const seen = server.filter(row => arrivals.waiting.has(row.id)).map(row => row.id)
    if (seen.length > 0) {
      setArrivals(a => ({ count: a.count + seen.length, waiting: without(a.waiting, seen) }))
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
