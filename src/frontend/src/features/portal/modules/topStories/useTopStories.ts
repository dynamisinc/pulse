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
 *  - Scrolled away, the shown rows are HELD: no insert, no reorder. Rows the
 *    server has that are not held are `pending` ("N new stories") until the
 *    reader applies them or returns to the top. A held row that a new story
 *    pushed out of the server's seven stays until then.
 *  - Revisions apply in place. A RETRACTION always applies at once, to held and
 *    pushed-out rows alike (the stream is read here for that reason: once a row
 *    has left the list, `useContentList` no longer knows it).
 *  - After a stream gap (resync) a pushed-out row may have been retracted
 *    unseen, so only rows the server still lists are kept (fail closed).
 *
 * The exercise is the session's: nothing here names one (XC-001). World:
 * participant. No UI.
 */

import { useCallback, useMemo, useState } from 'react'
import {
  useChannelStream,
  useContentList,
  type ChannelContentSummaryDto,
  type UseContentListOptions,
} from '@/features/channels'
import { useLiveMerge } from '@/features/news/home'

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

const sameRows = (
  a: readonly ChannelContentSummaryDto[],
  b: readonly ChannelContentSummaryDto[],
): boolean => a.length === b.length && a.every((row, index) => row === b[index])

export function useTopStories(options: UseTopStoriesOptions = {}): TopStories {
  const { stream, focusTarget = noFocus } = options
  const [retracted, setRetracted] = useState<ReadonlySet<string>>(NO_IDS)
  const [held, setHeld] = useState<Held | null>(null)

  // Subscribed BEFORE `useContentList`, so a retraction is recorded here before (or with) the
  // list dropping the row: a retracted row is never mistaken for a pushed-out one.
  useChannelStream({
    channelId: 'news',
    ...stream,
    onRetracted: frame => setRetracted(ids => new Set(ids).add(frame.id)),
    onPublished: item => setRetracted(ids => {
      if (!ids.has(item.id)) return ids
      const next = new Set(ids)
      next.delete(item.id)
      return next
    }),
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
    () => list.items.filter(row => !retracted.has(row.id)).slice(0, TOP_STORIES_LIMIT),
    [list.items, retracted],
  )

  const heldRows = useMemo(() => {
    if (!ready || held === null) return NO_ROWS
    const latest = new Map(list.items.map(row => [row.id, row]))
    return held.rows.flatMap(row => {
      if (retracted.has(row.id)) return []
      const current = latest.get(row.id)
      if (current) return [current]
      return held.gap ? [] : [row]
    })
  }, [ready, held, list.items, retracted])

  const pending = useMemo(() => {
    if (heldRows.length === 0 || held === null) return NO_ROWS
    const known = new Set(held.rows.map(row => row.id))
    const arrived = server.filter(row => !known.has(row.id))
    return arrived.length === 0 ? NO_ROWS : arrived
  }, [held, heldRows, server])

  const apply = useCallback(() => setHeld({ rows: server, gap: false }), [server])
  const live = useLiveMerge({ pending, onMergePending: apply, focusTarget })

  // Follow the server while nothing can move under a reader (at the top, or nothing shown).
  const follow = live.atTop || heldRows.length === 0
  let stories = NO_ROWS
  if (ready) stories = follow ? server : heldRows

  // Adjust during render: what is followed is what would be held from here on.
  if (!ready) {
    if (held !== null) setHeld(null)
  } else if (follow && (held === null || held.gap || !sameRows(held.rows, server))) {
    setHeld({ rows: server, gap: false })
  }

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
