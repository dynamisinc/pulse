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
 *  - Scrolled away, the shown rows are HELD: no insert, no reorder. A held row
 *    that a new story pushed out of the server's seven stays until the reader
 *    applies the new list or returns to the top.
 *  - "N new stories" counts ONLY stories published (`onPublished`) since the
 *    hold began. A row that merely backfills the list (after a retraction, a
 *    reconnect or a pin) is applied with the rest but never counted or
 *    announced. A story published just before the reader scrolled, whose read
 *    lands after, is likewise not counted: it shows on return to the top.
 *  - Revisions apply in place. A RETRACTION always applies at once, to held and
 *    pushed-out rows alike (the stream is read here for that reason: once a row
 *    has left the list, `useContentList` no longer knows it).
 *  - After a stream gap (resync) a pushed-out row may have been retracted
 *    unseen, so only rows the server still lists are kept (fail closed).
 *
 * ORDER INVARIANT: this hook's `useChannelStream` must stay declared BEFORE
 * `useContentList`. Each queues its own frame flush in subscription order; the
 * other way round, a retracted row renders once more as a "pushed-out" one
 * (pinned by a test).
 *
 * The exercise is the session's: it only keys the frame scheduler, and never
 * goes into a request (XC-001). World: participant. No UI.
 */

import { useCallback, useMemo, useState } from 'react'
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
  /** Where focus goes after `showNewStories` (the lead heading). */
  readonly focusTarget?: () => HTMLElement | null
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
  /** Applies the held stories and takes the reader to them. */
  readonly showNewStories: () => void
}

interface Held {
  readonly rows: readonly ChannelContentSummaryDto[]
  /** A resync happened while held: keep only rows the server still lists. */
  readonly gap: boolean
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
  const { stream, focusTarget = noFocus } = options
  const [retracted, setRetracted] = useState<ReadonlySet<string>>(NO_IDS)
  const [held, setHeld] = useState<Held | null>(null)
  // Ids published since the hold began: the only ones "N new stories" may count.
  const [arrived, setArrived] = useState<ReadonlySet<string>>(NO_IDS)
  const { exerciseId } = useExerciseContext()
  // As `useContentList` does: a frame queued under one exercise is never flushed into another.
  const scheduleFrame = useExerciseBoundFrames(exerciseId, stream?.scheduleFrame)

  // Subscribed BEFORE `useContentList` (see the order invariant above).
  useChannelStream({
    channelId: 'news',
    ...stream,
    scheduleFrame,
    onRetracted: frame => {
      setRetracted(ids => withId(ids, frame.id))
      setArrived(ids => withoutId(ids, frame.id))
    },
    onPublished: item => {
      setRetracted(ids => withoutId(ids, item.id))
      setArrived(ids => withId(ids, item.id))
    },
    // The fields `applyRevised` (channels `streamMerge.ts`, not exported) writes to a list row,
    // applied to held rows because a pushed-out one is no longer in the list. Keep in step.
    onRevised: frame => setHeld(current => current && {
      ...current,
      rows: current.rows.map(row => row.id === frame.id
        ? {
          ...row,
          headline: frame.headline,
          dek: frame.dek,
          updatedScenarioTime: frame.updatedScenarioTime,
          payload: frame.payload ?? row.payload,
        }
        : row),
    }),
    onResync: () => {
      setRetracted(NO_IDS)
      setHeld(current => current && { ...current, gap: true })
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

  const heldRows = useMemo(() => {
    if (!ready || held === null) return NO_ROWS
    const latest = new Map(list.items.map(row => [row.id, row]))
    return held.rows.flatMap(row => {
      if (retracted.has(row.id)) return []
      const current = latest.get(row.id)
      if (current) return linkable(current) ? [current] : []
      return held.gap ? [] : [row]
    })
  }, [ready, held, list.items, retracted])

  const pending = useMemo(() => {
    if (heldRows.length === 0 || held === null) return NO_ROWS
    const known = new Set(held.rows.map(row => row.id))
    const fresh = server.filter(row => arrived.has(row.id) && !known.has(row.id))
    return fresh.length === 0 ? NO_ROWS : fresh
  }, [held, heldRows, server, arrived])

  const apply = useCallback(() => setHeld({ rows: server, gap: false }), [server])
  const live = useLiveMerge({ pending, onMergePending: apply, focusTarget })

  // Follow the server while nothing can move under a reader (at the top, or nothing shown).
  const follow = live.atTop || heldRows.length === 0
  let stories = NO_ROWS
  if (ready) stories = follow ? server : heldRows

  // Adjust during render: what is followed is what would be held from here on.
  if (!ready) {
    if (held !== null) setHeld(null)
    if (arrived.size > 0) setArrived(NO_IDS)
  } else if (follow && (held === null || held.gap || !sameRows(held.rows, server))) {
    setHeld({ rows: server, gap: false })
  }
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
