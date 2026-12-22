/**
 * features/portal/modules/topStories/useTopStories.ts
 * ---------------------------------------------------------------------------
 * The portal's Top Stories data (exercise-portal story 09, #773; PRT-004,
 * PRT-006, NFR-002). Used by `TopStoriesModule` and by the kiosk-lite board
 * (story 19).
 *
 * The order is the SERVER's (`featured=true`: featured rank, then recency);
 * nothing here sorts. The first row is the lead, the next six are cards.
 *
 * LIVE, WITHOUT MOVING THE PAGE UNDER A READER
 *  - At the top of the page (news's `useLiveMerge` rule) the server list is
 *    shown as it is. A kiosk never scrolls, so it always follows.
 *  - Scrolled away, the shown rows are HELD: no insert, no reorder.
 *  - A held row the server no longer lists stays ONLY if displacement explains
 *    it: the server list is full and has at least as many ids new to the held
 *    set as there are held rows missing from it. Otherwise (a reset, an outlet
 *    switched off, an unpublish with no frame) it is dropped at once.
 *  - "N new stories" counts ONLY stories published (`onPublished`) since the
 *    hold began. A row that merely backfills the list (after a retraction, a
 *    reconnect or a pin) is applied with the rest but never counted or
 *    announced. A story published just before the reader scrolled, whose read
 *    lands after, is likewise not counted: it shows on return to the top.
 *  - Revisions apply in place. A RETRACTION always applies at once and removes
 *    the row from the held set (the stream is read here for that reason: once a
 *    row has left the list, `useContentList` no longer knows it). A restored
 *    story is therefore a new arrival, shown once the server has confirmed it.
 *  - After a stream gap (resync) a missing row may have been retracted unseen,
 *    so until a fresh read succeeds, only rows the server lists are kept.
 *
 * The exercise is the session's: it only keys the frame scheduler, and never
 * goes into a request (XC-001). World: participant. No UI.
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import {
  isHostRelativePath,
  useChannelStream,
  useContentList,
  useExerciseBoundFrames,
  type ChannelContentSummaryDto,
  type UseContentListOptions,
} from '@/features/channels'
import { useExerciseContext } from '@/core/exerciseContext'
// Deep import on purpose: the `news/home` barrel would pull `OutletHome` and its CSS into the
// portal. Follow-up: move `useLiveMerge` into `features/channels`.
import { useLiveMerge } from '@/features/news/home/useLiveMerge'

/** The lead plus six cards. */
export const TOP_STORIES_LIMIT = 7

export type TopStoriesStatus = 'loading' | 'ready' | 'empty' | 'error'

export interface UseTopStoriesOptions {
  /** Stream controls (tests inject a connection). Must be stable references. */
  readonly stream?: UseContentListOptions['stream']
}

export interface TopStories {
  readonly status: TopStoriesStatus
  /** Every shown story, lead first, at most {@link TOP_STORIES_LIMIT}. */
  readonly stories: readonly ChannelContentSummaryDto[]
  readonly lead: ChannelContentSummaryDto | null
  readonly cards: readonly ChannelContentSummaryDto[]
  /** Arrived stories being held back from a scrolled reader. */
  readonly pendingCount: number
  /** Whether to offer the "N new stories" control. */
  readonly canShowNewStories: boolean
  /** Applies the held stories and takes the reader to the top. Focus is the caller's job. */
  readonly showNewStories: () => void
}

const NO_ROWS: readonly ChannelContentSummaryDto[] = []
const NO_IDS: ReadonlySet<string> = new Set()
const noFocus = () => null
/** A card is always a link: a row that cannot be linked in-host is never shown. */
const linkable = (row: ChannelContentSummaryDto) => isHostRelativePath(row.permalink)

function withId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return ids.has(id) ? ids : new Set(ids).add(id)
}

function withoutId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!ids.has(id)) return ids
  const next = new Set(ids)
  next.delete(id)
  return next
}

const sameRows = (
  a: readonly ChannelContentSummaryDto[],
  b: readonly ChannelContentSummaryDto[],
): boolean => a.length === b.length && a.every((row, index) => row === b[index])

export function useTopStories(options: UseTopStoriesOptions = {}): TopStories {
  const { stream } = options
  const [retracted, setRetracted] = useState<ReadonlySet<string>>(NO_IDS)
  const [held, setHeld] = useState<readonly ChannelContentSummaryDto[] | null>(null)
  // Resyncs heard, the last one whose own read has finished, and the last one reconciled.
  const resyncCount = useRef(0)
  const [resync, setResync] = useState(0)
  const [landed, setLanded] = useState(0)
  const [settled, setSettled] = useState(0)
  // Ids published since the hold began: the only ones "N new stories" may count.
  const [arrived, setArrived] = useState<ReadonlySet<string>>(NO_IDS)
  const { exerciseId } = useExerciseContext()
  // As `useContentList` does: a frame queued under one exercise is never flushed into another.
  const scheduleFrame = useExerciseBoundFrames(exerciseId, stream?.scheduleFrame)

  useChannelStream({
    channelId: 'news',
    ...stream,
    scheduleFrame,
    onRetracted: frame => {
      setRetracted(ids => withId(ids, frame.id))
      setArrived(ids => withoutId(ids, frame.id))
      setHeld(rows => rows && rows.filter(row => row.id !== frame.id))
    },
    onPublished: item => {
      setRetracted(ids => withoutId(ids, item.id))
      setArrived(ids => withId(ids, item.id))
    },
    // The fields `applyRevised` (channels `streamMerge.ts`, not exported) writes to a list row,
    // applied to held rows because a pushed-out one is no longer in the list. Keep in step.
    onRevised: frame => setHeld(rows => rows && rows.map(row => row.id === frame.id
      ? {
        ...row,
        headline: frame.headline,
        dek: frame.dek,
        updatedScenarioTime: frame.updatedScenarioTime,
        payload: frame.payload ?? row.payload,
      }
      : row)),
    onResync: () => {
      const n = ++resyncCount.current
      setRetracted(NO_IDS)
      setResync(n)
      // Our own read, started after the gap (it cancels one already running).
      void list.refetch().then(() => setLanded(n))
    },
  })

  const list = useContentList(
    { channelId: 'news', featured: true, limit: TOP_STORIES_LIMIT },
    { stream },
  )
  const ready = list.status === 'ready'

  const server = useMemo(
    () => list.items
      .filter(row => !retracted.has(row.id) && linkable(row))
      .slice(0, TOP_STORIES_LIMIT),
    [list.items, retracted],
  )

  const gap = settled < resync

  const heldRows = useMemo(() => {
    if (!ready || held === null) return NO_ROWS
    const latest = new Map(list.items.filter(linkable).map(row => [row.id, row]))
    const known = new Set(held.map(row => row.id))
    const kept = held.filter(row => !retracted.has(row.id))
    const missing = kept.filter(row => !latest.has(row.id)).length
    const displaced = !gap
      && server.length === TOP_STORIES_LIMIT
      && server.filter(row => !known.has(row.id)).length >= missing
    return kept.flatMap(row => latest.get(row.id) ?? (displaced ? [row] : []))
  }, [ready, held, list.items, retracted, server, gap])

  const pending = useMemo(() => {
    if (heldRows.length === 0 || held === null) return NO_ROWS
    const known = new Set(held.map(row => row.id))
    const fresh = server.filter(row => arrived.has(row.id) && !known.has(row.id))
    return fresh.length === 0 ? NO_ROWS : fresh
  }, [held, heldRows, server, arrived])

  const apply = useCallback(() => setHeld(server), [server])
  const live = useLiveMerge({ pending, onMergePending: apply, focusTarget: noFocus })

  // Follow the server while nothing can move under a reader (at the top, or nothing shown).
  const follow = live.atTop || heldRows.length === 0
  let stories = NO_ROWS
  if (ready) stories = follow ? server : heldRows

  // Adjust during render: what is shown is what is held from here on, so a dropped row can
  // never come back as a "displaced" one.
  if (!ready) {
    if (held !== null) setHeld(null)
    if (arrived.size > 0) setArrived(NO_IDS)
  } else if (held === null || !sameRows(held, stories)) {
    setHeld(stories)
  }
  // The gap closes only after a successful read, and after this render has reconciled with it.
  if (gap && landed === resync && !list.error) setSettled(resync)
  // Nothing is held while following, so nothing has arrived "since the hold began".
  if (ready && follow && arrived.size > 0) setArrived(NO_IDS)

  let status: TopStoriesStatus = 'ready'
  if (list.status === 'loading') status = 'loading'
  else if (list.status === 'error') status = 'error'
  else if (stories.length === 0) status = 'empty'

  return {
    status,
    stories,
    lead: stories[0] ?? null,
    cards: stories.slice(1),
    pendingCount: follow ? 0 : pending.length,
    canShowNewStories: !follow && live.showButton,
    showNewStories: live.activateMerge,
  }
}
