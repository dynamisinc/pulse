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
 *  - Scrolled away, the ORDER is held: no insert, no reorder. Only ids are
 *    held; what is drawn for them is always `useContentList`'s current row.
 *  - A held row the list no longer has is ALWAYS dropped, whatever removed it
 *    (retraction, reset, a gap, or a new story pushing it out of the seven).
 *    The same rule as the press module (story 11). The cards above and the
 *    lead stay where they are.
 *  - "N new stories" counts ONLY stories published (`onPublished`) since the
 *    hold began. A row that merely backfills the list (after a retraction, a
 *    reconnect or a pin) is applied with the rest but never counted or
 *    announced. A story published just before the reader scrolled, whose read
 *    lands after, is likewise not counted: it shows on return to the top.
 *  - A stream gap (resync) discards the hold: the module reflows while the
 *    list revalidates (`useContentList` does that itself), until the next
 *    arrival, so a reconnect converges to server state (PRT-006).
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

const sameIds = (ids: readonly string[], rows: readonly ChannelContentSummaryDto[]): boolean =>
  ids.length === rows.length && ids.every((id, index) => id === rows[index]?.id)

export function useTopStories(options: UseTopStoriesOptions = {}): TopStories {
  const { stream } = options
  // The held order, as ids.
  const [held, setHeld] = useState<readonly string[] | null>(null)
  // Ids published since the hold began: the only ones "N new stories" may count.
  const [arrived, setArrived] = useState<ReadonlySet<string>>(NO_IDS)
  // After a resync, until the next arrival: follow the list as it revalidates.
  const [converging, setConverging] = useState(false)
  const { exerciseId } = useExerciseContext()
  // As `useContentList` does: a frame queued under one exercise is never flushed into another.
  const scheduleFrame = useExerciseBoundFrames(exerciseId, stream?.scheduleFrame)

  // Retractions and revisions need nothing here: `useContentList` applies them to its rows.
  useChannelStream({
    channelId: 'news',
    ...stream,
    scheduleFrame,
    onPublished: item => {
      setArrived(ids => withId(ids, item.id))
      setConverging(false)
    },
    onResync: () => {
      setHeld(null)
      setArrived(NO_IDS)
      setConverging(true)
    },
  })

  const list = useContentList(
    { channelId: 'news', featured: true, limit: TOP_STORIES_LIMIT },
    { stream },
  )
  const ready = list.status === 'ready'

  const server = useMemo(
    () => list.items.filter(linkable).slice(0, TOP_STORIES_LIMIT),
    [list.items],
  )

  const heldRows = useMemo(() => {
    if (!ready || held === null) return NO_ROWS
    const latest = new Map(server.map(row => [row.id, row]))
    return held.flatMap(id => latest.get(id) ?? [])
  }, [ready, held, server])

  const pending = useMemo(() => {
    if (heldRows.length === 0 || held === null) return NO_ROWS
    const known = new Set(held)
    const fresh = server.filter(row => arrived.has(row.id) && !known.has(row.id))
    return fresh.length === 0 ? NO_ROWS : fresh
  }, [held, heldRows, server, arrived])

  const apply = useCallback(() => setHeld(server.map(row => row.id)), [server])
  const live = useLiveMerge({ pending, onMergePending: apply, focusTarget: noFocus })

  // Follow the server while nothing can move under a reader (at the top, or nothing shown),
  // and while converging after a resync.
  const follow = live.atTop || heldRows.length === 0 || converging
  let stories = NO_ROWS
  if (ready) stories = follow ? server : heldRows

  // Adjust during render: what is shown is what is held from here on, so a dropped row does
  // not take its old place back.
  if (!ready) {
    if (held !== null) setHeld(null)
    if (arrived.size > 0) setArrived(NO_IDS)
  } else if (held === null || !sameIds(held, stories)) {
    setHeld(stories.map(row => row.id))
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
